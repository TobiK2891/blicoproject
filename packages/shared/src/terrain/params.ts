/**
 * Every knob the map generator exposes, with its default and its UI range.
 *
 * The ranges live here rather than in the editor so that validation (Zod, in
 * `recipe.ts`), the sliders and the tests all read the SAME numbers — a slider
 * can never offer a value the schema rejects.
 */

import { MAP_SIZES, type MapSizeKey } from "./field";

export interface Range {
  min: number;
  max: number;
  /** Slider step. */
  step: number;
}

/** Shape of the land: continents, mountains, roughness, sea level. */
export interface ShapeParams {
  /**
   * THE primary knob: where the waterline cuts the continental field.
   *
   * Expressed on the NORMALIZED continental field (-1 … 1), not in metres. The
   * field is normalized against its own distribution, so 0 means roughly half
   * the map is land on every seed and every footprint: high values leave only
   * peaks above water (archipelago), low values expose a continuous landmass.
   * One code path, no modes (ADR 0011).
   *
   * A metre value cannot do this job — it fights the relief amplitude, so
   * lowering `reliefHeight` would silently drown the map.
   */
  waterLine: number;
  /**
   * 0..1 — spatial scale of the landmasses. 0 = few very large continents,
   * 1 = many small islands. Drives the continental mask frequency.
   */
  continentScale: number;
  /** 0..1 — how much of the relief comes from ridged mountain ranges. */
  mountainous: number;
  /** Metres — total relief amplitude from the lowest basin to the highest crest. */
  reliefHeight: number;
  /** 0..1 — high-frequency surface roughness on top of the large forms. */
  roughness: number;
  /** 0..1 — domain-warping strength; bends features into curved valleys. */
  warp: number;
  /**
   * 0..1 — how hard the map border sinks below sea level. 1 guarantees an ocean
   * frame (no land runs off the edge); 0 lets the landmass reach the boundary.
   */
  borderFalloff: number;
}

export const SHAPE_RANGES: Record<keyof ShapeParams, Range> = {
  waterLine: { min: -0.8, max: 0.9, step: 0.01 },
  continentScale: { min: 0, max: 1, step: 0.01 },
  mountainous: { min: 0, max: 1, step: 0.01 },
  reliefHeight: { min: 100, max: 1600, step: 10 },
  roughness: { min: 0, max: 1, step: 0.01 },
  warp: { min: 0, max: 1, step: 0.01 },
  borderFalloff: { min: 0, max: 1, step: 0.01 },
};

export const SHAPE_DEFAULTS: ShapeParams = {
  waterLine: 0.1,
  continentScale: 0.35,
  /**
   * Halved from 0.55.
   *
   * This is the amplitude of the ridged mountain layer, and `base.ts` states the arithmetic: slope is
   * amplitude over wavelength, and the ridge layer's whole contribution is steepness. So halving it
   * halves how steep a range is — and, unavoidably, how tall. That is the trade: at 0.55 the crests
   * were cliffs with rock and snow on them and nothing could walk the range at all; at 0.28 a mountain
   * is climbable ground that still reads as a mountain against a 700 m relief.
   *
   * The slider still spans 0…1, so a steeper map is one drag away rather than a code change.
   */
  mountainous: 0.28,
  reliefHeight: 700,
  roughness: 0.4,
  warp: 0.45,
  // 0.35 maps to a frame ~10 % of the extent wide — enough to guarantee the map
  // is ringed by ocean, without the 32 % of each axis that 0.6 consumed.
  borderFalloff: 0.35,
};

/** Particle-based hydraulic erosion. */
export interface ErosionParams {
  enabled: boolean;
  /**
   * 0..1 — droplet budget, scaled by cell count. At 1 roughly 1.5 droplets per
   * cell, which is where valleys are fully carved on a medium map.
   */
  intensity: number;
  /** Cells over which a droplet's erode/deposit is spread. Larger = smoother. */
  radius: number;
  /** 0..1 — how strongly a droplet keeps its previous direction. */
  inertia: number;
  /** Sediment a droplet can carry per unit of (slope × speed × water). */
  capacity: number;
  /** 0..1 — fraction of the capacity deficit eroded per step. */
  erodeSpeed: number;
  /** 0..1 — fraction of the excess sediment deposited per step. */
  depositSpeed: number;
  /** 0..1 — water lost per step. */
  evaporation: number;
  /** Acceleration converting a height drop into speed. */
  gravity: number;
  /** Hard cap on steps per droplet. */
  maxLifetime: number;
}

export const EROSION_RANGES: Record<Exclude<keyof ErosionParams, "enabled">, Range> = {
  intensity: { min: 0, max: 1, step: 0.01 },
  radius: { min: 1, max: 6, step: 1 },
  inertia: { min: 0, max: 0.95, step: 0.01 },
  capacity: { min: 1, max: 16, step: 0.5 },
  erodeSpeed: { min: 0.05, max: 1, step: 0.05 },
  depositSpeed: { min: 0.05, max: 1, step: 0.05 },
  evaporation: { min: 0.005, max: 0.1, step: 0.005 },
  gravity: { min: 1, max: 20, step: 0.5 },
  maxLifetime: { min: 8, max: 128, step: 8 },
};

export const EROSION_DEFAULTS: ErosionParams = {
  enabled: true,
  intensity: 0.6,
  radius: 3,
  inertia: 0.35,
  capacity: 6,
  erodeSpeed: 0.35,
  depositSpeed: 0.3,
  evaporation: 0.02,
  gravity: 8,
  maxLifetime: 48,
};

/** River and lake extraction from the flow field. */
export interface HydrologyParams {
  /**
   * 0..1 — how dense the river network is. 1 = a fine dendritic web down to
   * every brook, 0 = only the major trunks. Mapped to an absolute upstream-cell
   * threshold (`riverThresholdCells`), so the same value means the same channel
   * size on every map footprint rather than the same channel COUNT.
   */
  riverDensity: number;
  /** Metres of channel width at the threshold; widens with upstream area. */
  riverBaseWidth: number;
  /** 0..1 — how fast width grows with upstream area. */
  riverWidthGrowth: number;
  /** Minimum lake depth in metres for a filled depression to count as a lake. */
  minLakeDepth: number;
  /** Minimum lake area in cells; smaller filled pits are treated as noise. */
  minLakeCells: number;
  /**
   * 0..1 — the share of rivers and lakes that grow a wetland along them.
   *
   * Not every river has a floodplain marsh, so this is a per-water-body coin flip
   * seeded from the map, not a global threshold. The terrain then decides where
   * along that body a marsh actually fits.
   */
  marshChance: number;
  /**
   * Metres a wetland may spread outward from its water body. Deliberately small:
   * a marsh should read as a band hugging the water, not as a region.
   */
  marshReach: number;
  /**
   * Metres above the local water surface that still counts as floodplain. This is
   * what keeps a marsh at the water's level instead of creeping up the hillside.
   */
  marshFloodRise: number;
  /** Slope (rise/run) above which ground drains too well to hold a wetland. */
  marshMaxSlope: number;
  /**
   * Metres. How far inland from open water the moisture bonus reaches. Drives
   * the wet-coast / dry-interior gradient that separates forest from steppe.
   */
  moistureReach: number;
  /** 0..1 — how much altitude dries the air out (rain shadow, thin air). */
  altitudeDrying: number;
}

export const HYDROLOGY_RANGES: Record<keyof HydrologyParams, Range> = {
  riverDensity: { min: 0, max: 1, step: 0.01 },
  riverBaseWidth: { min: 4, max: 60, step: 1 },
  riverWidthGrowth: { min: 0, max: 1, step: 0.01 },
  minLakeDepth: { min: 1, max: 40, step: 1 },
  minLakeCells: { min: 4, max: 400, step: 4 },
  marshChance: { min: 0, max: 1, step: 0.05 },
  marshReach: { min: 16, max: 300, step: 8 },
  marshFloodRise: { min: 0.5, max: 12, step: 0.5 },
  marshMaxSlope: { min: 0.01, max: 0.4, step: 0.01 },
  moistureReach: { min: 200, max: 4000, step: 50 },
  altitudeDrying: { min: 0, max: 1, step: 0.01 },
};

export const HYDROLOGY_DEFAULTS: HydrologyParams = {
  // Overridden per footprint by `RIVER_DENSITY_BY_SIZE`, which is where the real defaults live.
  riverDensity: 0.55,
  riverBaseWidth: 14,
  riverWidthGrowth: 0.5,
  // Erosion's deposition pass fills most pits, so basins that survive it are
  // few and shallow. A lower bar keeps ponds and tarns rather than reporting
  // almost no standing water at all.
  minLakeDepth: 2.5,
  minLakeCells: 12,
  marshChance: 0.2,
  // About four cells: a riparian band, not a landscape.
  marshReach: 64,
  marshFloodRise: 2,
  // 0.12 rather than the old 0.05: a floodplain is flat, but a 16 m raster after
  // erosion carries enough noise that 0.05 (under 3°) excluded almost every cell.
  marshMaxSlope: 0.12,
  moistureReach: 1200,
  altitudeDrying: 0.45,
};

/** Biome thresholds and vegetation density. */
export interface BiomeParams {
  /** Metres above sea level that still count as beach. */
  beachHeight: number;
  /** Slope (rise/run) above which terrain reads as bare rock regardless of height. */
  rockSlope: number;
  /** Metres above sea level where snow starts. */
  snowLine: number;
  /** 0..1 moisture needed for closed forest. */
  forestMoisture: number;
  /**
   * 0..1 moisture below which open ground becomes DESERT rather than steppe.
   *
   * Because proximity to water contributes 0.45 of the moisture value on its own,
   * any threshold below 0.45 can only be met well away from water — so this reads
   * as "arid because there is no water within reach", which is what a desert is.
   */
  desertMoisture: number;
  /** 0..1 — global multiplier on tree density. */
  vegetationDensity: number;
  /** 0..1 — global multiplier on loose-rock density. */
  rockDensity: number;
}

export const BIOME_RANGES: Record<keyof BiomeParams, Range> = {
  beachHeight: { min: 0, max: 40, step: 1 },
  rockSlope: { min: 0.2, max: 1.5, step: 0.05 },
  snowLine: { min: 100, max: 1600, step: 10 },
  forestMoisture: { min: 0, max: 1, step: 0.01 },
  // Capped below 0.45 by design: above it, cells adjacent to water would qualify.
  desertMoisture: { min: 0, max: 0.44, step: 0.01 },
  // Allowed above 1 on purpose. The per-biome figures in `buildBiomeField` are shares of "as
  // dense as this biome gets", and this is the multiplier on top — so a ceiling of 1 quietly made
  // those per-biome numbers the hard maximum. Raising it lets the author pass them, at the cost
  // that closed forest saturates its density byte before the slider runs out.
  vegetationDensity: { min: 0, max: 2, step: 0.01 },
  rockDensity: { min: 0, max: 2, step: 0.01 },
};

export const BIOME_DEFAULTS: BiomeParams = {
  // A genuine shore strip. The quadratic continental profile makes the coastal
  // band very flat and therefore very WIDE, so an 8 m threshold labelled ~40 %
  // of all land as bare sand.
  beachHeight: 4,
  rockSlope: 0.62,
  // Below the peak altitude the default relief actually reaches, so snow caps
  // appear on the highest ground instead of never showing up at all.
  snowLine: 520,
  // At 0.42 nearly every land cell cleared the bar and the maps came out as
  // wall-to-wall forest with ~1 % open ground.
  forestMoisture: 0.52,
  // Measured across the three footprints: 0.32 left desert at 1–4 % of land, too
  // subtle to read as a feature; 0.42 started eating the steppe (down to 11–13 %).
  // 0.38 gives desert 3–7 % and keeps steppe at 13–17 %, with forest unchanged.
  desertMoisture: 0.38,
  // Doubled from 0.6. It was set when trees stood ~16 m tall, where that spacing already read as
  // closed canopy; at roughly half that height the same instance count reads as scrubland, so the
  // density has to come up with the size coming down. Roughly twice the instances, hence roughly
  // twice the scatter draw cost — which is what the distance bands and the tighter zoom cap exist
  // to absorb.
  vegetationDensity: 1.2,
  rockDensity: 0.4,
};

/** Player spawn search. */
export interface SpawnParams {
  playerCount: number;
  /** Metres — radius over which a spawn's buildable land and resources are scored. */
  evaluationRadius: number;
  /** Metres — minimum distance between two spawns. */
  minSeparation: number;
  /** Slope below which ground counts as buildable. */
  buildableSlope: number;
}

export const SPAWN_RANGES: Record<keyof SpawnParams, Range> = {
  playerCount: { min: 2, max: 8, step: 1 },
  evaluationRadius: { min: 200, max: 1500, step: 50 },
  minSeparation: { min: 400, max: 8000, step: 100 },
  buildableSlope: { min: 0.05, max: 0.5, step: 0.01 },
};

export const SPAWN_DEFAULTS: SpawnParams = {
  playerCount: 4,
  evaluationRadius: 600,
  minSeparation: 1500,
  buildableSlope: 0.22,
};

/** Slope above which units cannot walk. Terrain-wide, not a per-map knob. */
export const MAX_WALK_SLOPE = 0.75;

/** The complete generator input: one seed plus every knob above. */
export interface GeneratorParams {
  seed: number;
  sizeKey: MapSizeKey;
  shape: ShapeParams;
  erosion: ErosionParams;
  hydrology: HydrologyParams;
  biome: BiomeParams;
  spawn: SpawnParams;
}

/**
 * Distances that only make sense relative to the map, as a fraction of its
 * extent.
 *
 * A 4 km map and a 16 km map are different design targets, not the same map at
 * two zoom levels. Fixed metre defaults tuned for the medium footprint left the
 * small one with no valid spawns at all: a 1500 m minimum separation and a 600 m
 * evaluation window simply do not fit inside 4 km of mostly-coastal land.
 */
const EXTENT_FRACTION = {
  minSeparation: 0.18,
  evaluationRadius: 0.09,
  moistureReach: 0.15,
} as const;

/**
 * River density per footprint. The threshold itself is absolute in catchment
 * cells (so a slider value means the same CHANNEL SIZE everywhere), which means
 * the DEFAULT has to shift: a small map has no catchment big enough to feed a
 * river system, so it is dialled toward brooks.
 *
 * Raised on the two smaller footprints when a river became required to run 300 m
 * (`RIVER_MIN_LENGTH_M`). A higher density starts the channel further upstream, which is the only knob
 * that makes a watercourse LONGER rather than merely wider — and length is what the rule now asks for.
 * Measured over seven seeds at the previous values, the filter left both the small and the medium map
 * with no river at all on 2 of 7; the brooks it deleted were the whole network on those seeds.
 *
 * `large` is unchanged because it never needed help: 4–15 rivers on every one of the seven, the longest
 * between 691 m and 4.8 km.
 */
const RIVER_DENSITY_BY_SIZE: Record<MapSizeKey, number> = {
  small: 0.92,
  medium: 0.72,
  large: 0.42,
};

export function defaultGeneratorParams(seed = 1, sizeKey: MapSizeKey = "medium"): GeneratorParams {
  const extent = MAP_SIZES[sizeKey].extent;
  return {
    seed,
    sizeKey,
    shape: { ...SHAPE_DEFAULTS },
    erosion: { ...EROSION_DEFAULTS },
    hydrology: {
      ...HYDROLOGY_DEFAULTS,
      riverDensity: RIVER_DENSITY_BY_SIZE[sizeKey],
      moistureReach: clampToRange(
        extent * EXTENT_FRACTION.moistureReach,
        HYDROLOGY_RANGES.moistureReach,
      ),
    },
    biome: { ...BIOME_DEFAULTS },
    spawn: {
      ...SPAWN_DEFAULTS,
      minSeparation: clampToRange(
        extent * EXTENT_FRACTION.minSeparation,
        SPAWN_RANGES.minSeparation,
      ),
      evaluationRadius: clampToRange(
        extent * EXTENT_FRACTION.evaluationRadius,
        SPAWN_RANGES.evaluationRadius,
      ),
    },
  };
}

/** Deep copy — params are edited as plain objects in the editor's signals. */
export function cloneGeneratorParams(p: GeneratorParams): GeneratorParams {
  return {
    seed: p.seed,
    sizeKey: p.sizeKey,
    shape: { ...p.shape },
    erosion: { ...p.erosion },
    hydrology: { ...p.hydrology },
    biome: { ...p.biome },
    spawn: { ...p.spawn },
  };
}

/** Clamp a value into a range and snap it to the range's step. */
export function clampToRange(v: number, r: Range): number {
  const snapped = Math.round(v / r.step) * r.step;
  const fixed = Math.round(snapped * 1e6) / 1e6; // kill float dust from the snap
  return fixed < r.min ? r.min : fixed > r.max ? r.max : fixed;
}
