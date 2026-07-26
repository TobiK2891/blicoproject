/**
 * Per-tick vision stamping.
 *
 * ## Nothing happens when nothing moved
 *
 * Vision quantizes to raster cells, so a unit that has not crossed a cell boundary reveals exactly
 * what it revealed last tick. Detecting that first is what makes the common case — everyone
 * standing still, or walking within one 16 m cell — cost a handful of comparisons instead of a full
 * restamp.
 *
 * It is also what makes copy-on-write correct rather than approximate. `step` shallow-clones the
 * player array, but the explored bitset inside each player is shared with the previous state; a
 * naive stamp would mutate history. Cloning only when the source set has actually moved means an
 * idle match allocates nothing, and a moving one clones 131 KB (largest map) for the one player
 * whose units moved rather than for all eight.
 *
 * ## Settlements see too
 *
 * A settlement is a vision source with its own smaller radius. Without that, the fog would close
 * back over a founded settlement the moment its settlers walked away, which reads as the building
 * having been forgotten.
 *
 * The predecessor's fog was revealed by explorer SHIPS only — troops, sea routes and a discovery
 * toast all bypassed it. Here the source list is built from the state by one function, so a unit
 * type or a structure cannot be left out by omission.
 */

import {
  createVisionField,
  recomputeVision,
  cloneExploredMask,
  type CellRect,
  type VisionField,
  type VisionSource,
} from "../terrain/visibility";
import { SETTLEMENT_SIGHT } from "./config";
import type { SimRuntime } from "./runtime";
import type { GameConfig, GameState } from "./types";

/** Per-player derived fog. Never serialized — rebuilt from `explored` plus positions. */
export interface PlayerFog {
  vision: VisionField;
  /**
   * Raster cell index of every source at the last stamp, in a fixed order.
   *
   * The change detector. Null forces a stamp, which is what a fresh match or a just-adopted
   * snapshot wants.
   */
  lastKeys: Int32Array | null;
  /** Cells whose visibility changed at the last stamp, for the renderer's texture upload. */
  dirty: CellRect | null;
}

/** Collect one player's vision sources. Order is fixed: units by id, then settlements by id. */
function sourcesFor(state: GameState, config: GameConfig, slot: number): VisionSource[] {
  const out: VisionSource[] = [];
  for (const unit of state.units) {
    if (unit.owner !== slot) continue;
    out.push({ x: unit.x, z: unit.z, radius: config.stats[unit.kind].sight });
  }
  for (const settlement of state.settlements) {
    if (settlement.owner !== slot) continue;
    out.push({ x: settlement.pad.x, z: settlement.pad.z, radius: SETTLEMENT_SIGHT });
  }
  return out;
}

/** Cell index of a source, which is the granularity vision actually has. */
function keyOf(source: VisionSource, cellSize: number, size: number): number {
  const i = Math.round(source.x / cellSize);
  const j = Math.round(source.z / cellSize);
  return j * size + i;
}

function sameKeys(previous: Int32Array | null, next: Int32Array): boolean {
  if (!previous || previous.length !== next.length) return false;
  for (let k = 0; k < next.length; k++) if (previous[k] !== next[k]) return false;
  return true;
}

/**
 * Stamp vision for every player, cloning explored masks only where something changed.
 *
 * Mutates `state.players` — which `step` has already shallow-cloned — and `runtime.fog`.
 */
export function stampVision(state: GameState, runtime: SimRuntime, config: GameConfig): void {
  const { field, size } = runtime.ctx;
  const cellSize = field.cellSize;

  for (let index = 0; index < state.players.length; index++) {
    const player = state.players[index]!;
    let fog = runtime.fog.get(player.slot);
    if (!fog) {
      fog = { vision: createVisionField(size), lastKeys: null, dirty: null };
      runtime.fog.set(player.slot, fog);
    }

    const sources = sourcesFor(state, config, player.slot);
    const keys = new Int32Array(sources.length);
    for (let k = 0; k < sources.length; k++) keys[k] = keyOf(sources[k]!, cellSize, size);

    if (sameKeys(fog.lastKeys, keys)) {
      // Identical source cells: last tick's stamp is still exactly right. Nothing to clear,
      // nothing to upload, nothing to clone.
      fog.dirty = null;
      continue;
    }

    // Copy-on-write, here and only here: the mask is shared with the previous state until a stamp
    // can actually change it.
    const explored = cloneExploredMask(player.explored);
    const result = recomputeVision(fog.vision, explored, field, sources, {
      flat: config.flatVision === true,
    });
    fog.lastKeys = keys;
    fog.dirty = result.dirty;
    // Only replace the player if a bit actually flipped. Moving into already-explored ground is the
    // common case late in a match, and it must not churn the checksum's input.
    if (result.newlyExplored > 0) {
      state.players[index] = { ...player, explored };
    }
  }
}

/**
 * Reset the change detectors, forcing a full restamp on the next tick.
 *
 * Needed after adopting a snapshot: `explored` comes back from the wire but `vision` is empty, and
 * without this a peer whose units happen not to move would render no live visibility at all.
 */
export function invalidateFog(runtime: SimRuntime): void {
  for (const fog of runtime.fog.values()) {
    fog.lastKeys = null;
    fog.vision.lastRect = null;
    fog.vision.cells.fill(0);
    fog.dirty = null;
  }
}
