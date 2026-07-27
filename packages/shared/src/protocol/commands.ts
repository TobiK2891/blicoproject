/**
 * Zod schemas for the command set — the wire boundary.
 *
 * The TypeScript `Command` union lives in `sim/commands/types.ts`, and deliberately does not import
 * Zod: the simulation's hot path carries no schema code. `commands.test.ts` asserts the two are
 * structurally identical, so they cannot drift apart silently.
 *
 * `setControl` is absent from this union on purpose. It is a SYSTEM command with `owner === -1`, and
 * the relay filters every incoming batch to `owner === slot` with `slot >= 0` — so a client cannot
 * express it, and the schema not admitting it is the second lock on the same door. The predecessor
 * injected system commands onto the lowest connected slot's array, which a client that happened to
 * be slot 0 could forge.
 */

import { z } from "zod";
import { MAX_SELECTION, MAX_ZONE_RECTS_PER_COMMAND, MAX_ZONE_RECT_EDGE } from "./limits";

const UnitIds = z.array(z.number().int().nonnegative()).min(1).max(MAX_SELECTION);

const Coord = z.number().finite();

const Id = z.number().int().nonnegative();

/**
 * Bounds for the building commands.
 *
 * Stated here rather than imported from `sim/`, which imports this package — the dependency runs one
 * way. `protocol.test.ts` asserts both still match the simulation's own tables, so they cannot drift
 * silently.
 */
const BUILDING_KIND_COUNT = 10;
const BUILDING_ROTATIONS = 24;
const ZONE_KIND_COUNT = 6;
const JOB_COUNT = 11;

/**
 * One brushed rectangle.
 *
 * `MAX_ZONE_RECT_EDGE` is enforced here rather than only in the simulation because the edge bounds
 * the WORK of expanding a rect into cells: a rect claiming a 10⁹-cell edge has to be refused before
 * anything iterates it, and the schema is the first place that can.
 */
const ZoneRectSchema = z.object({
  i: Id,
  j: Id,
  w: z.number().int().min(1).max(MAX_ZONE_RECT_EDGE),
  h: z.number().int().min(1).max(MAX_ZONE_RECT_EDGE),
});

const ZoneRects = z.array(ZoneRectSchema).min(1).max(MAX_ZONE_RECTS_PER_COMMAND);

export const CommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("moveUnits"),
    owner: z.number().int().nonnegative(),
    unitIds: UnitIds,
    x: Coord,
    z: Coord,
    queue: z.boolean(),
  }),
  z.object({
    type: z.literal("stopUnits"),
    owner: z.number().int().nonnegative(),
    unitIds: UnitIds,
  }),
  z.object({
    type: z.literal("foundSettlement"),
    owner: z.number().int().nonnegative(),
    unitId: z.number().int().nonnegative(),
  }),
  z.object({
    type: z.literal("placeBuilding"),
    owner: z.number().int().nonnegative(),
    settlementId: Id,
    /**
     * Bounded here as well as in `validate`.
     *
     * The simulation checks the kind against the PLACEABLE list, which is the game rule; this checks
     * it against the enum's range, which is the allocation guard. Both matter: the schema stops a
     * number that would index past a table before any rule runs.
     */
    kind: z
      .number()
      .int()
      .nonnegative()
      .max(BUILDING_KIND_COUNT - 1),
    x: Coord,
    z: Coord,
    rot: z
      .number()
      .int()
      .nonnegative()
      .max(BUILDING_ROTATIONS - 1),
  }),
  z.object({
    type: z.literal("cancelBuilding"),
    owner: z.number().int().nonnegative(),
    buildingId: Id,
  }),
  z.object({
    type: z.literal("demolishBuilding"),
    owner: z.number().int().nonnegative(),
    buildingId: Id,
  }),
  z.object({
    type: z.literal("upgradeCentre"),
    owner: z.number().int().nonnegative(),
    settlementId: Id,
  }),
  z.object({
    type: z.literal("paintZone"),
    owner: z.number().int().nonnegative(),
    settlementId: Id,
    kind: z
      .number()
      .int()
      .min(0)
      .max(ZONE_KIND_COUNT - 1),
    rects: ZoneRects,
  }),
  z.object({
    type: z.literal("eraseZone"),
    owner: z.number().int().nonnegative(),
    settlementId: Id,
    rects: ZoneRects,
  }),
  z.object({
    type: z.literal("setJob"),
    owner: z.number().int().nonnegative(),
    familyId: Id,
    /**
     * Range-checked here, meaning-checked in the simulation.
     *
     * The schema stops a number that would index past `JOB_ZONE` before any rule runs; the validator
     * refuses the jobs that exist but cannot be ASSIGNED — `Carried` and `Builder` are origins rather
     * than choices. Both checks are needed and neither substitutes for the other.
     */
    job: z
      .number()
      .int()
      .nonnegative()
      .max(JOB_COUNT - 1),
    zoneId: Id,
    targetId: Id,
  }),
  z.object({
    type: z.literal("relocateFamily"),
    owner: z.number().int().nonnegative(),
    familyId: Id,
    homeId: Id,
  }),
  z.object({
    type: z.literal("buyFamily"),
    owner: z.number().int().nonnegative(),
    settlementId: Id,
  }),
  z.object({
    type: z.literal("buySettlers"),
    owner: z.number().int().nonnegative(),
    settlementId: Id,
  }),
  z.object({
    type: z.literal("buyExplorer"),
    owner: z.number().int().nonnegative(),
    settlementId: Id,
  }),
  z.object({ type: z.literal("pauseMatch"), owner: z.number().int().nonnegative() }),
  z.object({ type: z.literal("resumeMatch"), owner: z.number().int().nonnegative() }),
]);

/** A command as it may arrive from a client. */
export type WireCommand = z.infer<typeof CommandSchema>;
