/// <reference lib="webworker" />
import {
  analyse,
  deserializeOverrides,
  generateBase,
  MAP_SIZES,
  type GeneratorParams,
  type TerrainAnalysis,
  type TerrainBase,
} from "@blico/shared";
import {
  payloadTransferables,
  type ResultPayload,
  type WorkerRequest,
  type WorkerResponse,
} from "./protocol";

/**
 * Map generation, off the main thread.
 *
 * Erosion is seconds of solid floating-point work on the largest maps, so running
 * it inline would freeze the UI outright. The worker also CACHES the eroded base
 * between requests, which is what makes a sculpting stroke cost a re-analysis
 * (hydrology, biomes, navigation) instead of a full regeneration.
 */

let base: TerrainBase | null = null;
let params: GeneratorParams | null = null;

function post(message: WorkerResponse, transfer?: ArrayBuffer[]): void {
  if (transfer && transfer.length > 0) self.postMessage(message, transfer);
  else self.postMessage(message);
}

/**
 * Flatten an analysis into transferable arrays.
 *
 * Copies rather than handing over the live arrays: the buffers are transferred, so
 * the worker would otherwise lose the very state it caches for the next stroke.
 */
function toPayload(
  analysis: TerrainAnalysis,
  erosion: TerrainBase["erosionStats"],
  elapsedMs: number,
): ResultPayload {
  const { field, hydrology, biomeField, nav, spawnAnalysis } = analysis;
  return {
    size: field.size,
    cellSize: field.cellSize,
    height: new Float32Array(field.data),
    slope: new Float32Array(biomeField.slope),
    biome: new Uint8Array(biomeField.biome),
    treeDensity: new Uint8Array(biomeField.treeDensity),
    rockDensity: new Uint8Array(biomeField.rockDensity),
    grassDensity: new Uint8Array(biomeField.grassDensity),
    moisture: new Float32Array(hydrology.moisture),
    acc: new Int32Array(hydrology.acc),
    isWater: new Uint8Array(hydrology.isWater),
    walkable: new Uint8Array(nav.walkable),
    region: new Int32Array(nav.region),
    regionSizes: nav.regionSizes,
    largestRegion: nav.largestRegion,
    walkableFraction: nav.walkableFraction,
    rivers: hydrology.rivers.map((river) => {
      const n = river.points.length;
      const x = new Float32Array(n);
      const y = new Float32Array(n);
      const z = new Float32Array(n);
      const half = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const p = river.points[k]!;
        x[k] = p.x;
        y[k] = p.y;
        z[k] = p.z;
        half[k] = p.half;
      }
      return { x, y, z, half, maxCatchment: river.maxCatchment };
    }),
    lakes: hydrology.lakes.map((lake) => ({
      level: lake.level,
      cells: new Int32Array(lake.cells),
      maxDepth: lake.maxDepth,
    })),
    spawns: analysis.spawns,
    spawnAnalysis: {
      separationUsed: spawnAnalysis.separationUsed,
      incomplete: spawnAnalysis.incomplete,
    },
    minHeight: analysis.minHeight,
    maxHeight: analysis.maxHeight,
    maxLandHeight: hydrology.maxLandHeight,
    erosion: {
      droplets: erosion.droplets,
      steps: erosion.steps,
      reachedSea: erosion.reachedSea,
    },
    elapsedMs,
  };
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  const started = performance.now();
  try {
    if (request.type === "generate") {
      params = request.params;
      base = generateBase(params, (r) =>
        post({ type: "progress", stage: r.stage, overall: r.overall * 0.68 }),
      );
    }
    if (!base || !params) {
      post({ type: "error", message: "no cached terrain base; generate first" });
      return;
    }

    const size = MAP_SIZES[params.sizeKey].size;
    const overrides = deserializeOverrides(size, request.overrides);
    const analysis = analyse(base, overrides, request.authorSpawns, (r) =>
      post({
        type: "progress",
        stage: r.stage,
        // A pure re-analysis owns the whole bar; a full run owns the last third.
        overall: request.type === "generate" ? 0.68 + r.overall * 0.32 : r.overall,
      }),
    );

    const payload = toPayload(analysis, base.erosionStats, performance.now() - started);
    post({ type: "result", payload }, payloadTransferables(payload));
  } catch (e) {
    post({ type: "error", message: e instanceof Error ? e.message : String(e) });
  }
};
