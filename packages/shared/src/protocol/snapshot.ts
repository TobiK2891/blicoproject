/**
 * Zod for the simulation snapshot — the trust boundary a rejoining peer's state crosses.
 *
 * Mirrors `sim/snapshot.ts`'s wire shape. Written out here rather than derived from it, because the
 * simulation must not import Zod; and kept honest by `snapshot.test.ts`, which encodes a real founded
 * settlement and puts it through this schema. A structural type assertion would not catch the case that
 * matters — a field the simulation writes and the schema silently strips.
 *
 * Every array is bounded. A snapshot arrives from the server, but "from the server" is not a
 * guarantee about the bytes: the whole point of validating here is that a corrupt or hostile payload
 * cannot make the client allocate without limit before the simulation ever sees it.
 */

import { z } from "zod";
import { LOBBY_LIMITS } from "./ids";
import {
  GOOD_SLOTS,
  MAX_BUILDINGS_PER_SETTLEMENT,
  MAX_FAMILIES_PER_MATCH,
  MAX_SELECTION,
  MAX_SETTLEMENTS_PER_MATCH,
  MAX_STOCK_PER_BUILDING,
  MAX_TIMER_TICKS,
  MAX_PARCELS_PER_ZONE,
  MAX_PLANTED_CELLS,
  MAX_ZONE_CELLS,
  MAX_FELLED_TREES,
  MAX_TREE_KEY,
  MAX_ZONES_PER_MATCH,
} from "./limits";

/**
 * Building kinds the wire admits.
 *
 * A count rather than the enum, so this file stays free of simulation imports — `sim` imports
 * `protocol`, and reaching back the other way would tangle the two. What matters is that the number
 * cannot index past a table, and `snapshot.test.ts` asserts it still matches the kinds that exist.
 */
const BUILDING_KIND_COUNT = 10;

/** Highest zone kind the wire admits, for the same reason and checked by the same test. */
const ZONE_KIND_MAX = 5;

/** Highest job, work phase and stall reason the wire admits. Same rule, same test. */
const JOB_MAX = 10;
const WORK_PHASE_MAX = 4;
/**
 * Highest `UnitKind`. Moves when a kind is added — `snapshot.test.ts` asserts it against
 * `UNIT_KIND_COUNT`, which is what caught `STALL_MAX` standing still while three stall reasons
 * arrived.
 */
const UNIT_KIND_MAX = 1;

const STALL_MAX = 10;

/** Largest raster the bake format allows, so run indices are bounded by the map. */
const MAX_SIZE = 1025;
const MAX_CELLS = MAX_SIZE * MAX_SIZE;

/**
 * Largest ZONE cell index, which is a finer grid than the nav raster.
 *
 * Zone cells are 8 m — half a nav cell — so the zone raster is `(size - 1) * 2 + 1` per axis and its
 * indices go four times as high. Bounding zone runs and `workCell` by `MAX_CELLS` would refuse a
 * perfectly legal zone on the far half of any map. See `sim/zones/grid.ts`.
 */
const MAX_ZONE_SPAN = (MAX_SIZE - 1) * 2 + 1;
const MAX_ZONE_INDEX = MAX_ZONE_SPAN * MAX_ZONE_SPAN;

const Quantized = z.number().int();

const SnapshotUnitSchema = z.object({
  i: z.number().int().nonnegative(),
  o: z.number().int().nonnegative(),
  /** Bounded, so a kind the simulation has no stats for cannot be restored into a match. */
  k: z.number().int().min(0).max(UNIT_KIND_MAX),
  x: Quantized,
  z: Quantized,
  s: z.number().int().nonnegative(),
  /** Flat quantized waypoint pairs. Two numbers per waypoint, hence the doubled bound. */
  p: z.array(Quantized).max(MAX_SELECTION * 2 * 64),
});

const SnapshotPlayerSchema = z.object({
  s: z.number().int().nonnegative(),
  c: z.union([z.literal(0), z.literal(1)]),
  lp: z.number().int(),
  pc: z.number().int().nonnegative(),
  /**
   * Explored set as run-length pairs.
   *
   * Bounded by the cell count: in the worst case every other cell is set, which is half the cells in
   * runs of one — a shape vision cannot actually produce, but the bound has to hold anyway.
   */
  ex: z.array(z.number().int().nonnegative().max(MAX_CELLS)).max(MAX_CELLS),
});

const SnapshotSettlementSchema = z.tuple([
  z.number().int().nonnegative(),
  z.number().int().nonnegative(),
  Quantized,
  Quantized,
  Quantized,
  Quantized,
  Quantized,
  Quantized,
  /** coreId */
  z.number().int().nonnegative(),
]);

const Id = z.number().int().nonnegative();

const SnapshotBuildingSchema = z.tuple([
  Id,
  Id,
  Id,
  /** kind — bounded to the enum's range so an unknown kind cannot index a table. */
  z
    .number()
    .int()
    .nonnegative()
    .max(BUILDING_KIND_COUNT - 1),
  Quantized,
  Quantized,
  /** rot, one of 24 steps. */
  z.number().int().nonnegative().max(23),
  z.union([z.literal(0), z.literal(1)]),
  /** owed — trips left, bounded by the priciest building. */
  z.number().int().nonnegative().max(64),
  Id,
  /** progress, in ticks. */
  z.number().int().nonnegative().max(MAX_TIMER_TICKS),
  /**
   * Stock, one count per good.
   *
   * Bounded in BOTH directions, and the length bound is the one that matters: `fromSnapshot` copies
   * this into a fixed-size array, and every stock read afterwards indexes it by good id. Per-entry
   * bounds keep a hostile payload from claiming a Warehouse holds two billion logs.
   */
  z.array(z.number().int().nonnegative().max(MAX_STOCK_PER_BUILDING)).max(GOOD_SLOTS),
]);

const SnapshotFamilySchema = z.tuple([
  Id,
  Id,
  Id,
  /** homeId */
  Id,
  /** siteId */
  Id,
  /** phase */
  z.number().int().nonnegative().max(8),
  /** phaseTicks */
  z.number().int().nonnegative().max(MAX_TIMER_TICKS),
  /** job */
  z.number().int().nonnegative().max(JOB_MAX),
  /** zoneId */
  Id,
  /** targetId */
  Id,
  /** carrying — a good id, or -1 for empty-handed. NOT nonnegative: `Good.Wood` is 0. */
  z.number().int().min(-1).max(GOOD_SLOTS),
  /** workCell — a ZONE cell, so bounded by the finer raster. */
  z.number().int().nonnegative().max(MAX_ZONE_INDEX),
  /** travelTicks */
  z.number().int().nonnegative().max(MAX_TIMER_TICKS),
  /** workPhase */
  z.number().int().nonnegative().max(WORK_PHASE_MAX),
  /** workTicks */
  z.number().int().nonnegative().max(MAX_TIMER_TICKS),
  /** stall */
  z.number().int().nonnegative().max(STALL_MAX),
  /** sourceId — the shed a transporter empties. Appended, because the tuple order is the wire format. */
  Id,
  /** fedTick — when this family last ate. Bounded by the tick counter, not by a timer. */
  z.number().int().nonnegative(),
]);

/**
 * A zone, with its cells run-length encoded.
 *
 * The run array is bounded at twice the cell cap, because the pathological case — every cell isolated
 * — is one two-number run per cell. That is the honest worst case rather than the expected one: a
 * brushed disc encodes to about one run per raster row.
 *
 * `decodeCells` clamps every run to the raster and deduplicates, so this bound is about allocation
 * and the decoder is about meaning. Both are needed: the bound alone would still admit a run claiming
 * to start beyond the end of the map.
 */
const SnapshotZoneSchema = z.tuple([
  Id,
  Id,
  Id,
  /** kind */
  z.number().int().nonnegative().max(ZONE_KIND_MAX),
  /** cells as `[start, length, …]`, over ZONE cell indices. */
  z.array(z.number().int().nonnegative().max(MAX_ZONE_INDEX)).max(MAX_ZONE_CELLS * 2),
  /**
   * `ripeAt` — one world tick per parcel, or 0 for bare earth.
   *
   * Non-negative and unbounded above because it is a tick, exactly as `fedTick` and `plantedTick` are: the
   * match clock has no ceiling and a timer bound would silently cap a long game. What IS bounded is the
   * array's length, which is what drives an allocation — and `fromSnapshot` then runs it through
   * `fitParcels`, so the length is data to reconcile against the cell count rather than a length to trust.
   */
  z.array(z.number().int().nonnegative()).max(MAX_PARCELS_PER_ZONE),
]);

export const SnapshotSchema = z.object({
  v: z.number().int().positive(),
  /**
   * Raster size the explored masks were built for.
   *
   * Bounded, and for the same reason `bake.schema.ts` bounds its own: this number drives an
   * allocation. `fromSnapshot` builds one explored bitset per player from it, so `size: 100000` asks
   * for 1.25 GB per player before anything has been checked. The identity gate is separate and
   * stronger — `fromSnapshot` compares this against the map's actual raster — but that check runs
   * after the allocation, which is precisely why the bound has to live here.
   */
  size: z.number().int().nonnegative().max(MAX_SIZE),
  tick: z.number().int().nonnegative(),
  /** The world clock. A tick, so unbounded above for the reason every other tick field is. */
  grownTicks: z.number().int().nonnegative(),
  seed: z.number().int().nonnegative(),
  phase: z.union([z.literal(0), z.literal(1)]),
  pause: z.tuple([z.number().int(), z.number().int().nonnegative()]).nullable(),
  nextUnitId: z.number().int().nonnegative(),
  nextSettlementId: z.number().int().nonnegative(),
  nextBuildingId: z.number().int().nonnegative(),
  nextFamilyId: z.number().int().nonnegative(),
  nextZoneId: z.number().int().nonnegative(),
  players: z.array(SnapshotPlayerSchema).max(LOBBY_LIMITS.maxPlayers),
  units: z.array(SnapshotUnitSchema).max(4096),
  settlements: z.array(SnapshotSettlementSchema).max(MAX_SETTLEMENTS_PER_MATCH),
  buildings: z
    .array(SnapshotBuildingSchema)
    .max(MAX_SETTLEMENTS_PER_MATCH * MAX_BUILDINGS_PER_SETTLEMENT),
  /** Eight players × sixteen settlements × forty huts is the ceiling the rules themselves impose. */
  families: z.array(SnapshotFamilySchema).max(MAX_FAMILIES_PER_MATCH),
  zones: z.array(SnapshotZoneSchema).max(MAX_ZONES_PER_MATCH),
  /**
   * Planted cells as `[start, length, …]`.
   *
   * Bounded at twice `MAX_PLANTED_CELLS`, because the pathological case — every planted cell isolated — is
   * one two-number run each. `decodeCells` clamps every run to the raster and deduplicates, so this bound
   * is about allocation and the decoder is about meaning; both are needed.
   */
  planted: z.array(z.number().int().nonnegative().max(MAX_ZONE_INDEX)).max(MAX_PLANTED_CELLS * 2),
  /**
   * The tick each planted tree went in, index-aligned with the DECODED planted cells.
   *
   * Bounded by `MAX_PLANTED_CELLS` rather than by twice it: this one is a value per tree, not a run pair.
   * Non-negative because it is a tick, and `fromSnapshot` pads or trims it to the cells that survived
   * decoding — a length mismatch here is data to reconcile, not a reason to refuse a rejoin.
   */
  plantedTick: z.array(z.number().int().nonnegative()).max(MAX_PLANTED_CELLS),
  /**
   * Felled natural trees, as packed `(chunkKey, index)` keys.
   *
   * Plain integers, not run-length pairs: the generator's indices within a chunk do not follow the ground,
   * so felling a compact patch of wood produces scattered keys and runs would rarely form.
   */
  felled: z.array(z.number().int().nonnegative().max(MAX_TREE_KEY)).max(MAX_FELLED_TREES),
});

export type WireSnapshot = z.infer<typeof SnapshotSchema>;
