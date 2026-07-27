/**
 * Validation for the two zone commands, split out of `validate.ts` for the same reason the building
 * ones were: movement and pausing have nothing to say about brushing ground.
 *
 * ## A stroke paints what it legally can
 *
 * Unlike every other command here, `paintZone` is not all-or-nothing. A brush stroke crossing a
 * shoreline, or clipping the edge of an existing zone, paints the cells it may and skips the rest —
 * which is how a paint tool is expected to behave, and the alternative would be a stroke silently
 * refused in full because one of its four hundred cells landed on rock. It fails only when NOTHING
 * could be painted, which is the case worth telling the player about.
 *
 * That makes the cell filter part of the decision rather than part of the effect, so it runs here and
 * `apply` is handed the exact list. Running the ground rules again in `apply` would be both wasteful
 * and free to disagree.
 *
 * ## Merge on contact
 *
 * A stroke touching an existing zone of the same kind extends it; one landing clear of any starts a
 * new zone. Adjacency is 4-connected, tested against the derived owner map, so "touching" means what
 * it looks like on screen.
 *
 * Only ONE existing zone is ever extended — the lowest-id one touched. Absorbing several would mean
 * summing their `count`s, and since a felled tree is identified by its rank in the merged zone's
 * canonical order, that would make trees reappear and vanish across the whole merged area. Leaving
 * two same-kind zones adjacent costs nothing.
 */

import {
  MAX_ZONE_CELLS,
  MAX_ZONE_RECTS_PER_COMMAND,
  MAX_ZONE_RECT_EDGE,
  MAX_ZONES_PER_MATCH,
  MAX_ZONES_PER_SETTLEMENT,
} from "../../protocol/limits";
import { Control, type GameState, type PlayerState, type Settlement, type Zone } from "../types";
import type { SimRuntime } from "../runtime";
import { cellFreeFor, ownerOnLayer, zoneMapFor, zonesOnCell, type ZoneMap } from "../zones/overlap";
import { groundAllows, withinZoneRadius } from "../zones/validate";
import { plantedSetFor } from "../zones/planting";
import { zoneSize } from "../zones/grid";
import { ZONE_COUNT, type ZoneKindId } from "../zones/types";
import type { Command, Plan, RejectReason, ZoneRect } from "./types";

function settlementOf(state: GameState, id: number): Settlement | undefined {
  for (const settlement of state.settlements) if (settlement.id === id) return settlement;
  return undefined;
}

function coreOf(state: GameState, settlement: Settlement): { x: number; z: number } {
  for (const building of state.buildings) {
    if (building.id === settlement.coreId) return { x: building.x, z: building.z };
  }
  // A settlement always has a core — `foundSettlement` creates it in the same command. Falling back
  // to the pad keeps this total rather than throwing, and the pad is where the core stands anyway.
  return { x: settlement.pad.x, z: settlement.pad.z };
}

/**
 * Shared preamble: the settlement exists, the player owns it and is in control, and the rectangles
 * are within the bounds the protocol promises.
 *
 * Returns the reason it is not so, or null.
 */
function strokeProblem(
  state: GameState,
  runtime: SimRuntime,
  player: PlayerState | undefined,
  settlementId: number,
  rects: readonly ZoneRect[],
): RejectReason | null {
  if (!player) return "no-such-unit";
  if (player.control !== Control.Human) return "not-controlled";
  const settlement = settlementOf(state, settlementId);
  if (!settlement) return "no-such-settlement";
  if (settlement.owner !== player.slot) return "not-owner";
  if (rects.length === 0) return "no-zonable-cells";
  if (rects.length > MAX_ZONE_RECTS_PER_COMMAND) return "too-many-rects";
  for (const rect of rects) {
    if (!Number.isInteger(rect.i) || !Number.isInteger(rect.j)) return "out-of-bounds";
    if (!Number.isInteger(rect.w) || !Number.isInteger(rect.h)) return "out-of-bounds";
    if (rect.w < 1 || rect.h < 1) return "out-of-bounds";
    // Bounded BEFORE the cells are enumerated, so a hostile rect cannot ask for the work of
    // expanding a billion cells only to be refused afterwards.
    if (rect.w > MAX_ZONE_RECT_EDGE || rect.h > MAX_ZONE_RECT_EDGE) return "rect-too-large";
    const last = zoneSize(runtime.ctx) - 1;
    if (rect.i < 0 || rect.j < 0 || rect.i + rect.w > last + 1 || rect.j + rect.h > last + 1) {
      return "out-of-bounds";
    }
  }
  return null;
}

/** Every distinct cell the rectangles cover, ascending. */
function cellsOf(size: number, rects: readonly ZoneRect[]): number[] {
  const seen = new Set<number>();
  for (const rect of rects) {
    for (let j = rect.j; j < rect.j + rect.h; j++) {
      for (let i = rect.i; i < rect.i + rect.w; i++) seen.add(j * size + i);
    }
  }
  const out = [...seen];
  out.sort((a, b) => a - b);
  return out;
}

/**
 * Is any cell of `zone` 4-adjacent to, or equal to, one of `cells`?
 *
 * Asked on the zone's OWN layer. A nursery merges with a nursery and a wood with a wood; a nursery sitting
 * on top of a wood is not "touching" it in the sense that matters, because they are different zones doing
 * different things on the same ground.
 */
function touches(map: ZoneMap, size: number, zone: Zone, cells: readonly number[]): boolean {
  const last = size - 1;
  const at = (cell: number): number => ownerOnLayer(map, cell, zone.kind);
  for (const cell of cells) {
    const i = cell % size;
    const j = (cell - i) / size;
    if (at(cell) === zone.id) return true;
    if (i > 0 && at(cell - 1) === zone.id) return true;
    if (i < last && at(cell + 1) === zone.id) return true;
    if (j > 0 && at(cell - size) === zone.id) return true;
    if (j < last && at(cell + size) === zone.id) return true;
  }
  return false;
}

export function validatePaintZone(
  state: GameState,
  command: Extract<Command, { type: "paintZone" }>,
  runtime: SimRuntime,
  player: PlayerState | undefined,
): Plan {
  const bad = strokeProblem(state, runtime, player, command.settlementId, command.rects);
  if (bad) return { ok: false, reason: bad, command };
  if (!Number.isInteger(command.kind) || command.kind < 0 || command.kind >= ZONE_COUNT) {
    return { ok: false, reason: "unknown-zone-kind", command };
  }

  const kind = command.kind as ZoneKindId;
  const settlement = settlementOf(state, command.settlementId)!;
  const core = coreOf(state, settlement);
  const map = zoneMapFor(runtime.ctx, state, runtime);
  // Planted trees count as trees for the two rules that ask about them, so a plantation makes ground legal
  // to forage and illegal to plough — exactly as a natural wood does.
  const planted = plantedSetFor(state, runtime);
  // ZONE cells throughout: a rect the player brushed is in the 8 m grid, not the 16 m nav grid.
  const size = zoneSize(runtime.ctx);

  // Cheapest first: range, then ownership, then the ground rules — which are the only ones that may
  // derive a chunk of trees.
  const painted: number[] = [];
  for (const cell of cellsOf(size, command.rects)) {
    const i = cell % size;
    const j = (cell - i) / size;
    if (!withinZoneRadius(runtime.ctx, core.x, core.z, i, j)) continue;
    // Both layers, and `mayShare` decides — so a nursery may go over a wood and a wood under a nursery,
    // while two land uses still cannot both claim a cell. See `zones/types.ts` for the table.
    if (!cellFreeFor(map, cell, kind)) continue;
    if (!groundAllows(runtime.ctx, runtime.trees, kind, i, j, planted)) continue;
    painted.push(cell);
  }
  if (painted.length === 0) return { ok: false, reason: "no-zonable-cells", command };

  // Extend the lowest-id same-kind zone the stroke touches, else create one.
  let zoneIndex = -1;
  for (let index = 0; index < state.zones.length; index++) {
    const zone = state.zones[index]!;
    if (zone.settlementId !== command.settlementId || zone.kind !== kind) continue;
    if (!touches(map, size, zone, painted)) continue;
    if (zoneIndex < 0 || zone.id < state.zones[zoneIndex]!.id) zoneIndex = index;
  }

  if (zoneIndex >= 0) {
    const existing = state.zones[zoneIndex]!;
    if (existing.cells.length + painted.length > MAX_ZONE_CELLS) {
      return { ok: false, reason: "zone-full", command };
    }
  } else {
    if (painted.length > MAX_ZONE_CELLS) return { ok: false, reason: "zone-full", command };
    if (zonesIn(state, command.settlementId) >= MAX_ZONES_PER_SETTLEMENT) {
      return { ok: false, reason: "too-many-zones", command };
    }
    if (state.zones.length >= MAX_ZONES_PER_MATCH) {
      return { ok: false, reason: "too-many-zones", command };
    }
  }

  return { ok: true, command, unitIndices: [], zoneCells: painted, zoneIndex };
}

export function validateEraseZone(
  state: GameState,
  command: Extract<Command, { type: "eraseZone" }>,
  runtime: SimRuntime,
  player: PlayerState | undefined,
): Plan {
  const bad = strokeProblem(state, runtime, player, command.settlementId, command.rects);
  if (bad) return { ok: false, reason: bad, command };

  const map = zoneMapFor(runtime.ctx, state, runtime);
  // ZONE cells throughout: a rect the player brushed is in the 8 m grid, not the 16 m nav grid.
  const size = zoneSize(runtime.ctx);

  // Only cells belonging to a zone of THIS settlement. Erasing is otherwise unconditional: deleting
  // a zone is always allowed, whatever a family assigned to it is in the middle of, because the
  // alternative is a player who cannot undo a mistake.
  //
  // BOTH layers. Where a nursery sits on a wood the rubber takes both, because it has no kind of its own
  // and "clear this ground" is the only meaning it can have that a player can predict.
  const erased: number[] = [];
  for (const cell of cellsOf(size, command.rects)) {
    let mine = false;
    for (const id of zonesOnCell(map, cell)) {
      for (const zone of state.zones) {
        if (zone.id !== id) continue;
        if (zone.settlementId === command.settlementId) mine = true;
        break;
      }
    }
    if (mine) erased.push(cell);
  }
  if (erased.length === 0) return { ok: false, reason: "no-zonable-cells", command };

  return { ok: true, command, unitIndices: [], zoneCells: erased, zoneIndex: -1 };
}

function zonesIn(state: GameState, settlementId: number): number {
  let count = 0;
  for (const zone of state.zones) if (zone.settlementId === settlementId) count++;
  return count;
}

/**
 * Why a paint would be refused outright, for the client's brush cursor.
 *
 * Deliberately NOT the per-cell filter: the cursor should say "you have no settlement selected" or
 * "that is not one of the six kinds", and let the stroke itself decide which cells take. Exported so
 * the UI asks the same question the validator does, the way `placeProblem` already works for
 * buildings.
 */
export function paintProblem(
  state: GameState,
  runtime: SimRuntime,
  player: PlayerState | undefined,
  settlementId: number,
  kind: number,
): RejectReason | null {
  if (!Number.isInteger(kind) || kind < 0 || kind >= ZONE_COUNT) return "unknown-zone-kind";
  return strokeProblem(state, runtime, player, settlementId, [{ i: 0, j: 0, w: 1, h: 1 }]);
}

/** The zones of one settlement, in id order. For the panel. */
export function zonesOf(state: GameState, settlementId: number): Zone[] {
  const out: Zone[] = [];
  for (const zone of state.zones) if (zone.settlementId === settlementId) out.push(zone);
  return out;
}
