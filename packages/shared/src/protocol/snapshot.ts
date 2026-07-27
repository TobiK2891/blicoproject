/**
 * Zod for the simulation snapshot — the trust boundary a rejoining peer's state crosses.
 *
 * Mirrors `sim/snapshot.ts`'s wire shape. Written out here rather than derived from it, because the
 * simulation must not import Zod; and kept honest by `protocol.test.ts`, which round-trips a real
 * snapshot through this schema. A structural type assertion would not catch the case that matters —
 * a field the simulation writes and the schema silently strips.
 *
 * Every array is bounded. A snapshot arrives from the server, but "from the server" is not a
 * guarantee about the bytes: the whole point of validating here is that a corrupt or hostile payload
 * cannot make the client allocate without limit before the simulation ever sees it.
 */

import { z } from "zod";
import { LOBBY_LIMITS } from "./ids";
import { MAX_SELECTION } from "./limits";

/** Largest raster the bake format allows, so run indices are bounded by the map. */
const MAX_SIZE = 1025;
const MAX_CELLS = MAX_SIZE * MAX_SIZE;

const Quantized = z.number().int();

const SnapshotUnitSchema = z.object({
  i: z.number().int().nonnegative(),
  o: z.number().int().nonnegative(),
  k: z.number().int().nonnegative(),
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
  seed: z.number().int().nonnegative(),
  phase: z.union([z.literal(0), z.literal(1)]),
  pause: z.tuple([z.number().int(), z.number().int().nonnegative()]).nullable(),
  nextUnitId: z.number().int().nonnegative(),
  nextSettlementId: z.number().int().nonnegative(),
  players: z.array(SnapshotPlayerSchema).max(LOBBY_LIMITS.maxPlayers),
  units: z.array(SnapshotUnitSchema).max(4096),
  settlements: z.array(SnapshotSettlementSchema).max(LOBBY_LIMITS.maxPlayers * 16),
});

export type WireSnapshot = z.infer<typeof SnapshotSchema>;
