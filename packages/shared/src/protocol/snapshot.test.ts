/**
 * The wire's enum bounds, against the enums they stand for.
 *
 * ## Why this file has to exist
 *
 * `protocol/snapshot.ts` duplicates six counts — building kinds, zone kinds, unit kinds, jobs, work phases,
 * stall reasons — and says why: it must stay free of simulation imports, because `sim` imports `protocol` and
 * reaching back the other way would tangle the two. That reasoning is right, and it leaves the copies with
 * nothing keeping them honest. The file cited a `protocol.test.ts` that was never written, so for three
 * milestones the guarantee was a comment. Three stall reasons were then added for the farmer and the
 * baker, and the bound did not move.
 *
 * A test is the correct home for the cross-check: it may import both sides freely, and it fails the moment
 * an enum grows without its bound. The failure it prevents is quiet — a snapshot carrying the new value is
 * refused at the socket, so a rejoining client silently loses the reason a family is stuck.
 *
 * ## The fixture is a REAL snapshot
 *
 * Built by `toSnapshot` from a founded settlement rather than written out by hand, which buys a second
 * assertion for nothing: what the encoder produces is what the schema accepts. A hand-built tuple would
 * only ever test the schema against my reading of it — and the first draft of this file proved the point by
 * failing its own vacuity check.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield } from "../terrain/field";
import { buildSimContext } from "../sim/context";
import { DEFAULT_GAME_CONFIG } from "../sim/config";
import { runtimeFor } from "../sim/runtime";
import { createInitialState } from "../sim/step/init";
import { step } from "../sim/step/step";
import { toSnapshot } from "../sim/snapshot";
import { BuildingKind } from "../sim/econ/buildings";
import { JOB_KEYS } from "../sim/econ/goods";
import { STALL_KEYS, WorkPhase } from "../sim/jobs/types";
import { ZONE_COUNT, ZoneKind } from "../sim/zones/types";
import { UNIT_KIND_COUNT } from "../sim/types";
import { ZONE_SUBDIV } from "../sim/zones/grid";
import { MAX_PARCELS_PER_ZONE } from "./limits";
import { SnapshotSchema } from "./snapshot";

const SIZE = 129;

/** The highest value an enum object takes. */
function highest(values: Record<string, number>): number {
  let max = 0;
  for (const value of Object.values(values)) if (value > max) max = value;
  return max;
}

/**
 * A real snapshot with a building, five families and a zone in it.
 *
 * Grass with no trees, so the one zone painted below is legal — the ground rules are not what is under
 * test here, they just have to not get in the way.
 */
function realSnapshot(): ReturnType<typeof toSnapshot> {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(60);
  const ctx = buildSimContext(
    {
      size: SIZE,
      cellSize: CELL_SIZE,
      seed: 77,
      field,
      walkable: new Uint8Array(SIZE * SIZE).fill(1),
      isWater: new Uint8Array(SIZE * SIZE),
      biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
      treeDensity: new Uint8Array(SIZE * SIZE),
      spawns: [
        { x: 64 * CELL_SIZE, z: 64 * CELL_SIZE },
        // A second spawn so a UNIT survives into the snapshot: slot 0's party is consumed by the founding
        // below, and a fixture with no units could not test the unit kind's bound at all.
        { x: 20 * CELL_SIZE, z: 20 * CELL_SIZE },
      ],
    },
    "w".repeat(64),
  );
  const runtime = runtimeFor(ctx);
  let state = createInitialState(ctx, [
    { slot: 0, spawnIndex: 0 },
    { slot: 1, spawnIndex: 1 },
  ]);
  state = step(
    state,
    [{ type: "foundSettlement", owner: 0, unitId: 1 }],
    DEFAULT_GAME_CONFIG,
    runtime,
  );
  const core = state.buildings[0]!;
  const cell = CELL_SIZE / ZONE_SUBDIV;
  state = step(
    state,
    [
      {
        type: "paintZone",
        owner: 0,
        settlementId: 1,
        kind: ZoneKind.Meadow,
        rects: [
          {
            i: Math.round(core.x / cell) + 8,
            j: Math.round(core.z / cell) - 2,
            w: 4,
            h: 4,
          },
        ],
      },
    ],
    DEFAULT_GAME_CONFIG,
    runtime,
  );
  expect(state.units.length).toBeGreaterThan(0);
  expect(state.buildings.length).toBeGreaterThan(0);
  expect(state.families.length).toBeGreaterThan(0);
  expect(state.zones.length).toBeGreaterThan(0);
  return toSnapshot(state);
}

const base = realSnapshot();

/** Parse a copy of the snapshot with one numeric tuple slot overwritten. */
function accepts(record: "buildings" | "families" | "zones", slot: number, value: number): boolean {
  const copy = structuredClone(base);
  // Through `unknown`, because a `Snapshot` has no index signature — the point of reaching in by name is
  // to poke one tuple slot without restating the whole shape.
  const rows = (copy as unknown as Record<string, number[][]>)[record]!;
  rows[0]![slot] = value;
  return SnapshotSchema.safeParse(copy).success;
}

/** Poke a whole array into the zone tuple's `ripeAt` slot, which `accepts` cannot do with a number. */
function acceptsRipeAt(value: number[]): boolean {
  const copy = structuredClone(base);
  (copy as unknown as { zones: unknown[][] }).zones[0]![ZONE_RIPE_AT] = value;
  return SnapshotSchema.safeParse(copy).success;
}

/** Parse a copy with one unit's kind overwritten. Units encode as OBJECTS, not tuples. */
function acceptsUnitKind(value: number): boolean {
  const copy = structuredClone(base);
  (copy as unknown as { units: { k: number }[] }).units[0]!.k = value;
  return SnapshotSchema.safeParse(copy).success;
}

/** Tuple positions, from the `Snapshot*` types in `sim/snapshot.ts`. */
const BUILDING_KIND = 3;
const FAMILY_JOB = 7;
const FAMILY_WORK_PHASE = 13;
const FAMILY_STALL = 15;
const ZONE_KIND_SLOT = 3;
/**
 * Slot 5 used to be `stage` and now holds the whole `ripeAt` array.
 *
 * `FieldStage` left the wire with it: what crosses now is one world tick per parcel, and a tick has no
 * ceiling to test. What replaced the enum bound is the pair below — a LENGTH bound in the schema, and a
 * reconciliation in the decoder — because the length is what drives an allocation.
 */
const ZONE_RIPE_AT = 5;

describe("the wire's enum bounds", () => {
  it("accepts what the encoder produces, so the assertions below are not vacuous", () => {
    // The first draft of this file failed exactly here, with a hand-built tuple that did not match the
    // schema — which is the argument for encoding a real state instead of describing one.
    expect(SnapshotSchema.safeParse(base).success).toBe(true);
  });

  it("admits the highest building kind and refuses one past it", () => {
    const last = highest(BuildingKind);
    expect(accepts("buildings", BUILDING_KIND, last)).toBe(true);
    expect(accepts("buildings", BUILDING_KIND, last + 1)).toBe(false);
  });

  it("admits the highest job and refuses one past it", () => {
    const last = JOB_KEYS.length - 1;
    expect(accepts("families", FAMILY_JOB, last)).toBe(true);
    expect(accepts("families", FAMILY_JOB, last + 1)).toBe(false);
  });

  it("admits the highest work phase and refuses one past it", () => {
    const last = highest(WorkPhase);
    expect(accepts("families", FAMILY_WORK_PHASE, last)).toBe(true);
    expect(accepts("families", FAMILY_WORK_PHASE, last + 1)).toBe(false);
  });

  it("admits the highest stall reason and refuses one past it", () => {
    // The one that actually drifted. Without this the wire would have refused every snapshot carrying
    // `Ripening`, `NoGrain` or `NoWorkplace`, and the symptom would have been a rejoining client losing
    // the reason a family was stuck — with nothing logged anywhere.
    const last = STALL_KEYS.length - 1;
    expect(accepts("families", FAMILY_STALL, last)).toBe(true);
    expect(accepts("families", FAMILY_STALL, last + 1)).toBe(false);
  });

  it("admits the highest zone kind and refuses one past it", () => {
    expect(accepts("zones", ZONE_KIND_SLOT, ZONE_COUNT - 1)).toBe(true);
    expect(accepts("zones", ZONE_KIND_SLOT, ZONE_COUNT)).toBe(false);
  });

  it("admits the highest unit kind and refuses one past it", () => {
    // The bound that had never been tested because there was only one kind, so `nonnegative()` alone was
    // indistinguishable from a real bound. A snapshot carrying an unknown kind would restore into a unit
    // the stat table has no row for — a crash on the first tick it moved, or worse, silently the wrong speed.
    expect(acceptsUnitKind(UNIT_KIND_COUNT - 1)).toBe(true);
    expect(acceptsUnitKind(UNIT_KIND_COUNT)).toBe(false);
  });

  it("admits a full field's parcels and refuses one more", () => {
    // The bound on the array that a hostile payload would use to ask for an allocation, and the reason it is
    // generous rather than exact: the decoder reconciles the length against the cell count afterwards, so
    // this only has to stop the array being enormous. `MAX_PARCELS_PER_ZONE` is above the largest legal
    // count on purpose.
    expect(acceptsRipeAt(Array.from({ length: MAX_PARCELS_PER_ZONE }, () => 0))).toBe(true);
    expect(acceptsRipeAt(Array.from({ length: MAX_PARCELS_PER_ZONE + 1 }, () => 0))).toBe(false);
  });

  it("admits a ripening tick with no ceiling, because a match clock has none", () => {
    // Deliberately NOT bounded by `MAX_TIMER_TICKS`, unlike every countdown on the wire. This is an absolute
    // tick rather than a duration, so a timer bound would refuse a long match's snapshot — the same argument
    // `fedTick` and `plantedTick` already carry.
    expect(acceptsRipeAt([10_000_000])).toBe(true);
    expect(acceptsRipeAt([-1])).toBe(false);
  });
});
