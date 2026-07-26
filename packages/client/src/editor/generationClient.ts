import {
  buildSpawnContext,
  createHeightfield,
  type GenerationStage,
  type GeneratorParams,
  type Overrides,
  type SpawnParams,
} from "@blico/shared";
import { serializeOverrides } from "@blico/shared";
import type { ViewAnalysis } from "../render/types";
import GenerateWorker from "./worker/generate.worker?worker";
import type { ResultPayload, WorkerRequest, WorkerResponse } from "./worker/protocol";

/**
 * Main-thread side of the generation worker: a promise API with progress, plus
 * reconstruction of the renderer's view of an analysis from the flat payload.
 */

export interface Progress {
  stage: GenerationStage;
  /** 0..1 across the whole run. */
  overall: number;
}

export interface GenerationStats {
  elapsedMs: number;
  droplets: number;
  steps: number;
  walkableFraction: number;
  maxLandHeight: number;
}

export interface GenerationResult {
  analysis: ViewAnalysis;
  stats: GenerationStats;
}

/**
 * Rebuild the view analysis from a transferred payload.
 *
 * The spawn scorer's summed-area tables are rebuilt here rather than shipped: they
 * are four more rasters, and building them is a single linear pass.
 */
function toAnalysis(payload: ResultPayload, spawnParams: SpawnParams): ViewAnalysis {
  const field = createHeightfield(payload.size, payload.cellSize);
  field.data.set(payload.height);

  const biomeField = {
    biome: payload.biome,
    treeDensity: payload.treeDensity,
    rockDensity: payload.rockDensity,
    grassDensity: payload.grassDensity,
    slope: payload.slope,
  };

  const nav = {
    walkable: payload.walkable,
    region: payload.region,
    regionSizes: payload.regionSizes,
    largestRegion: payload.largestRegion,
    walkableFraction: payload.walkableFraction,
  };

  const hydrology = {
    rivers: payload.rivers.map((r) => ({
      points: Array.from({ length: r.x.length }, (_, k) => ({
        x: r.x[k]!,
        y: r.y[k]!,
        z: r.z[k]!,
        half: r.half[k]!,
      })),
      maxCatchment: r.maxCatchment,
    })),
    lakes: payload.lakes.map((l) => ({ level: l.level, cells: l.cells })),
    moisture: payload.moisture,
    acc: payload.acc,
    isWater: payload.isWater,
    maxLandHeight: payload.maxLandHeight,
  };

  const spawnContext = buildSpawnContext(field, biomeField, nav, payload.isWater, spawnParams);

  return {
    field,
    biomeField,
    nav,
    hydrology,
    spawnContext,
    spawns: payload.spawns,
    spawnAnalysis: { ...payload.spawnAnalysis, spawns: payload.spawns },
    minHeight: payload.minHeight,
    maxHeight: payload.maxHeight,
  };
}

export class GenerationClient {
  private worker: Worker | null = null;
  /** Resolver for the request in flight; only one runs at a time. */
  private pending: {
    resolve: (r: GenerationResult) => void;
    reject: (e: Error) => void;
    spawnParams: SpawnParams;
  } | null = null;
  private onProgress: ((p: Progress) => void) | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new GenerateWorker();
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      if (message.type === "progress") {
        this.onProgress?.({ stage: message.stage, overall: message.overall });
        return;
      }
      const pending = this.pending;
      this.pending = null;
      if (!pending) return;
      if (message.type === "error") {
        pending.reject(new Error(message.message));
        return;
      }
      pending.resolve({
        analysis: toAnalysis(message.payload, pending.spawnParams),
        stats: {
          elapsedMs: message.payload.elapsedMs,
          droplets: message.payload.erosion.droplets,
          steps: message.payload.erosion.steps,
          walkableFraction: message.payload.walkableFraction,
          maxLandHeight: message.payload.maxLandHeight,
        },
      });
    };
    worker.onerror = (event) => {
      const pending = this.pending;
      this.pending = null;
      pending?.reject(new Error(event.message || "generation worker failed"));
    };
    this.worker = worker;
    return worker;
  }

  get busy(): boolean {
    return this.pending !== null;
  }

  private send(
    request: WorkerRequest,
    spawnParams: SpawnParams,
    onProgress?: (p: Progress) => void,
  ): Promise<GenerationResult> {
    if (this.pending) {
      return Promise.reject(new Error("a generation is already running"));
    }
    const worker = this.ensureWorker();
    this.onProgress = onProgress ?? null;
    return new Promise<GenerationResult>((resolve, reject) => {
      this.pending = { resolve, reject, spawnParams };
      worker.postMessage(request);
    });
  }

  /** Full run: noise, erosion, then everything derived. */
  generate(
    params: GeneratorParams,
    overrides: Overrides,
    authorSpawns: readonly { x: number; z: number }[],
    onProgress?: (p: Progress) => void,
  ): Promise<GenerationResult> {
    return this.send(
      {
        type: "generate",
        params,
        overrides: serializeOverrides(overrides),
        authorSpawns: authorSpawns.map((s) => ({ x: s.x, z: s.z })),
      },
      params.spawn,
      onProgress,
    );
  }

  /** Re-derive from the worker's cached base — no erosion. */
  analyse(
    params: GeneratorParams,
    overrides: Overrides,
    authorSpawns: readonly { x: number; z: number }[],
    onProgress?: (p: Progress) => void,
  ): Promise<GenerationResult> {
    return this.send(
      {
        type: "analyse",
        overrides: serializeOverrides(overrides),
        authorSpawns: authorSpawns.map((s) => ({ x: s.x, z: s.z })),
      },
      params.spawn,
      onProgress,
    );
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    this.pending = null;
  }
}
