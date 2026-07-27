import type {
  BiomeField,
  Heightfield,
  NavField,
  Spawn,
  SpawnAnalysis,
  SpawnContext,
} from "@blico/shared";

/**
 * What the renderer needs from an analysis — deliberately NARROWER than
 * `TerrainAnalysis`.
 *
 * The worker owns the full analysis and only ships the arrays the main thread
 * actually uses: no `filled`, `depth`, `dir` or `lakeCellOf`, which exist purely
 * to derive rivers and lakes and are dead weight once it has. Because TypeScript
 * is structural, a real `TerrainAnalysis` still satisfies these types, so the
 * same rendering code serves both a worker payload and a direct in-process run.
 */

export interface ViewRiverPoint {
  x: number;
  z: number;
  /** Water-surface altitude in metres. */
  y: number;
  /** Half-width in metres. */
  half: number;
}

export interface ViewRiver {
  points: ViewRiverPoint[];
  maxCatchment: number;
}

export interface ViewLake {
  /** Flat water-surface altitude in metres. */
  level: number;
  cells: Int32Array;
}

/** Water geometry — all the WORLD needs to build its three surfaces. */
export interface WorldHydrology {
  rivers: ViewRiver[];
  lakes: ViewLake[];
  /** 1 where the cell is sea, lake or river channel. */
  isWater: Uint8Array;
  maxLandHeight: number;
}

/** Adds the two rasters only the analysis overlays read. */
export interface ViewHydrology extends WorldHydrology {
  moisture: Float32Array;
  /** Upstream catchment in cells. */
  acc: Int32Array;
}

/**
 * What the WORLD renderer needs: terrain shape, biome colour, vegetation density
 * and water surfaces. Nothing else.
 *
 * Split out of `ViewAnalysis` so a match does not have to fabricate editor data.
 * The old single type demanded `nav`, `spawnContext` (four summed-area tables!),
 * `spawns`, `spawnAnalysis`, `minHeight`, `maxHeight`, `moisture` and `acc` — and
 * every one of those exists purely to drive one of the eight analysis overlays. A
 * match renders no overlays and would have had to invent all eight.
 */
export interface WorldSource {
  field: Heightfield;
  biomeField: BiomeField;
  hydrology: WorldHydrology;
}

/**
 * The extras ONLY the analysis overlays read. Editor-only.
 *
 * Includes the WIDER hydrology, because `moisture` and `acc` exist for the moisture
 * and flow-accumulation overlays and nothing else — a match computes them (hydrology
 * is one pass) but never looks at them.
 */
export interface AnalysisExtras {
  hydrology: ViewHydrology;
  nav: NavField;
  spawnContext: SpawnContext;
  spawns: Spawn[];
  spawnAnalysis: SpawnAnalysis;
  minHeight: number;
  maxHeight: number;
}

/**
 * The editor's full payload. Unchanged in shape — because TypeScript is structural,
 * a `ViewAnalysis` still satisfies `WorldSource`, so nothing in the editor moves.
 */
export interface ViewAnalysis extends WorldSource, AnalysisExtras {
  /** Restated so the wider hydrology wins over `WorldSource`'s narrower one. */
  hydrology: ViewHydrology;
}
