/**
 * Everything one running match needs besides its `GameState`.
 *
 * Bundled rather than passed as four arguments for one reason that matters: `terrain` is
 * DERIVED from `state.settlements`, and a caller holding a stale copy would desync silently —
 * one peer pathing over a levelled saddle the other still thinks is a cliff. `step` compares
 * the pad count on entry and rebuilds if they disagree, so staleness cannot survive a tick.
 * That check costs one integer comparison per tick and removes the whole failure class.
 *
 * The scratch lives here too, but with a different lifetime: it is per-PROCESS, not per-match.
 * `findPath` is synchronous and single-threaded so two searches never overlap, and sizing it
 * for the largest map is ~6 MB once against 6 MB × 50 matches if it were per-match.
 */

import { buildSimContext, type SimContext, type SimTerrain } from "./context";
import type { PlayerFog } from "./fog";
import { createPathScratchFor, type PathScratch } from "./path/astar";
import { deriveTerrainState, type TerrainState } from "./terrainState";
import { createTreeIndex, type TreeIndex } from "./zones/trees";
import type { ZoneMap } from "./zones/overlap";
import type { GameState } from "./types";

export interface SimRuntime {
  readonly ctx: SimContext;
  /** Effective walkability and search graph, kept in step with `state.settlements`. */
  terrain: TerrainState;
  readonly scratch: PathScratch;
  /**
   * Per-player live visibility, keyed by slot. Derived, never serialized.
   *
   * Lives on the runtime rather than in the state for the same reason the terrain does: it is a
   * pure function of things already checksummed, and keeping it out is what lets the vision
   * algorithm change without a snapshot migration.
   */
  readonly fog: Map<number, PlayerFog>;
  /**
   * Canonical trees, derived lazily per chunk and kept for the life of the match.
   *
   * Derived, so it belongs here and not in the state (invariant 5). Held rather than rebuilt because a
   * chunk's trees never change — `treeDensity` is part of the immutable context — so the only cost is
   * the first question asked about each chunk.
   */
  readonly trees: TreeIndex;
  /**
   * Which zone owns which cell. Rebuilt when `state.zones` is replaced; see `zones/overlap.ts`.
   *
   * Mutable and nullable because it is a cache: null means "nothing has asked yet", which on a match
   * with no zones is the state it stays in forever.
   */
  zoneMap: ZoneMap | null;
  /**
   * The planted cells as a set, cached against the array it was built from.
   *
   * Same arrangement and same reason as `zoneMap`: `treeWithin` asks "is this cell planted" once per cell
   * of a neighbourhood, and a linear scan per question would put a brush stroke into the tens of
   * milliseconds. Null until something asks, which on a match with no forester is forever.
   */
  plantedSet: { readonly cells: ReadonlySet<number>; readonly builtFrom: readonly number[] } | null;
  /** The felled tree keys as a set, cached the same way and for the same reason. */
  felledSet: { readonly keys: ReadonlySet<number>; readonly builtFrom: readonly number[] } | null;
}

/** Build a runtime for a match. `scratch` may be shared across matches in one process. */
export function createRuntime(
  terrain: SimTerrain,
  bakeHash: string,
  scratch?: PathScratch,
): SimRuntime {
  const ctx = buildSimContext(terrain, bakeHash);
  return {
    ctx,
    terrain: deriveTerrainState(ctx, []),
    scratch: scratch ?? createPathScratchFor(terrain.size),
    fog: new Map(),
    trees: createTreeIndex(ctx),
    zoneMap: null,
    plantedSet: null,
    felledSet: null,
  };
}

/** Wrap an existing context, for callers that built one directly (tests, tools). */
export function runtimeFor(ctx: SimContext, scratch?: PathScratch): SimRuntime {
  return {
    ctx,
    terrain: deriveTerrainState(ctx, []),
    scratch: scratch ?? createPathScratchFor(ctx.size),
    fog: new Map(),
    trees: createTreeIndex(ctx),
    zoneMap: null,
    plantedSet: null,
    felledSet: null,
  };
}

/**
 * Bring `runtime.terrain` in line with the state's settlements, rebuilding if needed.
 *
 * Called at the top of every `step`. Also call it after adopting a snapshot: a rejoining peer
 * restores settlements and must derive the same walkability from them before its first tick.
 */
export function syncTerrain(runtime: SimRuntime, state: GameState): void {
  if (runtime.terrain.padCount === state.settlements.length) return;
  runtime.terrain = deriveTerrainState(
    runtime.ctx,
    state.settlements.map((s) => s.pad),
  );
}
