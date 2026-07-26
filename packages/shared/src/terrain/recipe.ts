/**
 * The MapRecipe — the AUTHORING document.
 *
 * A recipe is what the editor saves and loads: a seed, every generator knob, the
 * sparse painted overrides and the author's spawn placements. It is a few
 * kilobytes, diffs readably, and can be rerolled.
 *
 * It is NOT what a match plays on. That is the `MapBake` (see `bake.ts`) — the
 * content-hashed heightfield the recipe produces. Recipe → bake is one-way:
 * determinism comes from the bake's identity, not from the generator being
 * reproducible (ADR 0004).
 */

import { z } from "zod";
import { MAP_SIZE_KEYS } from "./field";
import { defaultGeneratorParams, type GeneratorParams } from "./params";
import {
  BiomeSchema,
  ErosionSchema,
  HydrologySchema,
  SerializedChunkSchema,
  ShapeSchema,
  SpawnParamsSchema,
  SpawnPointSchema,
} from "./paramSchemas";
import { deserializeOverrides, serializeOverrides, type Overrides } from "./overrides";

/** Bumped when the recipe layout changes in a way older files cannot express. */
export const RECIPE_FORMAT_VERSION = 1;

export const GeneratorParamsSchema = z.object({
  seed: z.number().int().min(0).max(0xffffffff),
  sizeKey: z.enum(MAP_SIZE_KEYS as [string, ...string[]]),
  shape: ShapeSchema,
  erosion: ErosionSchema,
  hydrology: HydrologySchema,
  biome: BiomeSchema,
  spawn: SpawnParamsSchema,
});

export const MapRecipeSchema = z.object({
  formatVersion: z.literal(RECIPE_FORMAT_VERSION),
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(64),
  params: GeneratorParamsSchema,
  overrides: z.array(SerializedChunkSchema).max(20000),
  /** Empty means "trust the generator's proposal". */
  spawns: z.array(SpawnPointSchema).max(8),
  /** Epoch millis, stamped by the caller (`shared` never reads the clock). */
  savedAt: z.number().int().nonnegative().optional(),
});

export type SerializedMapRecipe = z.infer<typeof MapRecipeSchema>;

/** In-memory recipe: same data, with overrides as live typed arrays. */
export interface MapRecipe {
  formatVersion: number;
  id: string;
  name: string;
  params: GeneratorParams;
  overrides: Overrides;
  spawns: { x: number; z: number }[];
  savedAt?: number;
}

export function emptyRecipe(id: string, name: string, seed = 1): MapRecipe {
  const params = defaultGeneratorParams(seed);
  return {
    formatVersion: RECIPE_FORMAT_VERSION,
    id,
    name,
    params,
    overrides: { size: 0, chunksPerAxis: 0, chunks: new Map() },
    spawns: [],
  };
}

export function serializeRecipe(r: MapRecipe): SerializedMapRecipe {
  return {
    formatVersion: RECIPE_FORMAT_VERSION,
    id: r.id,
    name: r.name,
    params: r.params as SerializedMapRecipe["params"],
    overrides: serializeOverrides(r.overrides),
    spawns: r.spawns.map((s) => ({ x: s.x, z: s.z })),
    ...(r.savedAt !== undefined ? { savedAt: r.savedAt } : {}),
  };
}

/**
 * Parse and validate an untrusted recipe (a loaded file, a pasted blob). Throws
 * a ZodError with a readable path on invalid input rather than half-loading it.
 * `size` is needed because overrides are indexed against a specific field size.
 */
export function parseRecipe(raw: unknown, size: number): MapRecipe {
  const parsed = MapRecipeSchema.parse(raw);
  return {
    formatVersion: parsed.formatVersion,
    id: parsed.id,
    name: parsed.name,
    params: parsed.params as unknown as GeneratorParams,
    overrides: deserializeOverrides(size, parsed.overrides),
    spawns: parsed.spawns.map((s) => ({ x: s.x, z: s.z })),
    ...(parsed.savedAt !== undefined ? { savedAt: parsed.savedAt } : {}),
  };
}
