import type {
  GenerationStage,
  GeneratorParams,
  SerializedChunk,
  Spawn,
  SpawnAnalysis,
} from "@blico/shared";

/**
 * Worker protocol for map generation.
 *
 * The worker OWNS the eroded base and the authoritative override set; the main
 * thread owns a copy of the derived arrays for rendering and picking. That split
 * is what keeps sculpting responsive:
 *
 *  - a brush stroke updates the main thread's own heightfield copy immediately and
 *    rebuilds just the touched chunks, so the cursor never lags;
 *  - the same delta goes to the worker, which re-derives hydrology, biomes and
 *    navigation and posts the full result back a moment later.
 *
 * Erosion never re-runs for a stroke, because the base stays cached in the worker
 * (ADR 0013).
 *
 * Only the arrays the main thread actually uses are sent, and their buffers are
 * transferred rather than copied. Notably the spawn scorer's summed-area tables
 * are NOT sent — rebuilding them on the main thread is one linear pass and far
 * cheaper than moving four more rasters.
 */

export interface GenerateRequest {
  type: "generate";
  params: GeneratorParams;
  overrides: SerializedChunk[];
  authorSpawns: { x: number; z: number }[];
}

/** Re-derive from the cached base after the overrides or spawns changed. */
export interface AnalyseRequest {
  type: "analyse";
  overrides: SerializedChunk[];
  authorSpawns: { x: number; z: number }[];
}

export type WorkerRequest = GenerateRequest | AnalyseRequest;

export interface ProgressMessage {
  type: "progress";
  stage: GenerationStage;
  /** 0..1 across the whole run. */
  overall: number;
}

/** Flat, transferable form of everything the main thread needs. */
export interface ResultPayload {
  size: number;
  cellSize: number;
  /** Final elevation, eroded and with height overrides applied. */
  height: Float32Array;
  /** Per-vertex slope (rise/run). */
  slope: Float32Array;
  biome: Uint8Array;
  treeDensity: Uint8Array;
  rockDensity: Uint8Array;
  grassDensity: Uint8Array;
  moisture: Float32Array;
  /** Upstream catchment in cells. */
  acc: Int32Array;
  /** 1 where the cell is sea, lake or river channel. */
  isWater: Uint8Array;
  walkable: Uint8Array;
  region: Int32Array;
  regionSizes: number[];
  largestRegion: number;
  walkableFraction: number;
  /** Rivers as flat arrays, one entry per polyline, to keep the clone cheap. */
  rivers: {
    x: Float32Array;
    y: Float32Array;
    z: Float32Array;
    half: Float32Array;
    maxCatchment: number;
  }[];
  lakes: { level: number; cells: Int32Array; maxDepth: number }[];
  spawns: Spawn[];
  spawnAnalysis: Omit<SpawnAnalysis, "spawns">;
  minHeight: number;
  maxHeight: number;
  maxLandHeight: number;
  erosion: { droplets: number; steps: number; reachedSea: number };
  /** Wall-clock milliseconds the run took, measured in the worker. */
  elapsedMs: number;
}

export interface ResultMessage {
  type: "result";
  payload: ResultPayload;
}

export interface ErrorMessage {
  type: "error";
  message: string;
}

export type WorkerResponse = ProgressMessage | ResultMessage | ErrorMessage;

/** Every buffer in a payload, for the `postMessage` transfer list. */
export function payloadTransferables(p: ResultPayload): ArrayBuffer[] {
  const out: ArrayBuffer[] = [
    p.height.buffer as ArrayBuffer,
    p.slope.buffer as ArrayBuffer,
    p.biome.buffer as ArrayBuffer,
    p.treeDensity.buffer as ArrayBuffer,
    p.rockDensity.buffer as ArrayBuffer,
    p.grassDensity.buffer as ArrayBuffer,
    p.moisture.buffer as ArrayBuffer,
    p.acc.buffer as ArrayBuffer,
    p.isWater.buffer as ArrayBuffer,
    p.walkable.buffer as ArrayBuffer,
    p.region.buffer as ArrayBuffer,
  ];
  for (const r of p.rivers) {
    out.push(
      r.x.buffer as ArrayBuffer,
      r.y.buffer as ArrayBuffer,
      r.z.buffer as ArrayBuffer,
      r.half.buffer as ArrayBuffer,
    );
  }
  for (const l of p.lakes) out.push(l.cells.buffer as ArrayBuffer);
  return out;
}
