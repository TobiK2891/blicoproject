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
  };
}

/** Wrap an existing context, for callers that built one directly (tests, tools). */
export function runtimeFor(ctx: SimContext, scratch?: PathScratch): SimRuntime {
  return {
    ctx,
    terrain: deriveTerrainState(ctx, []),
    scratch: scratch ?? createPathScratchFor(ctx.size),
    fog: new Map(),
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
