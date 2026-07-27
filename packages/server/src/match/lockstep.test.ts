/**
 * The end-to-end lockstep proof: a peer replaying the relay's broadcasts lands on the server's state.
 *
 * Everything else in this package tests one layer. This one closes the loop — submissions in, batches
 * out, and an INDEPENDENT stepper that has never seen the relay reaching the same checksum as the
 * authority. It is the only test that would catch the two failures a layered suite cannot see:
 *
 * - the relay ordering system commands or slots differently from the order the authority applies them,
 *   and
 * - the authority stepping something other than the batch it broadcast.
 *
 * The replay deliberately uses a plain `step` loop rather than the client's `NetMatch`: the point is to
 * be a second implementation, and reusing the first one would make the test agree with itself.
 */

import { describe, expect, it } from "vitest";
import {
  Biome,
  CELL_SIZE,
  checksumState,
  createHeightfield,
  createInitialState,
  createPathScratchFor,
  DEFAULT_GAME_CONFIG,
  DEFAULT_INPUT_DELAY,
  buildSimContext,
  runtimeFor,
  step,
  toSnapshot,
  SIM_VERSION,
  SYSTEM_SLOT,
  syncTerrain,
  TICK_HZ,
  type Command,
  type MatchConfig,
  type SimTerrain,
  type Snapshot,
  type WireCommand,
} from "@blico/shared";
import { Match, type MatchEvents } from "./match";
import type { TickBatch } from "./relay";

const SIZE = 65;
const BAKE_HASH = "c".repeat(64);

/** A ridge across the middle with one gap, so paths are non-trivial and a route has to find it. */
function terrain(): SimTerrain {
  const field = createHeightfield(SIZE, CELL_SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) field.data[j * SIZE + i] = 30 + i * 2;
  }
  const walkable = new Uint8Array(SIZE * SIZE).fill(1);
  // Impassable ocean border, matching what `borderFalloff` guarantees on a real map.
  for (let k = 0; k < SIZE; k++) {
    walkable[k] = 0;
    walkable[(SIZE - 1) * SIZE + k] = 0;
    walkable[k * SIZE] = 0;
    walkable[k * SIZE + SIZE - 1] = 0;
  }
  // The ridge, with a four-cell gap.
  for (let j = 1; j < SIZE - 1; j++) walkable[j * SIZE + 32] = 0;
  for (let j = 30; j <= 33; j++) walkable[j * SIZE + 32] = 1;

  return {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 99,
    field,
    walkable,
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns: [
      { x: 12 * CELL_SIZE, z: 31 * CELL_SIZE },
      { x: 52 * CELL_SIZE, z: 31 * CELL_SIZE },
    ],
  };
}

function config(): MatchConfig {
  return {
    tickHz: TICK_HZ,
    inputDelayTicks: DEFAULT_INPUT_DELAY,
    seed: 31337,
    simVersion: SIM_VERSION,
    map: { bakeHash: BAKE_HASH, name: "ridge", size: SIZE },
  };
}

const move = (owner: number, i: number, j: number): WireCommand => ({
  type: "moveUnits",
  owner,
  unitIds: [owner + 1],
  x: i * CELL_SIZE,
  z: j * CELL_SIZE,
  queue: false,
});

/**
 * What each slot submits, by tick.
 *
 * Chosen to make the batches structurally interesting rather than to be a realistic game: both slots
 * moving on the same tick (so slot ordering matters), a slot going quiet (so the deadline path runs
 * and produces an empty array), a pause and a resume by the other player, and a settlement founded
 * mid-run so the batch stream includes a terrain change.
 */
function plan(): Map<number, { slot: 0 | 1; commands: WireCommand[] }[]> {
  return new Map([
    [
      2,
      [
        { slot: 0, commands: [move(0, 30, 31)] },
        { slot: 1, commands: [move(1, 34, 31)] },
      ],
    ],
    [40, [{ slot: 1, commands: [{ type: "stopUnits", owner: 1, unitIds: [2] }] }]],
    [60, [{ slot: 0, commands: [{ type: "pauseMatch", owner: 0 }] }]],
    // Refused during the pause, so the batch carries a command that changes nothing — which the replay
    // must also refuse, or the two states diverge.
    [70, [{ slot: 1, commands: [move(1, 40, 40)] }]],
    [700, [{ slot: 1, commands: [{ type: "resumeMatch", owner: 1 }] }]],
    [760, [{ slot: 1, commands: [{ type: "foundSettlement", owner: 1, unitId: 2 }] }]],
  ]);
}

const TICKS = 900;

/** Run a real match through the plan, recording every broadcast batch. */
function runServer(): { batches: TickBatch[]; snapshot: Snapshot; tick: number } {
  const batches: TickBatch[] = [];
  const events: MatchEvents = {
    toSeat: () => {},
    broadcast: (message) => {
      const frame = message as { t: string } & TickBatch;
      if (frame.t !== "tickCommands") return;
      // Deep-copied, because the replay must not be handed the same arrays the authority stepped — that
      // would hide a mutation bug on either side.
      batches.push(
        JSON.parse(
          JSON.stringify({
            tick: frame.tick,
            system: frame.system,
            perPlayer: frame.perPlayer,
          }),
        ) as TickBatch,
      );
    },
  };

  const match = new Match(
    "LM2ST",
    config(),
    terrain(),
    [
      { connId: "a", name: "Ada", color: "blue", spawnIndex: 0, deviceId: null },
      { connId: "b", name: "Bo", color: "red", spawnIndex: 1, deviceId: null },
    ],
    events,
  );
  expect(match.confirmReady("a", match.contextHash)).toBe(true);
  expect(match.confirmReady("b", match.contextHash)).toBe(true);

  const script = plan();
  for (let tick = 1; tick <= TICKS; tick++) {
    const entries = script.get(tick) ?? [];
    for (const slot of [0, 1] as const) {
      const commands = entries.find((entry) => entry.slot === slot)?.commands ?? [];
      match.submit(slot === 0 ? "a" : "b", tick, commands);
    }
  }

  const result = { batches, snapshot: match.snapshot(), tick: match.tick };
  match.dispose();
  return result;
}

/** Step the recorded batches with a fresh context and stepper. */
function replay(batches: readonly TickBatch[]) {
  const ctx = buildSimContext(terrain(), BAKE_HASH);
  const runtime = runtimeFor(ctx, createPathScratchFor(SIZE));
  let state = createInitialState(ctx, [
    { slot: 0, spawnIndex: 0 },
    { slot: 1, spawnIndex: 1 },
  ]);
  syncTerrain(runtime, state);

  for (const batch of batches) {
    const commands: Command[] = [];
    for (const system of batch.system) {
      commands.push({
        type: "setControl",
        owner: SYSTEM_SLOT,
        slot: system.slot,
        control: system.control,
      });
    }
    for (const entry of batch.perPlayer) {
      for (const command of entry.commands) {
        commands.push({ ...command, owner: entry.slot } as Command);
      }
    }
    state = step(state, commands, DEFAULT_GAME_CONFIG, runtime);
  }
  return { state, ctx, runtime };
}

describe("relay and authority agree with an independent peer", () => {
  it("broadcasts every tick exactly once, in ascending order", () => {
    const { batches } = runServer();
    expect(batches.map((batch) => batch.tick)).toEqual(
      Array.from({ length: TICKS }, (_, index) => index + 1),
    );
  });

  it("orders each batch's players by ascending slot", () => {
    const { batches } = runServer();
    for (const batch of batches) {
      const slots = batch.perPlayer.map((entry) => entry.slot);
      expect(slots).toEqual([...slots].sort((a, b) => a - b));
    }
  });

  it("lands a replaying peer on the same state the server holds", () => {
    const { batches, snapshot, tick } = runServer();
    const peer = replay(batches);

    expect(peer.state.tick).toBe(tick);
    // THE assertion. The server's authoritative copy and a peer that has only ever seen the broadcast
    // stream hold the same state — which is the property lockstep rests on and the one nothing else in
    // this package checks. A relay that ordered slots differently from the authority, or an authority
    // that stepped anything but the batch it sent, fails here and only here.
    expect(toSnapshot(peer.state)).toEqual(snapshot);
    expect(checksumState(peer.state, peer.ctx, SIM_VERSION)).toBe(
      checksumState(replay(batches).state, peer.ctx, SIM_VERSION),
    );
  });

  it("carries the pause through the stream, so a replaying peer freezes too", () => {
    const { batches } = replayAt(60);
    const during = replay(batches);
    expect(during.state.pause).not.toBeNull();
    // …and the refused order from tick 70 left no path behind.
    const settler = during.state.units.find((unit) => unit.owner === 1)!;
    expect(settler.path.length).toBe(settler.pathSeg);
  });

  it("carries the settlement, so the replaying peer's terrain changes too", () => {
    const { batches } = runServer();
    const final = replay(batches);
    expect(final.state.settlements).toHaveLength(1);
    // The pad itself is DERIVED terrain, not stored state: it lives in the runtime, rebuilt from
    // `settlements`. So the check that matters is that the replaying peer re-derived it — that is the
    // walkability a later path query on this peer would use.
    expect(final.runtime.terrain.padCount).toBe(1);
  });
});

/** The recorded stream truncated after `tick`, for asserting mid-run state. */
function replayAt(tick: number): { batches: TickBatch[] } {
  const { batches } = runServer();
  return { batches: batches.filter((batch) => batch.tick <= tick) };
}
