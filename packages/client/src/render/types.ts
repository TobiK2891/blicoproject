import type { BiomeField, Heightfield, NavField, Spawn, SpawnAnalysis, SpawnContext } from "@blico/shared";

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

export interface ViewHydrology {
  rivers: ViewRiver[];
  lakes: ViewLake[];
  moisture: Float32Array;
  /** Upstream catchment in cells. */
  acc: Int32Array;
  /** 1 where the cell is sea, lake or river channel. */
  isWater: Uint8Array;
  maxLandHeight: number;
}

export interface ViewAnalysis {
  field: Heightfield;
  biomeField: BiomeField;
  nav: NavField;
  hydrology: ViewHydrology;
  spawnContext: SpawnContext;
  spawns: Spawn[];
  spawnAnalysis: SpawnAnalysis;
  minHeight: number;
  maxHeight: number;
}
