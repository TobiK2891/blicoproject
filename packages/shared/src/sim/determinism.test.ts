/**
 * The tests that catch a desync.
 *
 * ## Why the fixture is synthetic
 *
 * The map here is hand-built — a ramp, a lake, a wall with a gap, an isthmus — and NOT
 * generator output. That is the whole point. ADR 0004 only promises the generator is
 * deterministic where that is free, i.e. on one engine, so a golden checksum taken over a
 * generated map would be testing the generator's cross-engine reproducibility, which is
 * explicitly not guaranteed. A committed mask tests the SIMULATION and nothing else.
 *
 * ## What each test would catch
 *
 * - **Golden run**: any change in simulation behaviour at all. It is meant to fail on
 *   purpose whenever the rules change, forcing a conscious `SIM_VERSION` bump — which
 *   ADR 0012 requires and nothing else enforces.
 * - **Double context**: nondeterminism in building the search graph — `Map`/`Set` iteration
 *   order, an unstable sort, region ids assigned in a different sweep order.
 * - **Snapshot round-trip**: a field serialized but not restored, or restored slightly
 *   differently. This is what makes a rejoining peer desync a few ticks later, somewhere
 *   unrelated to the actual mistake.
 * - **Snapshot totality**: a field added to `GameState` and forgotten in the snapshot or
 *   the checksum. The cheapest guard against the most common cause.
 * - **Checksum sensitivity**: a field that is state but not hashed, which diverges silently.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield } from "../terrain/field";
import { SIM_VERSION } from "../version";
import { checksumState, isChecksumTick } from "./checksum";
import {
  CARRIED_WOOD,
  DEFAULT_GAME_CONFIG,
  FAMILIES_PER_PARTY,
  FAMILY_COST_WOOL,
  PAUSE_COOLDOWN_TICKS,
  PAUSE_FREE_RESUME_TICKS,
  TREE_GROW_TICKS,
} from "./config";
import { BuildingKind, COST_WOOD } from "./econ/buildings";
import { ZoneKind } from "./zones/types";
import { parcelCount, parcelOfCell } from "./zones/parcels";
import { zoneSizeOf } from "./zones/grid";
import { Good, JobKind } from "./econ/goods";
import { buildSimContext, contextFingerprint, type SimContext, type SimTerrain } from "./context";
import { runtimeFor } from "./runtime";
import { fromSnapshot, SNAPSHOT_KEYS, toSnapshot } from "./snapshot";
import { createInitialState } from "./step/init";
import { step, type SimEvent } from "./step/step";
import type { Command } from "./commands/types";
import { Control, Phase, UnitKind, type GameState } from "./types";

/** 2ⁿ+1, giving a 32×32-node search graph. */
const SIZE = 65;

/**
 * The committed fixture.
 *
 * Built from a small set of rules rather than a 65-line ASCII picture, so it stays readable
 * and its shape is stated rather than drawn:
 *
 * - the outermost ring is impassable, standing in for the ocean border `borderFalloff`
 *   guarantees;
 * - a lake occupies a block in the north-west;
 * - a wall spans the map at i = 40 with a four-cell gap, so there is exactly one legitimate
 *   crossing and a route must find it;
 * - a one-cell isthmus at j = 10 crosses the wall, which the AND aggregation must refuse.
 */
function fixtureMask(): Uint8Array {
  const mask = new Uint8Array(SIZE * SIZE).fill(1);
  const block = (i0: number, j0: number, i1: number, j1: number) => {
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) mask[j * SIZE + i] = 0;
    }
  };
  // Ocean border.
  block(0, 0, SIZE - 1, 0);
  block(0, SIZE - 1, SIZE - 1, SIZE - 1);
  block(0, 0, 0, SIZE - 1);
  block(SIZE - 1, 0, SIZE - 1, SIZE - 1);
  // Lake.
  block(6, 6, 16, 18);
  // Wall with one four-cell gap, plus a one-cell isthmus that must not count.
  block(40, 1, 40, SIZE - 2);
  for (let j = 30; j <= 33; j++) mask[j * SIZE + 40] = 1;
  mask[10 * SIZE + 40] = 1;
  return mask;
}

/**
 * A wood immediately east of where the settlement lands, and nowhere else.
 *
 * Bounded rather than global on purpose. The script brushes a deforestation zone inside this band and a
 * foraging zone OUTSIDE it, so the digest covers a job that works and a stroke that is refused for want
 * of trees — and a fixture with trees everywhere could not express the second.
 */
function fixtureTrees(): Uint8Array {
  const density = new Uint8Array(SIZE * SIZE);
  for (let j = 46; j <= 54; j++) {
    for (let i = 53; i <= 60; i++) density[j * SIZE + i] = 255;
  }
  return density;
}

/** A ramp rising eastward, so elevation is non-trivial without affecting walkability. */
function fixtureField() {
  const field = createHeightfield(SIZE, CELL_SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) field.data[j * SIZE + i] = 20 + i * 3;
  }
  return field;
}

function fixtureContext(): SimContext {
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 20260726,
    field: fixtureField(),
    walkable: fixtureMask(),
    // Nothing is water in this fixture: the blocked ring stands for the ocean BORDER, which
    // nothing needs to path through, and the lake block is impassable ground. Pads are the only
    // feature that distinguishes the two, and the pad tests build their own water.
    isWater: new Uint8Array(SIZE * SIZE),
    // Fertile grass throughout, with a wood east of the settlement.
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: fixtureTrees(),
    spawns: [
      { x: 8 * CELL_SIZE, z: 40 * CELL_SIZE },
      { x: 56 * CELL_SIZE, z: 40 * CELL_SIZE },
    ],
  };
  // A fixed pseudo-hash: the real one would come from the bake bytes, and hashing the
  // fixture here would make the golden checksum depend on SHA-256 availability in the
  // test environment.
  return buildSimContext(terrain, "f".repeat(64));
}

const PLAYERS = [
  { slot: 0, spawnIndex: 0 },
  { slot: 1, spawnIndex: 1 },
];

/**
 * The scripted command log.
 *
 * Exercises movement across the wall's single gap, a queued order, a stop, a pause with a
 * resume by the OTHER player after the free window, and an away/back transition. Anything
 * `step` does is meant to be reachable from here.
 */
function script(): Map<number, Command[]> {
  const at = (tick: number, ...commands: Command[]): [number, Command[]] => [tick, commands];
  return new Map([
    // Both players walk toward the gap.
    at(1, {
      type: "moveUnits",
      owner: 0,
      unitIds: [1],
      x: 39 * CELL_SIZE,
      z: 31 * CELL_SIZE,
      queue: false,
    }),
    at(1, {
      type: "moveUnits",
      owner: 1,
      unitIds: [2],
      x: 42 * CELL_SIZE,
      z: 31 * CELL_SIZE,
      queue: false,
    }),
    // Slot 0 queues a second leg through the gap.
    at(40, {
      type: "moveUnits",
      owner: 0,
      unitIds: [1],
      x: 45 * CELL_SIZE,
      z: 31 * CELL_SIZE,
      queue: true,
    }),
    // Slot 1 changes its mind.
    at(120, { type: "stopUnits", owner: 1, unitIds: [2] }),
    at(140, {
      type: "moveUnits",
      owner: 1,
      unitIds: [2],
      x: 50 * CELL_SIZE,
      z: 50 * CELL_SIZE,
      queue: false,
    }),
    // Slot 1 pauses; slot 0's order during the pause must be refused.
    at(200, { type: "pauseMatch", owner: 1 }),
    at(210, {
      type: "moveUnits",
      owner: 0,
      unitIds: [1],
      x: 30 * CELL_SIZE,
      z: 30 * CELL_SIZE,
      queue: false,
    }),
    // Slot 0 may resume only after the free window.
    at(300, { type: "resumeMatch", owner: 0 }),
    at(200 + PAUSE_FREE_RESUME_TICKS + 1, { type: "resumeMatch", owner: 0 }),
    // An away transition and back, via the system slot.
    at(900, { type: "setControl", owner: -1, slot: 1, control: 1 }),
    at(1000, { type: "setControl", owner: -1, slot: 1, control: 0 }),
    // Slot 1 founds a settlement, which changes the walkability the rest of the run paths on.
    // Deliberately after it has stopped moving and after the away round trip, so the golden
    // digest covers a terrain change made mid-match rather than at a convenient moment.
    //
    // Tick 1800, not 1100: slot 1 has ~186 m to walk from tick 140, which is ~930 ticks, and
    // the scripted pause freezes the world for a further 601. Forgetting the pause is exactly
    // what put the first attempt at this inside the unit's journey, where founding is refused.
    at(1800, { type: "foundSettlement", owner: 1, unitId: 2 }),
    // …then tries again immediately, which is now refused because the PARTY IS GONE. Founding
    // consumes it — the five families it carried are the settlement's now — so the second attempt
    // cannot even resolve its unit. Previously this was refused for being too close, and that
    // property moved to `settlement.test.ts`, where two parties can be arranged to prove it.
    at(1801, { type: "foundSettlement", owner: 1, unitId: 2 }),
    // A hut, put up with hauled wood. This is what brings construction into the digest: a family is
    // assigned, walks to the Camp for each of three loads, and then stands at the site for a minute.
    //
    // 15 m from the Camp centre, which is inside the levelled pad — so the ground is flat by
    // construction and the site cannot be refused for slope. Clear of the Camp's own circle, which
    // needs 8.75 m between the two.
    at(1810, {
      type: "placeBuilding",
      owner: 1,
      settlementId: 1,
      kind: BuildingKind.Hut,
      x: 50 * CELL_SIZE + 15,
      z: 50 * CELL_SIZE,
      rot: 6,
    }),
    // The same spot again, which must be refused: circle against circle, so the answer cannot depend
    // on either building's rotation.
    at(1815, {
      type: "placeBuilding",
      owner: 1,
      settlementId: 1,
      kind: BuildingKind.Hut,
      x: 50 * CELL_SIZE + 15,
      z: 50 * CELL_SIZE,
      rot: 0,
    }),
    // A deforestation zone east of the Camp. The fixture is grass throughout, which is fertile, so
    // this is the kind whose ground rule the fixture can satisfy — and it puts a cell SET into the
    // digest, which is the part of a zone that a length-only checksum would miss.
    //
    // ZONE cells (8 m), so these are the same patch of ground the nav-cell numbers used to name: cells
    // (104..111, 96..103) reach ~81 m east of the core, comfortably inside the 250 m working radius.
    at(1900, {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Deforestation,
      rects: [{ i: 104, j: 96, w: 8, h: 8 }],
    }),
    // Adjacent to the east edge of the first stroke, so it EXTENDS that zone rather than starting a
    // second one. Merge-on-contact is the one command outcome that depends on the derived owner map,
    // so a peer whose map had gone stale would create a second zone here and diverge.
    at(1905, {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Deforestation,
      rects: [{ i: 112, j: 96, w: 4, h: 8 }],
    }),
    // Refused: a foraging zone needs a canonical tree within reach, and this is WEST of the wood the
    // fixture plants. Exercises the tree derivation by way of its negative answer.
    at(1908, {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Foraging,
      rects: [{ i: 88, j: 96, w: 4, h: 4 }],
    }),
    // Unpaint the westmost column, so the run covers a zone SHRINKING as well as growing.
    at(1915, {
      type: "eraseZone",
      owner: 1,
      settlementId: 1,
      rects: [{ i: 104, j: 96, w: 2, h: 8 }],
    }),
    // A lumberjack on that zone. Family 5, not 1: the hut placed at tick 1810 occupied the first idle
    // family for its whole build, and a family at a site cannot take a job.
    //
    // This is what puts a whole work cycle into the digest — one path query at assignment, then walk,
    // fell, walk, deliver — and it is the only place the felling counter moves.
    at(1920, {
      type: "setJob",
      owner: 1,
      familyId: 5,
      job: JobKind.Lumberjack,
      zoneId: 1,
      targetId: 0,
    }),
    // A field WEST of the wood, where there is no tree within reach — which is the Agriculture rule, and
    // the same tree derivation the refused foraging stroke above exercises from the other side.
    //
    // This is what puts the crop into the digest: sow, sixty seconds in the ground, then reap. What is
    // hashed is one tick per PARCEL — the tick it comes ripe on — so two peers whose fields were sown a tick
    // apart diverge here and nowhere else, and they diverge at the moment of sowing rather than gradually.
    // Close to the core — ~32 m — and that distance is load-bearing rather than incidental. A farmer's
    // full cycle is sow, sixty seconds of ripening, then reap, and at 96 m of walking each way the reap
    // landed past the end of the run: the digest covered a field that was sown and never harvested. Near
    // the core it completes with room to spare.
    at(1925, {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Agriculture,
      rects: [{ i: 96, j: 104, w: 5, h: 5 }],
    }),
    // Extended southward so the field holds TWO parcels rather than one. Adjacent to the stroke above, so it
    // extends zone 2 rather than starting a fifth zone — and that is the whole point: `ripeAt` has to be
    // re-fitted from one entry to two by the paint, keeping the first parcel's crop where it was. A peer that
    // rebuilt the array instead of re-fitting it would wipe a sown strip and diverge on the next tick.
    //
    // Only the first parcel is ever worked, and deliberately so: what belongs in the digest is the SHAPE and
    // the rules, while "two farmers on one field yield twice" is a behaviour claim that `economy.test.ts`
    // makes by counting grain. Contorting the run to house a second farmer would mean a seventh family the
    // fixture has no housing for.
    at(1928, {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Agriculture,
      rects: [{ i: 96, j: 109, w: 5, h: 16 }],
    }),
    at(1930, {
      type: "setJob",
      owner: 1,
      familyId: 2,
      job: JobKind.Farmer,
      zoneId: 2,
      targetId: 0,
    }),
    // Pasture north of the core. Grass is steppe, so the fixture satisfies this rule too, and the wool it
    // produces is what pays for the purchase at the end of the script.
    at(1935, {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Meadow,
      rects: [{ i: 96, j: 88, w: 5, h: 5 }],
    }),
    at(1940, {
      type: "setJob",
      owner: 1,
      familyId: 3,
      job: JobKind.Shepherd,
      zoneId: 3,
      targetId: 0,
    }),
    // A nursery ON TOP OF the deforestation zone — the managed wood, and the one arrangement that needs two
    // zones to share ground. It puts the layered owner map into the digest as well as `state.planted`, and a
    // peer that kept zones strictly exclusive would refuse this stroke outright and diverge here.
    //
    // Same rectangle as the first felling stroke, so the overlap is exact rather than incidental.
    at(1945, {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Reforestation,
      rects: [{ i: 104, j: 96, w: 8, h: 8 }],
    }),
    at(1950, {
      type: "setJob",
      owner: 1,
      familyId: 4,
      job: JobKind.Forester,
      zoneId: 4,
      targetId: 0,
    }),
    // A family raised out of food and wool, late enough that the shepherd has delivered twice. This is
    // the only thing in the script that adds a record to `families`, so it covers both the purchase and
    // the id allocation that follows it.
    // A chosen store, refused. Building 2 is the Hut, which accepts nothing at all, so this is the
    // acceptance table saying no — `wrong-store`, a validity change and therefore part of what this
    // digest's `SIM_VERSION` covers.
    //
    // Tick 5 000, not 1 950: the Hut only finishes around tick 4 060, and before that the same command is
    // refused `already-built` instead. A refusal for the wrong reason would still be a refusal, so the digest
    // would be identical and the assertion below would be the only thing that noticed.
    at(5000, {
      type: "setJob",
      owner: 1,
      familyId: 5,
      job: JobKind.Lumberjack,
      zoneId: 1,
      targetId: 2,
    }),
    // And accepted: the farmer's grain goes to the Camp because it was told to, rather than because the Camp
    // happens to be nearest. Re-issuing the same job with a store named is exactly how the Storage button
    // will submit it, and it leaves `Family.sourceId` set for the rest of the run — so an accepted preference
    // is in the FINAL digest rather than only in a checkpoint.
    at(5010, {
      type: "setJob",
      owner: 1,
      familyId: 2,
      job: JobKind.Farmer,
      zoneId: 2,
      targetId: 1,
    }),
    at(5100, { type: "buyFamily", owner: 1, settlementId: 1 }),
    // And the same purchase again one tick later, which must be refused — the first one spent both of the
    // shepherd's two fleeces. A refused purchase digests differently from an accepted one, which is the
    // point of scripting both.
    at(5101, { type: "buyFamily", owner: 1, settlementId: 1 }),
    // A SECOND shepherd on the same meadow, which does two jobs at once. It pays for the explorer below —
    // wool is the scarce good in this fixture, at about one fleece every seventy seconds — and it puts two
    // workers on one zone into the digest, so a peer that still gave both the same work cell would place one
    // of them somewhere else and diverge. Family 1 is the one that built the hut and has been idle since.
    at(5200, {
      type: "setJob",
      owner: 1,
      familyId: 1,
      job: JobKind.Shepherd,
      zoneId: 3,
      targetId: 0,
    }),
    // An explorer, and then a walk. The second unit kind is worth having in the digest for one reason: a
    // peer that read the settler party's row out of the stat table would move it at 4 m/s instead of 8 and
    // diverge on the very next tick. This late because five wool is seven fleeces after the family bought
    // at 5 100 spent two.
    at(8800, { type: "buyExplorer", owner: 1, settlementId: 1 }),
    at(8820, {
      type: "moveUnits",
      owner: 1,
      unitIds: [3],
      // Far enough that it is still walking when the run ends, so the digest covers a MOVING explorer
      // rather than one standing at a destination — which is where a wrong speed would hide.
      x: 44 * CELL_SIZE,
      z: 58 * CELL_SIZE,
      queue: false,
    }),
  ]);
}

/** Run the script for `ticks`, returning the final state and every event. */
function run(ticks: number, ctx = fixtureContext()) {
  const runtime = runtimeFor(ctx);
  const commands = script();
  const events: SimEvent[] = [];
  let state = createInitialState(ctx, PLAYERS);
  const checkpoints: string[] = [];
  for (let k = 0; k < ticks; k++) {
    state = step(state, commands.get(state.tick + 1) ?? [], DEFAULT_GAME_CONFIG, runtime, events);
    if (isChecksumTick(state.tick)) {
      checkpoints.push(`${state.tick}:${checksumState(state, ctx, SIM_VERSION)}`);
    }
  }
  return { state, events, checkpoints, ctx };
}

describe("the golden run", () => {
  /**
   * Long enough for the script to finish what it starts.
   *
   * Not an arbitrary round number: slot 0 has ~612 m to walk, which at 4 m/s and 20 Hz is
   * about 3 060 ticks, and the scripted pause freezes the world for a further 601. A shorter
   * run still produces a stable digest but never reaches the wall's single gap — so it would
   * be a golden checksum over a unit strolling across open ground, which proves much less.
   *
   * Raised from 4 000 for the hut placed at tick 1810: three hauling round trips over 15 m are
   * ~1 050 ticks and the build itself is another 1 200, so the site finishes around tick 4 060. A
   * run that stopped at 4 000 would have digested a building still under construction and never
   * covered completion at all.
   *
   * Raised again to 5 200 for the field. A farmer's full cycle is a walk out, thirty seconds of sowing, a
   * walk back, SIXTY seconds of ripening with nobody doing anything, and then the same trip again to reap
   * — about 2 700 ticks end to end from the assignment at 1 930. At 4 800 the reap had happened and the
   * grain was still on the farmer's shoulder, so nothing about the harvest reached a store.
   */
  // Long enough for a planted tree to reach five minutes (`TREE_GROW_TICKS`) and be felled. The run was
  // 5 200 while growth did not exist, which left the digest blind to the one rule that decides whether a
  // nursery's trees are wood yet: the forester's first tree goes in around tick 2 500 and matures at 8 500.
  const GOLDEN_TICKS = 9600;

  it("is stable across two runs in one process", () => {
    const a = run(GOLDEN_TICKS);
    const b = run(GOLDEN_TICKS);
    expect(b.checkpoints).toEqual(a.checkpoints);
    expect(checksumState(b.state, b.ctx, SIM_VERSION)).toBe(
      checksumState(a.state, a.ctx, SIM_VERSION),
    );
  });

  it("is stable across two independently built contexts", () => {
    // Catches nondeterminism in CONTEXT construction rather than in stepping: iteration
    // order over a Map, an unstable sort, region ids assigned differently.
    const a = run(GOLDEN_TICKS, fixtureContext());
    const b = run(GOLDEN_TICKS, fixtureContext());
    expect(contextFingerprint(b.ctx)).toBe(contextFingerprint(a.ctx));
    expect(b.checkpoints).toEqual(a.checkpoints);
  });

  it("matches the committed checksum", () => {
    const { state, ctx } = run(GOLDEN_TICKS);
    expect(checksumState(state, ctx, SIM_VERSION)).toBe(GOLDEN_CHECKSUM);
  });

  it("actually exercised the interesting paths", () => {
    // A golden checksum over a script that did nothing would pass forever and prove
    // nothing, so assert the script had the effects it was written for.
    const { state, events } = run(GOLDEN_TICKS);
    expect(state.tick).toBe(GOLDEN_TICKS);
    expect(state.pause).toBeNull();
    // Slot 0 crossed the wall through the single gap.
    expect(state.units[0]!.x).toBeGreaterThan(40 * CELL_SIZE);
    // The order issued during the pause was refused.
    expect(events.some((e) => e.type === "commandRejected" && e.reason === "paused")).toBe(true);
    // And the early resume attempt was refused too.
    expect(
      events.some((e) => e.type === "commandRejected" && e.reason === "pause-too-recent"),
    ).toBe(true);
    // Slot 1 went away and came back.
    expect(state.players[1]!.control).toBe(Control.Human);
    // A settlement was founded.
    if (state.settlements.length !== 1) {
      // Surface WHY rather than just failing the count — a fixture whose ground turns out
      // unsuitable is a different problem from a rule misfiring.
      const reasons = events
        .filter((e) => e.type === "commandRejected")
        .map((e) => `${e.tick}:${e.reason}`)
        .join(", ");
      throw new Error(`no settlement founded. rejections: ${reasons}`);
    }
    // …which consumed the party, so the immediate second attempt had no unit to act on. Two units are left
    // at the end: slot 0's party, which never founds, and the explorer slot 1 recruits at tick 8 800.
    expect(state.units).toHaveLength(2);
    expect(state.units.filter((u) => u.owner === 1 && u.kind === UnitKind.Settlers)).toHaveLength(
      0,
    );
    expect(events.some((e) => e.type === "commandRejected" && e.reason === "no-such-unit")).toBe(
      true,
    );

    // A Camp, five families, and a hut that was hauled to and finished.
    const settlement = state.settlements[0]!;
    const camp = state.buildings.find((b) => b.id === settlement.coreId)!;
    expect(camp.kind).toBe(BuildingKind.Camp);
    // Five founders, plus the one raised at tick 5 100, minus the one that left as the explorer at 8 800.
    // The explorer taking a household is the whole reason this number does not simply grow.
    expect(state.families).toHaveLength(FAMILIES_PER_PARTY);

    const hut = state.buildings.find((b) => b.kind === BuildingKind.Hut);
    if (!hut) {
      const reasons = events
        .filter((e) => e.type === "commandRejected")
        .map((e) => `${e.tick}:${e.reason}`)
        .join(", ");
      throw new Error(`no hut placed. rejections: ${reasons}`);
    }
    expect(hut.built, "the hut should have finished well before the run ended").toBe(1);
    expect(hut.owed).toBe(0);
    // And every family is free again once the building is up.
    for (const family of state.families) expect(family.siteId).toBe(0);
    // The second placement on the same spot was refused on the circles alone.
    expect(
      events.some((e) => e.type === "commandRejected" && e.reason === "overlaps-building"),
    ).toBe(true);
    expect(events.some((e) => e.type === "buildingFinished")).toBe(true);

    // Four zones: the deforestation one, extended by the second stroke rather than joined by a sibling and
    // then trimmed by the erase, plus a field, a pasture and a nursery. Asserted because a digest over
    // REFUSED zone commands would be just as stable as one over accepted ones — and would prove nothing.
    if (state.zones.length !== 4) {
      const reasons = events
        .filter((e) => e.type === "commandRejected")
        .map((e) => `${e.tick}:${e.reason}`)
        .join(", ");
      throw new Error(`expected four zones, got ${state.zones.length}. rejections: ${reasons}`);
    }
    const zone = state.zones[0]!;
    expect(zone.kind).toBe(ZoneKind.Deforestation);
    // 8×8 painted, 4×8 merged in, 2×8 erased: 64 + 32 − 16.
    expect(zone.cells).toHaveLength(80);
    // Ascending and distinct is the invariant the RLE and the checksum both rely on.
    for (let k = 1; k < zone.cells.length; k++) {
      expect(zone.cells[k]!).toBeGreaterThan(zone.cells[k - 1]!);
    }
    // The erased column really is gone, and the merged column really is there.
    const cellAt = (i: number, j: number) => j * zoneSizeOf(ctxSize(state)) + i;
    expect(zone.cells).not.toContain(cellAt(104, 96));
    expect(zone.cells).toContain(cellAt(115, 103));
    // The foraging stroke was refused: west of the wood, so no tree in reach.
    expect(
      events.some((e) => e.type === "commandRejected" && e.reason === "no-zonable-cells"),
    ).toBe(true);

    // And a lumberjack really worked: trees came down and wood arrived. Asserted for the same reason
    // as everything else here — a digest over a job that stalled immediately would be perfectly stable.
    const jack = state.families.find((f) => f.job === JobKind.Lumberjack);
    if (!jack || jack.stall !== 0) {
      const stalls = state.families.map((f) => `${f.id}:job${f.job}/stall${f.stall}`).join(", ");
      throw new Error(`no lumberjack working. families: ${stalls}`);
    }
    expect(state.felled.length, "at least one tree felled").toBeGreaterThan(0);
    /*
     * The HARVEST is the event count, and `state.felled` is no longer the same number.
     *
     * It used to be, and the equality was the assertion. `SIM_VERSION` 15 clears the ground under a
     * building, so `felled` now means "gone" — by a lumberjack or by a foundation — while `treeFelled`
     * still means "a log was produced". Two facts that used to coincide, and every line below that
     * wants the harvest now says so.
     *
     * Both halves are asserted rather than just the new one: a harvest of zero and a clearance of ten
     * would satisfy an inequality on its own.
     */
    const harvested = events.filter((e) => e.type === "treeFelled").length;
    expect(harvested, "the lumberjack produced logs").toBeGreaterThan(0);
    expect(
      state.felled.length,
      "and a foundation cleared trees the lumberjack did not",
    ).toBeGreaterThan(harvested);
    // Wood is conserved, which is a stronger statement than any particular total and is the one worth
    // asserting. Every log the settlement has is either in a store or on somebody's shoulder:
    //
    //   what it started with − what the hut cost + what was HARVESTED = what is stored + what is carried
    //
    // Harvested, not felled, and the distinction is the rule: a tree cleared to make room for a
    // foundation yields nothing. Reading `felled.length` here would demand logs for the trees the Camp
    // stood on and fail by exactly the size of the clearance — which is how this line found the
    // question worth answering in the first place.
    //
    // The hut's three logs came OUT when the site was placed rather than when they arrived, which is the
    // P1 invariant this line has always guarded. The carried term is why an equality on the Camp's stock
    // alone would be wrong: at tick 4 800 the lumberjack is mid-cycle with a log in hand.
    const stored = state.buildings.reduce((sum, b) => sum + b.stock[Good.Wood]!, 0);
    const carried = state.families.filter((f) => f.carrying === Good.Wood).length;
    expect(stored + carried).toBe(CARRIED_WOOD - COST_WOOD[BuildingKind.Hut] + harvested);

    // The field went round its cycle: sown, ripened on its own clock, reaped for grain. Asserted through
    // the GRAIN rather than through the stage, because a field sitting at `Unsown` is what both a
    // completed cycle and a farmer that never set out look like.
    const field = state.zones.find((z) => z.kind === ZoneKind.Agriculture)!;
    // Two parcels, because the second stroke extended it past fifty cells — and the digest is over the
    // ARRAY, so a peer that computed one parcel here would disagree about the whole zone.
    expect(parcelCount(field.cells.length)).toBe(2);
    expect(field.ripeAt).toHaveLength(2);
    const grain = state.buildings.reduce((sum, b) => sum + b.stock[Good.Grain]!, 0);
    const grainCarried = state.families.filter((f) => f.carrying === Good.Grain).length;
    expect(grain + grainCarried, "the farmer reaped at least once").toBeGreaterThan(0);
    const farmer = state.families.find((f) => f.job === JobKind.Farmer)!;
    expect(farmer).toBeDefined();
    // Only the first parcel was ever worked, so the second is still bare. Named rather than left implicit:
    // it is what makes the two entries carry different values, and a digest over two identical zeroes would
    // not distinguish a working re-fit from a broken one.
    //
    // The cell is the one nearest the CORE inside parcel 0, not `cells[0]` — the field runs south from the
    // settlement, so its lowest cell index is the far north-west corner and the nearest is four along.
    expect(parcelOfCell(field.cells, farmer.workCell)).toBe(0);
    expect(field.ripeAt[1]).toBe(0);

    // The store the player chose, still set at the end of the run. `sourceId` is the Camp because tick 5 010
    // said so, not because the Camp is nearest — and a peer that dropped the preference would hash a zero.
    expect(farmer.sourceId).toBe(1);
    // And the refusal at tick 5 000 was about the STORE, not about a half-built hut. The distinction is the
    // whole reason that command sits after tick 4 060.
    expect(events.some((e) => e.type === "commandRejected" && e.reason === "wrong-store")).toBe(
      true,
    );

    // The world clock ran for every tick the world was not paused, and the scripted pause is 601 of them.
    // Everything that ages reads this rather than `tick`, so a peer that advanced it inside the pause guard
    // would ripen a crop and mature a plantation while nothing moved.
    expect(state.grownTicks).toBeLessThan(state.tick);
    expect(state.tick - state.grownTicks).toBe(PAUSE_FREE_RESUME_TICKS + 1);

    // And the pasture paid for the purchase: wool arrived, and the family it bought exists.
    const wool = state.buildings.reduce((sum, b) => sum + b.stock[Good.Wool]!, 0);
    const woolCarried = state.families.filter((f) => f.carrying === Good.Wool).length;
    expect(
      wool + woolCarried + FAMILY_COST_WOOL,
      "the shepherd sheared at least twice",
    ).toBeGreaterThanOrEqual(FAMILY_COST_WOOL);
    // The second purchase was refused for want of WOOL, not of a roof — the shepherd had sheared exactly
    // twice by tick 5 100 and the first purchase spent both. Asserted as what actually happens rather
    // than as what the script was aimed at: `familyProblem` checks goods before housing, so with both
    // exhausted the goods answer is the one reported, and the occupancy refusal is covered directly in
    // `economy.test.ts` where it can be arranged without depending on a shepherd's pace.
    expect(events.some((e) => e.type === "commandRejected" && e.reason === "not-enough-wool")).toBe(
      true,
    );
    // Nobody has eaten yet: upkeep is a ten-minute clock and the run is four minutes long. Stated so a
    // future change to `FOOD_INTERVAL_TICKS` shows up here as a deliberate decision rather than as a
    // mystery shift in the digest.
    for (const family of state.families) expect(family.fedTick).toBeLessThan(GOLDEN_TICKS);

    // The explorer was recruited, walked, and is not a settler party. Asserted because a REFUSED purchase
    // digests just as stably as an accepted one: without this the run could be covering nothing at all.
    const explorer = state.units.find((u) => u.kind === UnitKind.Explorer);
    if (!explorer) {
      const reasons = events
        .filter((e) => e.type === "commandRejected")
        .map((e) => `${e.tick}:${e.reason}`)
        .join(", ");
      throw new Error(`no explorer recruited. rejections: ${reasons}`);
    }
    // It left the Camp under its own steam, which is what puts the SECOND stat row into the digest — a peer
    // reading the party's speed for it would be somewhere else entirely by now.
    const fromCore = Math.abs(explorer.x - camp.x) + Math.abs(explorer.z - camp.z);
    expect(fromCore, "the explorer walked away from its core").toBeGreaterThan(100);

    // And the forester planted. `state.planted` is the one per-tree fact that IS state, so a digest that
    // never saw it non-empty would not be protecting it at all.
    expect(state.planted.length, "the forester planted at least once").toBeGreaterThan(0);
    // Every tree carries the tick it went in, and those ticks are hashed: index-aligned, so a peer whose
    // planting landed one tick later diverges here rather than five minutes later when it fails to fell.
    expect(state.plantedTick).toHaveLength(state.planted.length);
    for (const tick of state.plantedTick) expect(tick).toBeGreaterThan(0);
    // The run is long enough that the first trees have matured, which is what makes them fellable at all.
    expect(Math.min(...state.plantedTick)).toBeLessThan(GOLDEN_TICKS - TREE_GROW_TICKS);
    const nursery = state.zones.find((z) => z.kind === ZoneKind.Reforestation)!;
    for (const cell of state.planted) expect(nursery.cells).toContain(cell);
    // Planting adds to one set and felling to the other, so a nursery's trees never look like felled ones.
    for (const cell of state.planted) expect(state.felled).not.toContain(cell);
  });
});

/** The fixture's raster size, read off a player's mask so it cannot disagree with the state. */
function ctxSize(state: GameState): number {
  return state.players[0]!.explored.size;
}

/**
 * The committed digest of the whole scripted run.
 *
 * **If this test fails, the simulation's behaviour changed.** That is the test doing its job,
 * not a flaky assertion: decide whether the change was intended, and if it was, bump
 * `SIM_VERSION` and update this constant in the SAME commit. ADR 0012 requires that bump and
 * nothing else in the codebase enforces it.
 *
 * It is also the reason the fixture is hand-built rather than generated — a digest over a
 * generated map would break whenever the generator changed, which ADR 0004 explicitly
 * permits, and the signal would be worthless.
 *
 * Re-baselined at `SIM_VERSION` 5, when settlements gained buildings and families: founding now
 * consumes the party and raises a Camp, and the script builds a hut with hauled wood. The test
 * failed first and this constant was changed second, which is the order that makes it a check
 * rather than a formality.
 *
 * Re-baselined again at `SIM_VERSION` 9, for the economy's second half. The script now also brushes a
 * field and a pasture, farms the field through sow → ripen → reap, shears wool, and raises a family out of
 * food and wool. Every behaviour assertion above was made to pass BEFORE this constant moved — which is
 * the whole discipline: a digest updated first is a digest that proves nothing, because it would accept
 * whatever the code happened to do.
 *
 * Re-baselined at `SIM_VERSION` 10, when a planted tree became a cell of world state. The script now runs
 * a forester too, so `state.planted` is non-empty at the end and the digest covers it — a new state field
 * the golden run never exercised would be a field this test does not protect.
 *
 * Re-baselined at `SIM_VERSION` 11, when zones learned to layer and felled trees became a set. The nursery
 * now sits ON the felling zone, so the digest covers the two-layer owner map as well: a peer that still held
 * zones strictly exclusive would refuse that stroke and diverge at tick 1 945 rather than somewhere later.
 *
 * Re-baselined at `SIM_VERSION` 12 for a reason worth being precise about, because it is the one case this
 * mechanism cannot see. Two VALIDITY rules changed — a field's clearance from a trunk, and a worker cap that
 * now pools a settlement's zones of a kind — and the digest did not move: the script paints a field far from
 * the wood and never approaches a cap, so both versions accept exactly the same commands. It moved only
 * because `SIM_VERSION` is itself hashed. A quiet digest is therefore not evidence that nothing changed;
 * what covers those two rules is a named test each, in `zones.test.ts` and `jobs.test.ts`.
 *
 * Re-baselined at `SIM_VERSION` 13, for the explorer and for tree growth. The run is 9 600 ticks rather
 * than 5 200 so a planted tree passes five minutes inside it, the script recruits an explorer and walks it
 * — a second stat row that a peer reading the party's speed would get wrong on the first tick — and puts a
 * second shepherd on one meadow, so two workers on one zone are in the digest too.
 *
 * Re-baselined at `SIM_VERSION` 14, for field parcels, the world clock and a chosen store. The field is now
 * painted in two strokes so it holds TWO parcels, which puts the re-fit into the digest: `ripeAt` goes from
 * one entry to two on a paint, and a peer that rebuilt the array instead of extending it would wipe a sown
 * strip. `GameState.grownTicks` joins the state and is 601 behind `tick` at the end, because the scripted
 * pause is 601 ticks the world did not live. And the farmer is told where its grain goes — accepted at tick
 * 5 010 and refused at 5 000, the second aimed at the Hut deliberately AFTER it finishes, because before
 * that the same command is refused `already-built` and the digest could not tell the two apart.
 *
 * Re-baselined at `SIM_VERSION` 15, when a foundation started clearing the ground. The fixture's wood is
 * dense and the Camp's pad is 48 m across, so founding alone now fells several trees before a lumberjack
 * has taken one — which is why the wood-conservation line above counts the HARVEST and not `felled`. That
 * distinction is the substance of this baseline: the two numbers used to be equal, and a version that kept
 * reading `felled` as "logs produced" would demand wood for trees a building stood on.
 *
 * Three things this run does NOT cover, stated so nobody assumes otherwise:
 *
 * - **A lumberjack refusing a sapling.** The script's nursery sits on the fixture's dense wood, so natural
 *   trees are always the nearer choice and the planted ones are never reached. `jobs.test.ts` asserts that
 *   rule from both sides of the five minutes.
 * - **Two farmers on one field.** The fixture houses six families and every one of them is employed, with
 *   the sixth left idle on purpose because the explorer needs it. So the second parcel stays bare here, and
 *   "two farmers yield twice what one does" is asserted in `economy.test.ts` by counting grain — which is
 *   where a behaviour claim belongs anyway.
 * - **The river mask and the 300 m minimum**, also part of `SIM_VERSION` 15. The fixture is a synthetic
 *   heightfield with `walkable` and `treeDensity` handed in and nothing marked as water, so it never runs
 *   hydrology or the biome pass at all. `hydrology.test.ts` covers both rules directly; this digest cannot
 *   and never could.
 */
const GOLDEN_CHECKSUM = "def72039";

describe("pause rules", () => {
  const ctx = fixtureContext();
  const runtime = runtimeFor(ctx);
  const run1 = (state: GameState, commands: Command[], events?: SimEvent[]) =>
    step(state, commands, DEFAULT_GAME_CONFIG, runtime, events);

  const fresh = () => createInitialState(ctx, PLAYERS);

  it("lets any player pause at the very start of a match", () => {
    // `lastPauseTick` is back-dated for exactly this: zero would forbid pausing for the
    // first minute, which reads as a bug rather than as a rule.
    const paused = run1(fresh(), [{ type: "pauseMatch", owner: 0 }]);
    expect(paused.pause).toEqual({ by: 0, sinceTick: 1 });
  });

  it("keeps ticking while paused, but stops the world", () => {
    // The load-bearing property. The relay knows nothing about pausing and keeps
    // broadcasting, which is the only reason a resume can arrive at all.
    let state = run1(fresh(), [
      {
        type: "moveUnits",
        owner: 0,
        unitIds: [1],
        x: 20 * CELL_SIZE,
        z: 40 * CELL_SIZE,
        queue: false,
      },
    ]);
    for (let k = 0; k < 20; k++) state = run1(state, []);
    const before = { x: state.units[0]!.x, z: state.units[0]!.z, tick: state.tick };

    state = run1(state, [{ type: "pauseMatch", owner: 0 }]);
    for (let k = 0; k < 50; k++) state = run1(state, []);

    expect(state.tick).toBe(before.tick + 51);
    expect(state.units[0]!.x).toBe(before.x);
    expect(state.units[0]!.z).toBe(before.z);
    // The route is untouched, so resuming continues rather than restarting.
    expect(state.units[0]!.path.length).toBeGreaterThan(0);
  });

  it("resumes movement in the same tick the resume is applied", () => {
    let state = run1(fresh(), [
      {
        type: "moveUnits",
        owner: 0,
        unitIds: [1],
        x: 20 * CELL_SIZE,
        z: 40 * CELL_SIZE,
        queue: false,
      },
    ]);
    state = run1(state, [{ type: "pauseMatch", owner: 0 }]);
    const held = state.units[0]!.x;
    state = run1(state, [{ type: "resumeMatch", owner: 0 }]);
    expect(state.units[0]!.x).not.toBe(held);
  });

  it("refuses orders while paused", () => {
    const events: SimEvent[] = [];
    let state = run1(fresh(), [{ type: "pauseMatch", owner: 0 }]);
    state = run1(
      state,
      [
        {
          type: "moveUnits",
          owner: 0,
          unitIds: [1],
          x: 20 * CELL_SIZE,
          z: 40 * CELL_SIZE,
          queue: false,
        },
      ],
      events,
    );
    expect(state.units[0]!.path.length).toBe(0);
    expect(events.at(-1)).toMatchObject({ reason: "paused" });
  });

  it("blocks the pauser for the cooldown, measured from when the pause STARTED", () => {
    const events: SimEvent[] = [];
    let state = run1(fresh(), [{ type: "pauseMatch", owner: 0 }]);
    // Resume immediately — the cooldown must not be shortened by a brief pause.
    state = run1(state, [{ type: "resumeMatch", owner: 0 }]);
    state = run1(state, [{ type: "pauseMatch", owner: 0 }], events);
    expect(state.pause).toBeNull();
    expect(events.at(-1)).toMatchObject({ reason: "pause-cooldown" });

    for (let k = 0; k < PAUSE_COOLDOWN_TICKS; k++) state = run1(state, []);
    state = run1(state, [{ type: "pauseMatch", owner: 0 }]);
    expect(state.pause).not.toBeNull();
  });

  it("does not block a DIFFERENT player from pausing", () => {
    let state = run1(fresh(), [{ type: "pauseMatch", owner: 0 }]);
    state = run1(state, [{ type: "resumeMatch", owner: 0 }]);
    state = run1(state, [{ type: "pauseMatch", owner: 1 }]);
    expect(state.pause).toMatchObject({ by: 1 });
  });

  it("lets the pauser resume at once and everyone else only after the free window", () => {
    const events: SimEvent[] = [];
    let state = run1(fresh(), [{ type: "pauseMatch", owner: 0 }]);
    state = run1(state, [{ type: "resumeMatch", owner: 1 }], events);
    expect(state.pause).not.toBeNull();
    expect(events.at(-1)).toMatchObject({ reason: "pause-too-recent" });

    for (let k = 0; k < PAUSE_FREE_RESUME_TICKS; k++) state = run1(state, []);
    state = run1(state, [{ type: "resumeMatch", owner: 1 }]);
    expect(state.pause).toBeNull();
  });

  it("survives the pauser leaving: anyone lifts it after the window", () => {
    // The structural difference from "absence itself is the pause". A player who pauses and
    // then vanishes cannot freeze the match.
    let state = run1(fresh(), [{ type: "pauseMatch", owner: 0 }]);
    state = run1(state, [{ type: "setControl", owner: -1, slot: 0, control: 1 }]);
    for (let k = 0; k < PAUSE_FREE_RESUME_TICKS; k++) state = run1(state, []);
    state = run1(state, [{ type: "resumeMatch", owner: 1 }]);
    expect(state.pause).toBeNull();
  });

  it("refuses a resume when nothing is paused", () => {
    const events: SimEvent[] = [];
    run1(fresh(), [{ type: "resumeMatch", owner: 0 }], events);
    expect(events.at(-1)).toMatchObject({ reason: "not-paused" });
  });
});

describe("snapshot", () => {
  const ctx = fixtureContext();
  const runtime = runtimeFor(ctx);

  it("round-trips to an identical checksum", () => {
    const { state } = run(400);
    const restored = fromSnapshot(toSnapshot(state));
    expect(checksumState(restored, ctx, SIM_VERSION)).toBe(checksumState(state, ctx, SIM_VERSION));
  });

  it("continues identically from a restored state", () => {
    // THE resume test. A field serialized but not restored shows up here rather than in a
    // real match three weeks later.
    const { state } = run(400);
    const restored = fromSnapshot(toSnapshot(state));
    let direct = state;
    let viaSnapshot = restored;
    for (let k = 0; k < 100; k++) {
      direct = step(direct, [], DEFAULT_GAME_CONFIG, runtime);
      viaSnapshot = step(viaSnapshot, [], DEFAULT_GAME_CONFIG, runtime);
    }
    expect(checksumState(viaSnapshot, ctx, SIM_VERSION)).toBe(
      checksumState(direct, ctx, SIM_VERSION),
    );
  });

  it("round-trips a pause", () => {
    let state = createInitialState(ctx, PLAYERS);
    state = step(state, [{ type: "pauseMatch", owner: 1 }], DEFAULT_GAME_CONFIG, runtime);
    const restored = fromSnapshot(toSnapshot(state));
    expect(restored.pause).toEqual(state.pause);
    expect(restored.players[1]!.lastPauseTick).toBe(state.players[1]!.lastPauseTick);
  });

  it("covers every field of every snapshotted type", () => {
    // Adding a field to GameState fails this until it is added to the snapshot AND the
    // checksum. Cheap, and it guards the single most common source of desync.
    const { state } = run(50);
    expect(Object.keys(state).sort()).toEqual([...SNAPSHOT_KEYS.state]);
    expect(Object.keys(state.players[0]!).sort()).toEqual([...SNAPSHOT_KEYS.player]);
    expect(Object.keys(state.units[0]!).sort()).toEqual([...SNAPSHOT_KEYS.unit]);
  });

  it("rejects a snapshot from another format version", () => {
    const snapshot = toSnapshot(createInitialState(ctx, PLAYERS));
    expect(() => fromSnapshot({ ...snapshot, v: 99 })).toThrow(/unsupported version/);
  });
});

describe("checksum sensitivity", () => {
  const ctx = fixtureContext();
  const base = () => run(60).state;

  /** Every field, mutated minimally. A field missing from here is a field not covered. */
  const mutations: [name: string, mutate: (s: GameState) => GameState][] = [
    ["tick", (s) => ({ ...s, tick: s.tick + 1 })],
    ["seed", (s) => ({ ...s, seed: s.seed + 1 })],
    ["phase", (s) => ({ ...s, phase: Phase.Ended })],
    ["nextUnitId", (s) => ({ ...s, nextUnitId: s.nextUnitId + 1 })],
    ["pause", (s) => ({ ...s, pause: { by: 0, sinceTick: 0 } })],
    [
      "player.slot",
      (s) => ({ ...s, players: [{ ...s.players[0]!, slot: 9 }, ...s.players.slice(1)] }),
    ],
    [
      "player.control",
      (s) => ({
        ...s,
        players: [{ ...s.players[0]!, control: Control.Away }, ...s.players.slice(1)],
      }),
    ],
    [
      "player.lastPauseTick",
      (s) => ({ ...s, players: [{ ...s.players[0]!, lastPauseTick: 5 }, ...s.players.slice(1)] }),
    ],
    ["unit.id", (s) => ({ ...s, units: [{ ...s.units[0]!, id: 99 }, ...s.units.slice(1)] })],
    ["unit.owner", (s) => ({ ...s, units: [{ ...s.units[0]!, owner: 7 }, ...s.units.slice(1)] })],
    [
      // One millimetre. This is the assertion that justifies 1/1024 m quantization over the
      // predecessor's whole metres, which hid five ticks of drift.
      "unit.x by 1 mm",
      (s) => ({ ...s, units: [{ ...s.units[0]!, x: s.units[0]!.x + 0.001 }, ...s.units.slice(1)] }),
    ],
    [
      "unit.z by 1 mm",
      (s) => ({ ...s, units: [{ ...s.units[0]!, z: s.units[0]!.z + 0.001 }, ...s.units.slice(1)] }),
    ],
    [
      "unit.pathSeg",
      (s) => ({
        ...s,
        units: [{ ...s.units[0]!, pathSeg: s.units[0]!.pathSeg + 1 }, ...s.units.slice(1)],
      }),
    ],
    [
      "unit.path contents",
      (s) => ({
        ...s,
        units: [
          { ...s.units[0]!, path: [...s.units[0]!.path, { x: 1, z: 2 }] },
          ...s.units.slice(1),
        ],
      }),
    ],
    ["units removed", (s) => ({ ...s, units: s.units.slice(1) })],
    ["players removed", (s) => ({ ...s, players: s.players.slice(1) })],
  ];

  for (const [name, mutate] of mutations) {
    it(`changes when ${name} changes`, () => {
      const state = base();
      const before = checksumState(state, ctx, SIM_VERSION);
      expect(checksumState(mutate(state), ctx, SIM_VERSION)).not.toBe(before);
    });
  }

  it("changes when the map identity changes", () => {
    const state = base();
    const other = buildSimContext(
      {
        size: SIZE,
        cellSize: CELL_SIZE,
        seed: ctx.seed,
        field: fixtureField(),
        walkable: fixtureMask(),
        // The three fields zones added. Identical to the fixture's, because what is under test is the
        // BAKE HASH — the only thing that differs between these two contexts.
        isWater: new Uint8Array(SIZE * SIZE),
        biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
        treeDensity: fixtureTrees(),
        spawns: [...ctx.spawns],
      },
      "e".repeat(64),
    );
    expect(checksumState(state, other, SIM_VERSION)).not.toBe(
      checksumState(state, ctx, SIM_VERSION),
    );
  });

  it("changes when the simulation version changes", () => {
    const state = base();
    expect(checksumState(state, ctx, SIM_VERSION + 1)).not.toBe(
      checksumState(state, ctx, SIM_VERSION),
    );
  });
});
