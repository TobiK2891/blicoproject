/**
 * The lockstep client's rules, all of which are invisible without a test.
 *
 * Three in particular: a command must not affect this tab before it comes back from the server; a
 * dropped submission must be re-queued rather than lost; and a pump that applies nothing must not
 * submit twice for the same tick, because last-write-wins at the relay would then discard the earlier
 * batch — including commands the player had already issued.
 */

import { describe, expect, it } from "vitest";
import {
  Biome,
  buildSimContext,
  CELL_SIZE,
  createHeightfield,
  DEFAULT_INPUT_DELAY,
  toSnapshot,
  type S2C,
  type SimContext,
  type SimTerrain,
  type WireCommand,
} from "@blico/shared";
import { NetMatch } from "./netMatch";

const SIZE = 65;

function context(): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(40);
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 11,
    field,
    walkable: new Uint8Array(SIZE * SIZE).fill(1),
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns: [
      { x: 10 * CELL_SIZE, z: 10 * CELL_SIZE },
      { x: 50 * CELL_SIZE, z: 50 * CELL_SIZE },
    ],
  };
  return buildSimContext(terrain, "b".repeat(64));
}

type Sent = { forTick: number; commands: WireCommand[] };

function harness(inputDelay = DEFAULT_INPUT_DELAY) {
  const sent: Sent[] = [];
  const checksums: { tick: number; hash: string }[] = [];
  const resends: number[] = [];
  const match = new NetMatch({
    ctx: context(),
    players: [
      { slot: 0, spawnIndex: 0 },
      { slot: 1, spawnIndex: 1 },
    ],
    localSlot: 0,
    inputDelay,
    hooks: {
      send: (forTick, commands) => sent.push({ forTick, commands }),
      reportChecksum: (tick, hash) => checksums.push({ tick, hash }),
      onResend: (count) => resends.push(count),
    },
  });
  return { match, sent, checksums, resends };
}

/** An authoritative batch for one tick, carrying `commands` on slot 0. */
function batch(tick: number, commands: WireCommand[] = []): Extract<S2C, { t: "tickCommands" }> {
  return {
    t: "tickCommands",
    tick,
    system: [],
    perPlayer: commands.length > 0 ? [{ slot: 0, commands }] : [],
  };
}

const move = (owner: number): WireCommand => ({
  type: "moveUnits",
  owner,
  unitIds: [owner + 1],
  x: 20 * CELL_SIZE,
  z: 20 * CELL_SIZE,
  queue: false,
});

describe("a command never affects this tab before the server returns it", () => {
  it("does not move a unit when the command is only submitted", () => {
    const h = harness();
    const before = { ...h.match.state.units[0]! };
    h.match.submit({ ...move(0), owner: 0 });
    h.match.pump();
    h.match.pump();

    const after = h.match.state.units[0]!;
    expect(after.x).toBe(before.x);
    expect(after.z).toBe(before.z);
    // Not stepped at all: nothing has arrived.
    expect(h.match.state.tick).toBe(0);
  });

  it("moves it once the batch carrying it arrives", () => {
    const h = harness();
    h.match.submit({ ...move(0), owner: 0 });
    h.match.pump();
    // The commands ride on the FURTHEST primed tick, so that is the batch to echo back.
    const submitted = h.sent.at(-1)!;

    h.match.receive(batch(1, submitted.commands));
    h.match.pump();
    expect(h.match.state.tick).toBe(1);
    expect(h.match.state.units[0]!.path.length).toBeGreaterThan(0);
  });

  it("stamps the owner from the local slot, not from the caller", () => {
    const h = harness();
    // A slot-3 owner from the UI would be a bug; it must not reach the wire.
    h.match.submit({ ...move(3), owner: 3 });
    h.match.pump();
    expect(h.sent.at(-1)!.commands[0]!.owner).toBe(0);
  });

  it("never sends a system command", () => {
    const h = harness();
    h.match.submit({ type: "setControl", owner: -1, slot: 1, control: 1 });
    h.match.pump();
    expect(h.sent.every((entry) => entry.commands.length === 0)).toBe(true);
  });
});

describe("submission planning", () => {
  it("primes the pipeline: every tick from the next one up to tick + inputDelay", () => {
    // THE deadlock this caught. The relay broadcasts a tick only once at least one submission exists for
    // it, and arms its deadline timer only for a tick that has one. Submitting solely for tick 3 leaves
    // ticks 1 and 2 with no submission from any peer and nothing scheduled to notice — the match froze
    // three ticks in, on a real server, and looked like a browser throttling problem.
    const h = harness(3);
    h.match.pump();
    expect(h.sent.map((entry) => entry.forTick)).toEqual([1, 2, 3]);
  });

  it("puts queued commands on the furthest tick, the earliest they can legally reach", () => {
    const h = harness(3);
    h.match.submit({ ...move(0), owner: 0 });
    h.match.pump();
    expect(h.sent[0]!.commands).toEqual([]);
    expect(h.sent[1]!.commands).toEqual([]);
    expect(h.sent[2]!.commands).toHaveLength(1);
  });

  it("adds exactly one tick per applied tick once the pipeline is full", () => {
    const h = harness(3);
    h.match.pump();
    h.match.receive(batch(1));
    h.match.pump();
    expect(h.sent.map((entry) => entry.forTick)).toEqual([1, 2, 3, 4]);
    expect(h.sent[3]!.commands).toEqual([]);
  });

  it("does not submit twice for the same tick when nothing arrived", () => {
    // Last-write-wins at the relay: a second submission for tick 3 would replace the first, silently
    // dropping commands the player had already issued.
    const h = harness(3);
    h.match.submit({ ...move(0), owner: 0 });
    h.match.pump();
    h.match.pump();
    h.match.pump();
    expect(h.sent).toHaveLength(3);
    expect(h.sent.filter((entry) => entry.commands.length > 0)).toHaveLength(1);
  });

  it("re-primes after a resync, so a rejoin cannot deadlock either", () => {
    const h = harness(3);
    h.match.resync({ ...toSnapshot(h.match.state), tick: 500 });
    h.match.pump();
    expect(h.sent.map((entry) => entry.forTick)).toEqual([501, 502, 503]);
  });
});

describe("a dropped submission", () => {
  it("is re-queued when the batch comes back short", () => {
    const h = harness(3);
    h.match.submit({ ...move(0), owner: 0 });
    h.match.pump();
    expect(h.sent.at(-1)!.commands).toHaveLength(1);

    // The relay missed the deadline for tick 3, so the batch carries nothing for our slot.
    h.match.receive(batch(3));
    expect(h.resends).toEqual([1]);

    // …and it goes out again on the next plan.
    h.match.receive(batch(1));
    h.match.pump();
    expect(h.sent.at(-1)!.commands).toHaveLength(1);
  });

  it("stays silent when the batch comes back complete", () => {
    const h = harness(3);
    h.match.submit({ ...move(0), owner: 0 });
    h.match.pump();
    h.match.receive(batch(3, h.sent.at(-1)!.commands));
    expect(h.resends).toEqual([]);
  });

  it("stays silent for an empty submission that comes back empty", () => {
    const h = harness(3);
    h.match.pump();
    h.match.receive(batch(3));
    expect(h.resends).toEqual([]);
  });
});

describe("catching up", () => {
  it("applies one tick per pump while keeping pace", () => {
    const h = harness();
    for (let tick = 1; tick <= 3; tick++) h.match.receive(batch(tick));
    h.match.pump();
    // Three waiting, three behind — under the threshold, so motion stays smooth.
    expect(h.match.state.tick).toBe(1);
  });

  it("drains the inbox once it has fallen far behind", () => {
    // A backgrounded tab returns to a burst. A client twenty ticks behind is not playing, it is
    // catching up, and interpolating through the backlog would take a second of wall clock.
    const h = harness();
    for (let tick = 1; tick <= 20; tick++) h.match.receive(batch(tick));
    h.match.pump();
    expect(h.match.state.tick).toBe(20);
    expect(h.match.behind).toBe(0);
  });

  it("ignores a batch for a tick already stepped", () => {
    const h = harness();
    h.match.receive(batch(1));
    h.match.pump();
    h.match.receive(batch(1));
    h.match.pump();
    expect(h.match.state.tick).toBe(1);
  });
});

describe("checksums", () => {
  it("reports on the ticks peers compare and no others", () => {
    const h = harness();
    for (let tick = 1; tick <= 100; tick++) {
      h.match.receive(batch(tick));
      h.match.pump();
    }
    expect(h.checksums.map((entry) => entry.tick)).toEqual([100]);
    expect(h.checksums[0]!.hash).toMatch(/^[0-9a-f]+$/);
  });
});

describe("resync", () => {
  it("adopts the server's state and forgets everything in flight", () => {
    const h = harness();
    h.match.receive(batch(1));
    h.match.pump();
    h.match.receive(batch(2));

    // The server's state is fifty ticks ahead of ours. The batch queued for tick 2 is meaningless now
    // and must not be applied on top — that would step a tick the server has long passed.
    const ahead = { ...toSnapshot(h.match.state), tick: 50 };
    h.match.resync(ahead);
    expect(h.match.state.tick).toBe(50);
    h.match.pump();
    expect(h.match.state.tick).toBe(50);
  });

  it("submits relative to the resynced state, not the old one", () => {
    const h = harness(3);
    h.match.resync({ ...toSnapshot(h.match.state), tick: 500 });
    h.match.pump();
    expect(h.sent.at(-1)!.forTick).toBe(503);
  });
});

describe("a hole in the tick stream", () => {
  it("asks for a resync when the next tick will never arrive", () => {
    // The bug that stalled the first woken match: the server broadcast tick N+1 while this client was
    // still deriving its world, so the inbox filled with N+2 onward and the client waited forever for a
    // tick that had already gone out. Being merely behind must NOT trigger this; a hole must.
    const resyncs: number[] = [];
    const h = harnessWith((count) => resyncs.push(count));
    h.match.receive(batch(2));
    h.match.receive(batch(3));
    for (let k = 0; k < 19; k++) h.match.pump();
    expect(resyncs).toHaveLength(0);
    h.match.pump();
    expect(resyncs).toHaveLength(1);
  });

  it("stays quiet while it is merely behind", () => {
    const resyncs: number[] = [];
    const h = harnessWith((count) => resyncs.push(count));
    for (let tick = 1; tick <= 30; tick++) h.match.receive(batch(tick));
    for (let k = 0; k < 40; k++) h.match.pump();
    expect(resyncs).toEqual([]);
    expect(h.match.state.tick).toBe(30);
  });

  it("stays quiet with an empty inbox — that is just a quiet match", () => {
    const resyncs: number[] = [];
    const h = harnessWith((count) => resyncs.push(count));
    for (let k = 0; k < 40; k++) h.match.pump();
    expect(resyncs).toEqual([]);
  });
});

/** Harness variant that records resync requests. */
function harnessWith(onResync: (count: number) => void) {
  const sent: Sent[] = [];
  const match = new NetMatch({
    ctx: context(),
    players: [
      { slot: 0, spawnIndex: 0 },
      { slot: 1, spawnIndex: 1 },
    ],
    localSlot: 0,
    inputDelay: DEFAULT_INPUT_DELAY,
    hooks: {
      send: (forTick, commands) => sent.push({ forTick, commands }),
      reportChecksum: () => {},
      requestResync: () => onResync(1),
    },
  });
  return { match, sent };
}
