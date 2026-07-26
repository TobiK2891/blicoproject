/**
 * Static per-match data, derived once from the bake and never mutated.
 *
 * ## `SimTerrain` is a narrow input type on purpose
 *
 * `analyseBake` produces far more than a match needs: `filled`, `depth`, `dir`, `acc`,
 * `moisture`, `lakeCellOf`, the river and lake geometry, the biome and density fields.
 * Those are renderer and editor concerns. Held here they would be ~28 MB per large
 * match of memory the simulation never reads.
 *
 * More importantly, a narrow input makes it IMPOSSIBLE for the optional biome pass to
 * influence the search graph. Server and client both build `SimTerrain` and both call
 * the same `buildSimContext`, because a one-node difference in `pathGrid` is an instant
 * desync.
 *
 * ## What is not here, and why
 *
 * The FINE `nav.region` is dropped. Reachability must be answered on the graph the A*
 * actually searches, and a "connected on the 16 m raster" answer can contradict a 32 m
 * search — a one-cell isthmus is connected there and absent here. `pathGrid.region` is
 * the sim's only region labelling, so the UI cannot promise a walk the pathfinder will
 * refuse.
 *
 * Path scratch is not here either: it is per-PROCESS, not per-match (see `path/`), which
 * is what keeps fifty concurrent matches affordable.
 */

import { extentOf, type Heightfield } from "../terrain/field";
import { buildPathGrid, type PathGrid } from "./path/grid";

/** A spawn point in world metres. */
export interface SpawnPoint {
  x: number;
  z: number;
}

/** Everything `buildSimContext` is allowed to see. */
export interface SimTerrain {
  size: number;
  cellSize: number;
  seed: number;
  field: Heightfield;
  /** `NavField.walkable` — one byte per heightfield vertex. */
  walkable: Uint8Array;
  /**
   * 1 where the cell is sea, lake or river channel.
   *
   * Needed because a build pad changes elevation but must never turn water into walkable
   * ground: a blend skirt reaching over a river would raise it above sea level, and without
   * this mask a unit could then walk on it. Hydrology is a pure function of the BAKED
   * heightfield (ADR 0014) and is deliberately not re-run for a pad, so the water map has to
   * be carried rather than re-derived.
   */
  isWater: Uint8Array;
  spawns: readonly SpawnPoint[];
}

export interface SimContext {
  /** The map's identity. Every peer must agree on it (ADR 0005). */
  readonly bakeHash: string;
  readonly size: number;
  readonly cellSize: number;
  readonly seed: number;
  readonly extent: number;
  /** Elevation truth. Build pads are the only thing that changes it (ADR 0010). */
  readonly field: Heightfield;
  /**
   * Fine 16 m mask as the BAKE gives it — what line-of-sight and string pulling read when
   * nothing has been built. Once pads exist, `deriveTerrainState` produces the effective mask
   * and this stays the unmodified baseline it is derived from.
   */
  readonly walkable: Uint8Array;
  /** Water map, for the pad rule. See `SimTerrain.isWater`. */
  readonly isWater: Uint8Array;
  /** Coarse 32 m search graph over `walkable`, and the sim's only reachability answer. */
  readonly pathGrid: PathGrid;
  readonly spawns: readonly SpawnPoint[];
}

export function buildSimContext(terrain: SimTerrain, bakeHash: string): SimContext {
  return {
    bakeHash,
    size: terrain.size,
    cellSize: terrain.cellSize,
    seed: terrain.seed,
    extent: extentOf(terrain.field),
    field: terrain.field,
    walkable: terrain.walkable,
    isWater: terrain.isWater,
    pathGrid: buildPathGrid(terrain.walkable, terrain.size),
    spawns: terrain.spawns.map((s) => ({ x: s.x, z: s.z })),
  };
}

/**
 * A short digest of everything in the context that could differ between peers.
 *
 * This is worth more than comparing bake hashes. The bake hash proves two peers hold
 * the same BYTES; this proves they derived the same walkability from them — the one
 * assumption ADR 0004 states and nothing currently tests, since `analyseBake` has never
 * been run on two different browser engines side by side.
 *
 * Exchanged during the join handshake, so a violation is a clean refusal at tick 0
 * rather than a mystery desync a hundred ticks in.
 *
 * FNV-1a over the coarse graph rather than the fine mask: the coarse graph is what
 * movement decisions are made on, it is 4× smaller, and it is derived FROM the fine
 * mask — so any fine-mask difference that matters shows up here anyway.
 */
export function contextFingerprint(ctx: SimContext): string {
  let hash = 0x811c9dc5;
  const mix = (value: number) => {
    hash ^= value & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  };
  const mixInt = (value: number) => {
    mix(value);
    mix(value >>> 8);
    mix(value >>> 16);
    mix(value >>> 24);
  };

  mixInt(ctx.size);
  mixInt(ctx.cellSize);
  mixInt(ctx.seed);
  const grid = ctx.pathGrid;
  mixInt(grid.size);
  mixInt(grid.cell);
  for (let k = 0; k < grid.walkable.length; k++) mix(grid.walkable[k]!);
  // Region COUNT, not the labels: labels depend only on sweep order, which is fixed, so
  // hashing them adds nothing — but a differing count means the graph really differs.
  mixInt(grid.regionSizes.length);
  for (const s of ctx.spawns) {
    // Quantized to millimetres, matching the checksum's convention, so a spawn that
    // round-trips through JSON cannot flip the digest.
    mixInt(Math.round(s.x * 1024));
    mixInt(Math.round(s.z * 1024));
  }

  return (hash >>> 0).toString(16).padStart(8, "0");
}
