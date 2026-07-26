/**
 * Zod schemas for the generator parameter blocks, in ONE place.
 *
 * Two trust boundaries need these: a loaded recipe (`recipe.ts`) and a decoded
 * bake header (`bake.schema.ts`). Those are different documents — a bake is not a
 * recipe and must not import one — but they carry the same parameter blocks, and a
 * parameter list written out twice is a list that will drift. That already
 * happened once in this codebase: the editor kept its own copy of the paintable
 * biomes and adding the desert silently left it out of the palette.
 *
 * Every numeric bound comes from the same `*_RANGES` table the UI sliders read, so
 * a schema cannot disagree with the editor about what a legal value is.
 */

import { z } from "zod";
import { OVERRIDE_CHUNK } from "./overrides";
import {
  BIOME_RANGES,
  EROSION_RANGES,
  HYDROLOGY_RANGES,
  SHAPE_RANGES,
  SPAWN_RANGES,
} from "./params";

/** Build a Zod number schema straight from a UI range, so the two cannot drift. */
export function ranged(r: { min: number; max: number }) {
  return z.number().finite().min(r.min).max(r.max);
}

export const ShapeSchema = z.object({
  waterLine: ranged(SHAPE_RANGES.waterLine),
  continentScale: ranged(SHAPE_RANGES.continentScale),
  mountainous: ranged(SHAPE_RANGES.mountainous),
  reliefHeight: ranged(SHAPE_RANGES.reliefHeight),
  roughness: ranged(SHAPE_RANGES.roughness),
  warp: ranged(SHAPE_RANGES.warp),
  borderFalloff: ranged(SHAPE_RANGES.borderFalloff),
});

export const ErosionSchema = z.object({
  enabled: z.boolean(),
  intensity: ranged(EROSION_RANGES.intensity),
  radius: ranged(EROSION_RANGES.radius),
  inertia: ranged(EROSION_RANGES.inertia),
  capacity: ranged(EROSION_RANGES.capacity),
  erodeSpeed: ranged(EROSION_RANGES.erodeSpeed),
  depositSpeed: ranged(EROSION_RANGES.depositSpeed),
  evaporation: ranged(EROSION_RANGES.evaporation),
  gravity: ranged(EROSION_RANGES.gravity),
  maxLifetime: ranged(EROSION_RANGES.maxLifetime),
});

export const HydrologySchema = z.object({
  riverDensity: ranged(HYDROLOGY_RANGES.riverDensity),
  riverBaseWidth: ranged(HYDROLOGY_RANGES.riverBaseWidth),
  riverWidthGrowth: ranged(HYDROLOGY_RANGES.riverWidthGrowth),
  minLakeDepth: ranged(HYDROLOGY_RANGES.minLakeDepth),
  minLakeCells: ranged(HYDROLOGY_RANGES.minLakeCells),
  marshChance: ranged(HYDROLOGY_RANGES.marshChance),
  marshReach: ranged(HYDROLOGY_RANGES.marshReach),
  marshFloodRise: ranged(HYDROLOGY_RANGES.marshFloodRise),
  marshMaxSlope: ranged(HYDROLOGY_RANGES.marshMaxSlope),
  moistureReach: ranged(HYDROLOGY_RANGES.moistureReach),
  altitudeDrying: ranged(HYDROLOGY_RANGES.altitudeDrying),
});

export const BiomeSchema = z.object({
  beachHeight: ranged(BIOME_RANGES.beachHeight),
  rockSlope: ranged(BIOME_RANGES.rockSlope),
  snowLine: ranged(BIOME_RANGES.snowLine),
  forestMoisture: ranged(BIOME_RANGES.forestMoisture),
  desertMoisture: ranged(BIOME_RANGES.desertMoisture),
  vegetationDensity: ranged(BIOME_RANGES.vegetationDensity),
  rockDensity: ranged(BIOME_RANGES.rockDensity),
});

export const SpawnParamsSchema = z.object({
  playerCount: ranged(SPAWN_RANGES.playerCount).int(),
  evaluationRadius: ranged(SPAWN_RANGES.evaluationRadius),
  minSeparation: ranged(SPAWN_RANGES.minSeparation),
  buildableSlope: ranged(SPAWN_RANGES.buildableSlope),
});

/**
 * Base64 length for `bytes` raw bytes. Every override chunk is allocated at full
 * size regardless of where it sits on the map, so these are exact upper bounds.
 * Derived rather than written out, because `deserializeOverrides` hands the decoded
 * bytes straight to `new Int16Array(...)` — an unbounded string there is an
 * unbounded allocation from an untrusted document.
 */
const b64Len = (bytes: number) => 4 * Math.ceil(bytes / 3);
const CHUNK_CELLS_SQUARED = OVERRIDE_CHUNK * OVERRIDE_CHUNK;
/** int16 payloads: height delta, tree density, rock density. */
const WIDE_B64 = b64Len(CHUNK_CELLS_SQUARED * 2);
/** uint8 payload: biome id. */
const NARROW_B64 = b64Len(CHUNK_CELLS_SQUARED);

/** One sparse override chunk, payloads base64. */
export const SerializedChunkSchema = z.object({
  cx: z.number().int().min(0),
  cy: z.number().int().min(0),
  height: z.string().max(WIDE_B64).optional(),
  biome: z.string().max(NARROW_B64).optional(),
  tree: z.string().max(WIDE_B64).optional(),
  rock: z.string().max(WIDE_B64).optional(),
});

export const SpawnPointSchema = z.object({
  x: z.number().finite(),
  z: z.number().finite(),
});
