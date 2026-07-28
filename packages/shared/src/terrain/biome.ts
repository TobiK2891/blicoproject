/**
 * Biome classification and vegetation density, both DERIVED from the
 * heightfield plus the hydrology's moisture map.
 *
 * Nothing here is stored in the map: a biome is `f(elevation, moisture, slope)`
 * and a tree is a seeded scatter sample off the density field (see `scatter.ts`).
 * The predecessor project stored every single tree as an object with position,
 * variant, rotation and scale — 5.44 MB per map, rewritten to disk every 10
 * seconds of play. This module is the reason that cost is now zero.
 *
 * Hand-painted exceptions live in the sparse override layer (`overrides.ts`), so
 * "derived by default, delta where painted" holds for biomes exactly as it does
 * for elevation.
 */

import type { Heightfield } from "./field";
import { smoothRamp } from "./noise";
import type { BiomeParams } from "./params";

export const Biome = {
  Water: 0,
  Beach: 1,
  Grass: 2,
  Forest: 3,
  Rock: 4,
  Snow: 5,
  Marsh: 6,
  Desert: 7,
} as const;

export type BiomeId = (typeof Biome)[keyof typeof Biome];

export const BIOME_COUNT = 8;

/** Stable order for UI lists and i18n keys (`editor.biome.<key>`). */
export const BIOME_KEYS = [
  "water",
  "beach",
  "grass",
  "forest",
  "rock",
  "snow",
  "marsh",
  "desert",
] as const;

/** Biomes a brush may paint. Water is excluded — that is the sea level's job. */
export const PAINTABLE_BIOMES: BiomeId[] = [
  Biome.Beach,
  Biome.Grass,
  Biome.Forest,
  Biome.Rock,
  Biome.Snow,
  Biome.Marsh,
  Biome.Desert,
];

/**
 * Classify one cell.
 *
 * Rule order matters and encodes real behaviour: snow only settles where the ground
 * is not too steep to hold it, and anything steeper than `rockSlope` is bare rock at
 * any altitude — that is what keeps cliff faces from sprouting forest.
 *
 * Marsh arrives as a MASK rather than a threshold. A wetland is defined by poor
 * drainage — a floodplain or a filled basin — which no combination of local
 * moisture, height and slope can express; `buildMarshMask` works it out from the
 * hydrology. It is tested before beach so a river delta reads as wetland rather
 * than sand, which is what a delta is.
 *
 * The three open-ground classes are one moisture gradient: forest where it is wet,
 * steppe in the middle, desert where it is dry. Since proximity to water alone
 * contributes 0.45 of the moisture value, nothing within reach of water can fall
 * below `desertMoisture` — so a desert is by construction ground with no water near
 * it.
 */
export function classifyCell(
  height: number,
  moisture: number,
  slope: number,
  isWater: boolean,
  isMarsh: boolean,
  p: BiomeParams,
): BiomeId {
  if (isWater || height <= 0) return Biome.Water;
  if (height > p.snowLine && slope < p.rockSlope * 1.5) return Biome.Snow;
  if (slope > p.rockSlope) return Biome.Rock;
  if (isMarsh) return Biome.Marsh;
  if (height <= p.beachHeight) return Biome.Beach;
  if (moisture > p.forestMoisture) return Biome.Forest;
  if (moisture > p.desertMoisture) return Biome.Grass;
  return Biome.Desert;
}

export interface BiomeField {
  biome: Uint8Array;
  /** Tree density, 0..255 mapping to 0..1. */
  treeDensity: Uint8Array;
  /** Loose-rock / boulder density, 0..255. */
  rockDensity: Uint8Array;
  /** Precomputed slope field — the caller usually wants it too (overlays, spawns). */
  slope: Float32Array;
}

/** 0..1 → 0..255, clamped. */
function toByte(v: number): number {
  const b = Math.round(v * 255);
  return b < 0 ? 0 : b > 255 ? 255 : b;
}

/**
 * Classify the whole field and derive the three scatter density maps.
 *
 * The tree line sits below the snow line (0.85×): trees thin out before snow
 * appears, which is what makes a mountain read as a mountain rather than as a
 * forest with a white hat.
 */
export function buildBiomeField(
  field: Heightfield,
  moisture: Float32Array,
  isWater: Uint8Array,
  isMarsh: Uint8Array,
  slope: Float32Array,
  p: BiomeParams,
  /**
   * Where nothing may grow — the river channel plus a cell of bank (`HydrologyResult.noVegetation`).
   *
   * Optional so the biome pass stays usable with a bare heightfield, which is what its own tests do.
   * Omitting it puts trees back in the water, so the two real callers both pass it.
   */
  noVegetation?: Uint8Array,
): BiomeField {
  const { size, data } = field;
  const n = size * size;
  const biome = new Uint8Array(n);
  const treeDensity = new Uint8Array(n);
  const rockDensity = new Uint8Array(n);

  const treeLine = p.snowLine * 0.85;
  const forestSpan = 1 - p.forestMoisture;

  for (let k = 0; k < n; k++) {
    const h = data[k]!;
    const m = moisture[k]!;
    const s = slope[k]!;
    const b = classifyCell(h, m, s, isWater[k] === 1, isMarsh[k] === 1, p);
    biome[k] = b;

    if (b === Biome.Water) continue;

    // Steep ground and high altitude both suppress growth.
    const slopeFade = 1 - smoothRamp(p.rockSlope * 0.55, p.rockSlope, s);
    const altFade = 1 - smoothRamp(treeLine * 0.8, treeLine, h);

    let tree = 0;
    let rock = 0;
    switch (b) {
      case Biome.Forest: {
        // Denser the wetter it is, from half density at the threshold to full.
        const wet = forestSpan > 0 ? (m - p.forestMoisture) / forestSpan : 1;
        tree = 0.5 + 0.5 * (wet < 0 ? 0 : wet > 1 ? 1 : wet);
        rock = 0.04;
        break;
      }
      case Biome.Grass:
        tree = 0.08 * m; // scattered solitary trees, thicker where it is wetter
        rock = 0.06;
        break;
      case Biome.Marsh:
        // Scattered alder and willow, never closed canopy.
        tree = 0.14;
        break;
      case Biome.Beach:
        rock = 0.05;
        break;
      case Biome.Desert:
        // Effectively bare. A handful of trees would read as an oasis, which needs
        // water to justify it — and by definition there is none nearby.
        rock = 0.08;
        break;
      case Biome.Rock:
        rock = 0.9;
        break;
      case Biome.Snow:
        rock = 0.25;
        break;
      default:
        break;
    }

    /*
     * A river's channel and its banks carry no scatter at all.
     *
     * Both kinds, not only trees: a boulder standing mid-stream reads exactly as wrong as an oak does,
     * and the rock density on Grass and Beach is high enough to put one there.
     *
     * This is a density gate rather than a biome, deliberately. The cell keeps whatever it classified
     * as — a forest with a river through it is still forest, on the minimap and in the biome mix — and
     * what changes is only whether anything is planted on it. Reclassifying the bank would move the
     * mix, the moisture and the spawn scoring for a strip of ground that has not changed.
     */
    if (noVegetation && noVegetation[k] === 1) {
      treeDensity[k] = 0;
      rockDensity[k] = 0;
      continue;
    }

    treeDensity[k] = toByte(tree * slopeFade * altFade * p.vegetationDensity);
    rockDensity[k] = toByte(rock * p.rockDensity);
  }

  return { biome, treeDensity, rockDensity, slope };
}
