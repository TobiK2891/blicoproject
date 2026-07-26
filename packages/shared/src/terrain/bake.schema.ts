/**
 * Zod schema for the bake header — the trust boundary `decodeBake` crosses.
 *
 * This file exists because of a real defect. `decodeBake` used to do
 * `JSON.parse(json) as BakeHeader` and then size an allocation from the result:
 *
 *     const count = header.size * header.size;
 *     const heights = new Int16Array(count);
 *
 * A hostile or merely corrupt bake claiming `size: 100000` asks for 20 GB, and the
 * `as` hid it from the type system — the exact pattern CLAUDE.md convention 6
 * forbids ("Zod at every trust boundary; never `as` across one"). It never fired
 * because nothing called the decode path; the match layer is its first caller, and
 * it is fed by an HTTP upload from an arbitrary client.
 *
 * The rule this encodes: **every field that drives an allocation is bounded, and
 * the bounds come from the shapes the generator can actually produce** — not from
 * a generous guess. `size` is one of three literals rather than a range, because
 * the heightfield is a 2ⁿ+1 raster and no other value is meaningful.
 *
 * The hash is the other half of this boundary and the stronger one: for binary
 * bytes, `hashBakeBuffer(body) === expectedHash` IS the schema. This schema guards
 * the case where the hash is not yet known — a fresh upload, a file from disk.
 */

import { z } from "zod";
import { CELL_SIZE, MAP_SIZES } from "./field";
import { overrideChunksPerAxis } from "./overrides";
import { SPAWN_RANGES } from "./params";
import {
  BiomeSchema,
  HydrologySchema,
  SerializedChunkSchema,
  SpawnPointSchema,
} from "./paramSchemas";

/** The three legal raster sizes, as literals. Anything else is not a Blico map. */
const SIZE_VALUES = Object.values(MAP_SIZES).map((d) => d.size);

/**
 * Largest override-chunk count any legal map can have. Taken from the biggest
 * raster so the bound scales with `MAP_SIZES` instead of being a magic number.
 */
const MAX_OVERRIDE_CHUNKS = Math.max(
  ...SIZE_VALUES.map((s) => overrideChunksPerAxis(s) ** 2),
);

export const BakeHeaderSchema = z.object({
  size: z.number().refine((v) => SIZE_VALUES.includes(v), {
    message: `size must be one of ${SIZE_VALUES.join(", ")}`,
  }),
  cellSize: z.literal(CELL_SIZE),
  seed: z.number().int().min(0).max(0xffffffff),
  hydrology: HydrologySchema,
  biome: BiomeSchema,
  // Bounded by the generator's own player-count ceiling rather than the lobby's,
  // so `terrain/` stays independent of the protocol layer.
  spawns: z.array(SpawnPointSchema).max(SPAWN_RANGES.playerCount.max),
  overrides: z.array(SerializedChunkSchema).max(MAX_OVERRIDE_CHUNKS),
});

export type ParsedBakeHeader = z.infer<typeof BakeHeaderSchema>;

/**
 * Parse an untrusted header. Throws a ZodError with a readable path.
 *
 * Deliberately NOT `safeParse`: a bake that fails here is unusable, and the two
 * callers (`decodeBake` and the server's `PUT /bake`) both want to abort. Letting
 * the ZodError out means the failure names the offending field.
 */
export function parseBakeHeader(raw: unknown): ParsedBakeHeader {
  return BakeHeaderSchema.parse(raw);
}
