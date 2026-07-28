/**
 * The MATCH's front door into a map — everything derivable from a bake alone.
 *
 * `generate.ts` holds the EDITOR's door (`generateBase` + `analyse`): it needs a
 * cached base, runs erosion, applies sculpted height deltas and scores spawn
 * candidates. A match has none of that. It holds bytes whose heights are already
 * final, whose height overrides are already folded in and stripped
 * (`createBake` does that), and whose spawns the author has already placed.
 *
 * ## This module is on the REPRODUCIBLE side of ADR 0004
 *
 * The generator only has to be deterministic where that is free, because a bake's
 * identity is its content hash. Everything *re-derived from* a bake is different:
 * each peer runs this independently and must reach a bit-identical answer, or the
 * lockstep diverges the first time a unit paths across a cell one peer thinks is
 * walkable. So the restricted-maths rule applies here in full — `+ - * /`,
 * `Math.sqrt`, comparisons, integers. No `Math.hypot`, no trig, no `Math.pow`.
 *
 * Every module this calls was already checked against that whitelist, so it
 * inherits determinism rather than having to establish it. `analyseBake.test.ts`
 * asserts the property directly: two independent runs over the same bake produce
 * bit-identical `nav.walkable` and `biomeField.biome`. That claim is what ADR 0004
 * has always asserted and nothing tested.
 */

import { bakeToHeightfield, type BakeSpawn, type MapBake } from "./bake";
import { buildBiomeField, type BiomeField } from "./biome";
import { heightRange, type Heightfield } from "./field";
import { computeHydrology, type HydrologyResult } from "./hydrology";
import { buildNavField, type NavField } from "./nav";
import { applyBiomeOverrides } from "./overrides";

/** Stages a bake analysis reports, for `match.loading.<name>` i18n keys. */
export type BakeStage = "hydrology" | "biomes" | "navigation";

export const BAKE_STAGES: BakeStage[] = ["hydrology", "biomes", "navigation"];

/**
 * Measured share of the run per stage. Re-normalised over these three rather than
 * reusing `generate.ts`'s weights, which are relative to a run that also erodes —
 * borrowing them would make the loading bar stop at 28 %.
 */
const STAGE_WEIGHT: Record<BakeStage, number> = {
  hydrology: 0.72,
  biomes: 0.17,
  navigation: 0.11,
};

/** Where each hydrology sub-step sits inside the hydrology stage. */
const HYDROLOGY_SUBSTAGE: Record<"fill" | "flow" | "extract" | "moisture", [number, number]> = {
  fill: [0, 0.5],
  flow: [0.5, 0.72],
  extract: [0.72, 0.88],
  moisture: [0.88, 1],
};

export interface BakeProgress {
  stage: BakeStage;
  /** 0..1 within the stage. */
  stageFraction: number;
  /** 0..1 across the whole run, monotone. */
  overall: number;
}

export type BakeProgressFn = (r: BakeProgress) => void;

/**
 * There used to be a `forSim` flag here that skipped the biome pass, on the grounds that a
 * match never reads a biome. That stopped being true when zones arrived: every zone validity
 * rule asks what kind of ground a cell is, and a tree is a scatter sample off `treeDensity`.
 * Both peers must derive both fields, so the flag would now only be a way to build a context
 * the simulation cannot run on — deleted rather than left as a trap.
 *
 * `rockDensity` is still derived and still unread by the simulation. It comes free with the
 * pass rather than being worth a second code path to avoid.
 */
export interface BakeAnalysis {
  size: number;
  cellSize: number;
  seed: number;
  /** Final elevation. Heights come straight from the bake; nothing is re-eroded. */
  field: Heightfield;
  hydrology: HydrologyResult;
  biomeField: BiomeField;
  nav: NavField;
  /** The author's placements, not proposals — no spawn scoring runs here. */
  spawns: readonly BakeSpawn[];
  minHeight: number;
  maxHeight: number;
}

/** Monotone overall-progress accumulator. Same guard as `generate.ts`: a bar that
 *  moves backwards reads as broken, and nested reporters make that easy to cause. */
function makeReporter(stages: BakeStage[], onProgress?: BakeProgressFn) {
  let totalWeight = 0;
  for (const s of stages) totalWeight += STAGE_WEIGHT[s];
  let done = 0;
  let current: BakeStage | null = null;
  let highWater = 0;
  return {
    stage(stage: BakeStage, fraction: number): void {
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
 * Derive hydrology, biomes and navigation from a bake.
 *
 * Deliberately NOT reusing `analyse()` and discarding half the result: that would
 * pull in `buildSpawnContext`, which builds four summed-area tables for a scorer no
 * match runs, and would force a caller to invent a `TerrainBase` it does not have.
 */
export function analyseBake(bake: MapBake, onProgress?: BakeProgressFn): BakeAnalysis {
  const report = makeReporter(BAKE_STAGES, onProgress);

  const field = bakeToHeightfield(bake);

  const hydrology = computeHydrology(field, bake.seed, bake.hydrology, (stage, f) => {
    const [lo, hi] = HYDROLOGY_SUBSTAGE[stage];
    report.stage("hydrology", lo + (hi - lo) * f);
  });

  report.stage("biomes", 0);
  const biomeField = buildBiomeField(
    field,
    hydrology.moisture,
    hydrology.isWater,
    hydrology.isMarsh,
    hydrology.slope,
    bake.biome,
    // Both peers derive this independently, so a mask on one side only would put a tree in the river
    // for one player and not the other — and the canonical tree derivation would then disagree.
    hydrology.noVegetation,
  );
  // Overrides land on the biome BEFORE anything reads it, so a hand-painted meadow is meadow to
  // the zone rules as much as to the renderer. Skipping this on one peer and not the other would
  // make a zone valid on one screen and refused on the next.
  applyBiomeOverrides(biomeField, bake.overrides, field.size);
  report.stage("biomes", 1);

  report.stage("navigation", 0);
  // `hydrology.slope` and not `biomeField.slope`: they are the same array. Reading the hydrology's
  // keeps the navigation pass independent of the biome pass, which is what lets the two be reordered
  // or parallelised later without changing a single walkable byte.
  const nav = buildNavField(field, hydrology.slope, hydrology.isWater);
  report.stage("navigation", 1);

  const { min, max } = heightRange(field);
  return {
    size: bake.size,
    cellSize: bake.cellSize,
    seed: bake.seed,
    field,
    hydrology,
    biomeField,
    nav,
    spawns: bake.spawns,
    minHeight: min,
    maxHeight: max,
  };
}
