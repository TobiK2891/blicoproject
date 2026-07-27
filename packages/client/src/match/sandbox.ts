/**
 * The single-player harness the match layer is built against.
 *
 * There is no server yet, and the gameplay half cannot be seen or tested without
 * something ticking. This is that something: it takes a recipe, produces a bake, and
 * then derives the match world from **the bytes**, not from the generator's output.
 *
 * ## Why it goes the long way round
 *
 * It would be a third of the code to hand `GenerationClient`'s `ViewAnalysis`
 * straight to the renderer. That would also prove nothing. A real peer never sees a
 * generator run — it receives bytes and calls `analyseBake`. Every defect that lives
 * in quantization, in the header round trip, or in re-derivation disagreeing with the
 * original hides exactly in the step this harness insists on taking:
 *
 *     recipe → generate (worker) → createBake → encodeBake → hash
 *            → decodeBake → analyseBake → the world a match renders
 *
 * `analyseBake.test.ts` asserts the two agree; this makes it visible on screen and
 * measurable on real hardware, which the plan's "tuning is measured, not guessed"
 * rule asks for and which a Node test cannot do.
 */

import {
  analyseBake,
  buildSimContext,
  COLOR_PALETTE,
  contextFingerprint,
  createBake,
  createOverrides,
  decodeBake,
  defaultGeneratorParams,
  encodeBake,
  hashBakeBuffer,
  MAP_SIZES,
  type BakeAnalysis,
  type BakeProgress,
  type GeneratorParams,
  type MapSizeKey,
  type Overrides,
  type SimContext,
  type SimTerrain,
} from "@blico/shared";
import { GenerationClient, type Progress } from "../editor/generationClient";
import { loadAutosave } from "../editor/storage";
import type { WorldSource } from "../render/types";
import { putBake } from "../game/bakeStore";
import { rememberMap } from "../game/mapLibrary";
import { LocalMatch } from "./localMatch";
import type { MatchSetup } from "./setup";

/** Where the harness is in its startup sequence, for an honest loading screen. */
export type SandboxPhase = "generating" | "baking" | "deriving" | "ready";

export interface SandboxProgress {
  phase: SandboxPhase;
  /** 0..1 within the phase, or -1 when the phase reports no fraction. */
  fraction: number;
  /** Sub-stage name, for `match.loading.<name>`. */
  detail: string;
}

export interface SandboxMeasurements {
  generateMs: number;
  /** `createBake` + `encodeBake` + SHA-256. */
  bakeMs: number;
  /** `decodeBake` + `analyseBake` — what a joining peer pays. */
  deriveMs: number;
  bakeBytes: number;
}

export interface Sandbox {
  /** The map's identity — what a `MapRef` would carry. */
  bakeHash: string;
  /** Kept so a later milestone can hand these to a real bake store unchanged. */
  bakeBuffer: ArrayBuffer;
  params: GeneratorParams;
  /** Everything derived from the bytes. The sim reads `field`, `nav` and `spawns`. */
  analysis: BakeAnalysis;
  /** The narrow slice the renderer needs. No overlay extras. */
  world: WorldSource;
  /**
   * The simulation's static data, built through the SAME `buildSimContext` a server would
   * call. Going through the real function rather than assembling something equivalent is
   * what makes the sandbox's search graph the graph a real match would have.
   */
  simContext: SimContext;
  /** Digest a joining peer would compare against, to prove it derived the same graph. */
  contextHash: string;
  measurements: SandboxMeasurements;
}

export interface SandboxOpts {
  /**
   * Overrides the recipe's map size. The harness defaults to the autosaved recipe so
   * you play what you just authored; pass this to force a footprint for measurement.
   */
  sizeKey?: MapSizeKey;
  seed?: number;
  onProgress?: (p: SandboxProgress) => void;
}

/**
 * Recipe for the harness to run: the editor's autosave when there is one, otherwise
 * defaults. Reusing the autosave is what makes "author a map, then walk around on
 * it" a two-click loop.
 */
function pickRecipe(opts: SandboxOpts): {
  params: GeneratorParams;
  overrides: Overrides;
  authorSpawns: readonly { x: number; z: number }[];
} {
  const saved = loadAutosave();
  if (!saved) {
    const params = defaultGeneratorParams(opts.seed ?? 20260726, opts.sizeKey ?? "medium");
    return {
      params,
      overrides: createOverrides(MAP_SIZES[params.sizeKey].size),
      authorSpawns: [],
    };
  }

  const params: GeneratorParams = {
    ...saved.params,
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
    ...(opts.sizeKey !== undefined ? { sizeKey: opts.sizeKey } : {}),
  };
  // Overrides and spawns are indexed against a specific field size. If the caller
  // forced a different footprint, the saved deltas address different cells and the
  // spawns sit outside the map — so both are dropped rather than misapplied.
  const sizeChanged = params.sizeKey !== saved.params.sizeKey;
  return {
    params,
    overrides: sizeChanged ? createOverrides(MAP_SIZES[params.sizeKey].size) : saved.overrides,
    authorSpawns: sizeChanged ? [] : saved.spawns,
  };
}

/**
 * Build a playable world from scratch.
 *
 * The `GenerationClient` worker is reused verbatim — the editor's single-flight
 * promise, progress reporting and transferable payload all apply unchanged, and the
 * erosion pass must not run on the main thread.
 */
export async function buildSandbox(opts: SandboxOpts = {}): Promise<Sandbox> {
  const report = opts.onProgress;
  const { params, overrides, authorSpawns } = pickRecipe(opts);

  const client = new GenerationClient();
  let generated;
  const tGen = performance.now();
  try {
    generated = await client.generate(params, overrides, authorSpawns, (p: Progress) =>
      report?.({ phase: "generating", fraction: p.overall, detail: p.stage }),
    );
  } finally {
    // One-shot: the harness never re-generates, and a live worker holds the whole
    // eroded base (4.2 MB on the large map).
    client.dispose();
  }
  const generateMs = performance.now() - tGen;

  report?.({ phase: "baking", fraction: -1, detail: "bake" });
  const tBake = performance.now();
  const bake = createBake(
    generated.analysis.field,
    params,
    generated.analysis.spawns.map((s) => ({ x: s.x, z: s.z })),
    overrides,
  );
  const bakeBuffer = encodeBake(bake);
  const bakeHash = await hashBakeBuffer(bakeBuffer);
  const bakeMs = performance.now() - tBake;

  // From here on, pretend the generator never happened. This is a peer's view.
  const tDerive = performance.now();
  const decoded = decodeBake(bakeBuffer);
  const analysis = analyseBake(decoded, {}, (p: BakeProgress) =>
    report?.({ phase: "deriving", fraction: p.overall, detail: p.stage }),
  );
  const deriveMs = performance.now() - tDerive;

  if (!analysis.biomeField) {
    // Only reachable by passing `forSim`, which this harness never does — but the
    // renderer cannot work without it, so fail loudly rather than at the first draw.
    throw new Error("sandbox: analyseBake returned no biome field");
  }

  const simTerrain: SimTerrain = {
    size: analysis.size,
    cellSize: analysis.cellSize,
    seed: analysis.seed,
    field: analysis.field,
    walkable: analysis.nav.walkable,
    isWater: analysis.hydrology.isWater,
    spawns: analysis.spawns,
  };
  const simContext = buildSimContext(simTerrain, bakeHash);

  report?.({ phase: "ready", fraction: 1, detail: "ready" });
  return {
    bakeHash,
    bakeBuffer,
    params,
    analysis,
    simContext,
    contextHash: contextFingerprint(simContext),
    world: {
      field: analysis.field,
      biomeField: analysis.biomeField,
      // `HydrologyResult` already satisfies `WorldHydrology` structurally; naming the
      // four fields keeps the renderer's contract visible at the seam instead of
      // leaking `filled`, `dir`, `acc` and friends into it.
      hydrology: {
        rivers: analysis.hydrology.rivers,
        lakes: analysis.hydrology.lakes,
        isWater: analysis.hydrology.isWater,
        maxLandHeight: analysis.hydrology.maxLandHeight,
      },
    },
    measurements: { generateMs, bakeMs, deriveMs, bakeBytes: bakeBuffer.byteLength },
  };
}

/**
 * The sandbox as a `MatchSetup`, so the canvas takes the same object either way.
 *
 * One player per spawn, all locally controlled: slot 0 is "me" and the rest exist so unit colours and
 * separation are exercised rather than merely theoretical. Also caches and indexes the bytes, which
 * makes a sandbox map hostable in a lobby afterwards — the same two calls the editor's bake makes.
 */
export async function sandboxSetup(opts: SandboxOpts = {}): Promise<MatchSetup> {
  const built = await buildSandbox(opts);
  await putBake(built.bakeHash, built.bakeBuffer);
  rememberMap({
    bakeHash: built.bakeHash,
    name: `sandbox ${built.params.seed}`,
    size: built.analysis.size,
    bytes: built.bakeBuffer.byteLength,
  });

  const driver = new LocalMatch(
    built.simContext,
    built.analysis.spawns.map((_, index) => ({ slot: index, spawnIndex: index })),
  );
  return {
    bakeHash: built.bakeHash,
    analysis: built.analysis,
    world: built.world,
    driver,
    players: built.analysis.spawns.map((_, index) => ({
      slot: index,
      name: `P${index + 1}`,
      color: COLOR_PALETTE[index % COLOR_PALETTE.length]!,
      spawnIndex: index,
    })),
    render: {
      seed: built.params.seed,
      riverDensity: built.params.hydrology.riverDensity,
      rockSlope: built.params.biome.rockSlope,
    },
    code: null,
    measurements: built.measurements,
    dispose: () => {},
  };
}
