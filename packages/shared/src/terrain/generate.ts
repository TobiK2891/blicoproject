/**
 * The generator pipeline: recipe in, complete terrain analysis out.
 *
 * Split deliberately into two entry points:
 *
 *  - `generateBase` runs the expensive, override-independent work (noise +
 *    erosion) and caches the result.
 *  - `analyse` runs everything that depends on the painted overrides (apply
 *    deltas → hydrology → biomes → navigation → spawns).
 *
 * That split is what makes sculpting usable: a brush stroke re-runs `analyse`
 * (tens of milliseconds to a second) instead of re-eroding the whole map. It is
 * also why height overrides are applied BEFORE hydrology — sculpting a valley
 * has to actually reroute the rivers, not leave them hanging on the old slope.
 */

import { generateBaseElevation } from "./base";
import { buildBiomeField, type BiomeField } from "./biome";
import { erode, type ErosionStats } from "./erosion";
import { MAP_SIZES, createHeightfield, heightRange, type Heightfield } from "./field";
import { computeHydrology, type HydrologyResult } from "./hydrology";
import { buildNavField, type NavField } from "./nav";
import { applyBiomeOverrides, applyHeightOverrides, type Overrides } from "./overrides";
import type { GeneratorParams } from "./params";
import {
  buildSpawnContext,
  proposeSpawns,
  scoreAt,
  type Spawn,
  type SpawnAnalysis,
  type SpawnContext,
} from "./spawns";

/** Named stages, for progress reporting and `editor.stage.<name>` i18n keys. */
export type GenerationStage =
  | "base"
  | "erosion"
  | "sculpt"
  | "hydrology"
  | "biomes"
  | "navigation"
  | "spawns";

export const GENERATION_STAGES: GenerationStage[] = [
  "base",
  "erosion",
  "sculpt",
  "hydrology",
  "biomes",
  "navigation",
  "spawns",
];

/**
 * Share of the total run each stage takes, measured rather than guessed. Used to
 * turn per-stage fractions into one honest overall progress bar.
 */
const STAGE_WEIGHT: Record<GenerationStage, number> = {
  base: 0.22,
  erosion: 0.46,
  sculpt: 0.02,
  hydrology: 0.2,
  biomes: 0.05,
  navigation: 0.03,
  spawns: 0.02,
};

export interface ProgressReport {
  stage: GenerationStage;
  /** 0..1 within the stage. */
  stageFraction: number;
  /** 0..1 across the whole run. */
  overall: number;
}

export type ProgressFn = (r: ProgressReport) => void;

/**
 * Turns per-stage fractions into an overall fraction, with a hard monotone
 * guard: a progress bar that ever moves backwards is worse than one that
 * briefly stalls, and nested reporters make backwards steps easy to introduce.
 */
function makeReporter(stages: GenerationStage[], onProgress?: ProgressFn) {
  let totalWeight = 0;
  for (const s of stages) totalWeight += STAGE_WEIGHT[s];
  let done = 0;
  let current: GenerationStage | null = null;
  let highWater = 0;
  return {
    stage(stage: GenerationStage, fraction: number): void {
      if (!onProgress) return;
      if (current !== stage) {
        if (current !== null) done += STAGE_WEIGHT[current];
        current = stage;
      }
      const f = fraction < 0 ? 0 : fraction > 1 ? 1 : fraction;
      const overall = totalWeight > 0 ? (done + STAGE_WEIGHT[stage] * f) / totalWeight : 1;
      if (overall > highWater) highWater = overall;
      onProgress({ stage, stageFraction: f, overall: highWater });
    },
  };
}

/**
 * Where each hydrology sub-step sits within the hydrology stage. Without this
 * mapping all four sub-steps report 0 → 1 and the bar bounces four times.
 * Weights reflect measured cost: the priority-flood fill dominates.
 */
const HYDROLOGY_SUBSTAGE: Record<"fill" | "flow" | "extract" | "moisture", [number, number]> = {
  fill: [0, 0.5],
  flow: [0.5, 0.72],
  extract: [0.72, 0.88],
  moisture: [0.88, 1],
};

/**
 * Cached, override-independent terrain: elevation after noise and erosion.
 * Re-used across sculpting strokes; invalidated only when the seed, the map size
 * or the shape/erosion parameters change.
 */
export interface TerrainBase {
  /** Post-erosion elevation, PRE-override. */
  eroded: Float32Array;
  size: number;
  cellSize: number;
  params: GeneratorParams;
  erosionStats: ErosionStats;
}

/** Run noise + erosion. This is the expensive half; the editor caches its result. */
export function generateBase(params: GeneratorParams, onProgress?: ProgressFn): TerrainBase {
  const report = makeReporter(["base", "erosion"], onProgress);
  const field = generateBaseElevation(params, (f) => report.stage("base", f));
  const erosionStats = erode(field, params.seed, params.erosion, (f) =>
    report.stage("erosion", f),
  );
  return {
    eroded: field.data,
    size: field.size,
    cellSize: field.cellSize,
    params,
    erosionStats,
  };
}

/** Everything derived from a base plus the painted overrides. */
export interface TerrainAnalysis {
  /** Final elevation: eroded base with height overrides applied. */
  field: Heightfield;
  hydrology: HydrologyResult;
  biomeField: BiomeField;
  nav: NavField;
  spawnContext: SpawnContext;
  spawns: Spawn[];
  spawnAnalysis: SpawnAnalysis;
  /** Elevation range of the finished field — drives overlay ramps and readouts. */
  minHeight: number;
  maxHeight: number;
}

/**
 * Derive hydrology, biomes, navigation and spawns from a cached base plus the
 * current overrides.
 *
 * `authorSpawns` wins when non-empty: once the author has moved or rerolled a
 * spawn, re-analysing must not silently shuffle it back.
 */
export function analyse(
  base: TerrainBase,
  overrides: Overrides,
  authorSpawns: readonly { x: number; z: number }[] = [],
  onProgress?: ProgressFn,
): TerrainAnalysis {
  const report = makeReporter(
    ["sculpt", "hydrology", "biomes", "navigation", "spawns"],
    onProgress,
  );
  const params = base.params;

  report.stage("sculpt", 0);
  const field = createHeightfield(base.size, base.cellSize);
  field.data.set(base.eroded);
  applyHeightOverrides(field, overrides);
  report.stage("sculpt", 1);

  const hydrology = computeHydrology(field, params.seed, params.hydrology, (stage, f) => {
    const [lo, hi] = HYDROLOGY_SUBSTAGE[stage];
    report.stage("hydrology", lo + (hi - lo) * f);
  });

  report.stage("biomes", 0);
  const biomeField = buildBiomeField(
    field,
    hydrology.moisture,
    hydrology.isWater,
    hydrology.isMarsh,
    // Reuses the slope field hydrology already built for the marsh mask.
    hydrology.slope,
    params.biome,
  );
  applyBiomeOverrides(biomeField, overrides, field.size);
  report.stage("biomes", 1);

  report.stage("navigation", 0);
  const nav = buildNavField(field, biomeField.slope, hydrology.isWater);
  report.stage("navigation", 1);

  report.stage("spawns", 0);
  const spawnContext = buildSpawnContext(
    field,
    biomeField,
    nav,
    hydrology.isWater,
    params.spawn,
  );
  let spawns: Spawn[];
  let spawnAnalysis: SpawnAnalysis;
  if (authorSpawns.length > 0) {
    spawns = authorSpawns.map((s) => ({
      x: s.x,
      z: s.z,
      score: scoreAt(spawnContext, params.spawn, s.x, s.z),
    }));
    spawnAnalysis = {
      spawns,
      separationUsed: minSeparationOf(spawns),
      incomplete: spawns.length < params.spawn.playerCount,
    };
  } else {
    spawnAnalysis = proposeSpawns(spawnContext, params.spawn);
    spawns = spawnAnalysis.spawns;
  }
  report.stage("spawns", 1);

  const { min, max } = heightRange(field);
  return {
    field,
    hydrology,
    biomeField,
    nav,
    spawnContext,
    spawns,
    spawnAnalysis,
    minHeight: min,
    maxHeight: max,
  };
}

/** Smallest pairwise distance among spawns, or 0 for fewer than two. */
function minSeparationOf(spawns: readonly Spawn[]): number {
  let min = Infinity;
  for (let a = 0; a < spawns.length; a++) {
    for (let b = a + 1; b < spawns.length; b++) {
      const dx = spawns[a]!.x - spawns[b]!.x;
      const dz = spawns[a]!.z - spawns[b]!.z;
      const d = Math.sqrt(dx * dx + dz * dz);
      if (d < min) min = d;
    }
  }
  return min === Infinity ? 0 : min;
}

export interface GeneratedMap {
  base: TerrainBase;
  analysis: TerrainAnalysis;
}

/** Full run: base + analysis. Used for a fresh generation or a reroll. */
export function generateMap(
  params: GeneratorParams,
  overrides: Overrides,
  authorSpawns: readonly { x: number; z: number }[] = [],
  onProgress?: ProgressFn,
): GeneratedMap {
  const report = makeReporter(GENERATION_STAGES, onProgress);
  const base = generateBase(params, (r) => report.stage(r.stage, r.stageFraction));
  const analysis = analyse(base, overrides, authorSpawns, (r) =>
    report.stage(r.stage, r.stageFraction),
  );
  return { base, analysis };
}

/** Chunks per axis for the map size named in `params`. */
export function chunksPerAxis(params: GeneratorParams): number {
  return MAP_SIZES[params.sizeKey].chunks;
}
