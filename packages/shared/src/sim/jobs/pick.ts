/**
 * Which cell of a zone a family stands in.
 *
 * Split out of `assign.ts`, which was 353 lines and about to pass the no-god-files rule when a field's
 * parcels arrived. The two halves divide cleanly: `assign.ts` answers "how long is the walk and where does
 * the output go", this answers "where exactly does the worker stand".
 *
 * ## Two workers on one zone stand in different places
 *
 * Every family used to get the single cell nearest its store, so a wood with four lumberjacks had four
 * figures inside each other. `taken` is the cells this zone's OTHER families hold, and it is skipped —
 * except when a zone genuinely has fewer cells than workers, where sharing beats stalling. A three-cell
 * wood with four lumberjacks should still produce, and refusing would be a rule the player cannot see.
 *
 * ## A field is the one kind where the exclusion is not about standing room
 *
 * On a field the unit of work is a PARCEL, not a cell: a farmer sows fifty cells and reaps them, so two
 * farmers in one parcel would sow the same ground twice. `takenParcels` is therefore keyed by parcel index
 * where `takenCells` is keyed by cell index — two structures with deliberately different keys, which is
 * exactly the pair invariant 15 warns about. Never let one identifier hold either.
 */

import { JobKind } from "../econ/goods";
import type { SimContext } from "../context";
import type { GameState, Zone } from "../types";
import { zoneCellSize, zoneSize } from "../zones/grid";
import { parcelCount, parcelOfCell } from "../zones/parcels";

/**
 * The cell of `zone` a family should work, or -1 for an empty zone.
 *
 * Nearest to the store, so the carry is as short as the zone allows, with ties broken by the lower
 * cell index. The tie-break is not cosmetic: without it the answer would depend on the order `cells`
 * happens to be in, which is stable but not obviously so — and "obviously so" is the standard for
 * anything two peers compute separately.
 */
export function pickWorkCell(
  ctx: SimContext,
  zone: Zone,
  taken: ReadonlySet<number>,
  toX: number,
  toZ: number,
): number {
  const free = nearestCell(ctx, freeCells(zone, taken), toX, toZ);
  return free >= 0 ? free : nearestCell(ctx, zone.cells, toX, toZ);
}

/**
 * The cell of a FIELD a farmer should work: the nearest one inside a parcel nobody else holds.
 *
 * Not simply the nearest free cell, and that is the whole difference. Nearest-free would put a second
 * farmer in the first farmer's parcel as soon as its fifty cells had a gap, and the two would then take
 * turns sowing ground the other had just sown — the same "two farmers produce what one produces" this
 * design exists to end.
 *
 * Falls back to `pickWorkCell` when every parcel is held, on the same "sharing beats stalling" grounds the
 * cell-level rule uses: the assignment is already refused by `crowdingOf` in the normal case, and the
 * fallback is for the repaint that shrinks a field under workers who are already on it.
 */
export function pickFarmCell(
  ctx: SimContext,
  zone: Zone,
  taken: ReadonlySet<number>,
  heldParcels: ReadonlySet<number>,
  toX: number,
  toZ: number,
): number {
  const open: number[] = [];
  for (const cell of zone.cells) {
    if (taken.has(cell)) continue;
    if (heldParcels.has(parcelOfCell(zone.cells, cell))) continue;
    open.push(cell);
  }
  const free = nearestCell(ctx, open, toX, toZ);
  return free >= 0 ? free : pickWorkCell(ctx, zone, taken, toX, toZ);
}

/** The cells of `zone` that nobody else is working. */
export function freeCells(zone: Zone, taken: ReadonlySet<number>): number[] {
  const out: number[] = [];
  for (const cell of zone.cells) if (!taken.has(cell)) out.push(cell);
  return out;
}

/**
 * The work CELLS this zone's families occupy, excluding `exceptId`.
 *
 * Excluding the family being placed, so re-issuing its own job does not make it avoid itself.
 */
export function takenCells(
  state: GameState,
  zoneId: number,
  exceptId: number,
): ReadonlySet<number> {
  const out = new Set<number>();
  for (const family of state.families) {
    if (family.zoneId !== zoneId || family.id === exceptId) continue;
    if (family.job === JobKind.None) continue;
    out.add(family.workCell);
  }
  return out;
}

/**
 * The PARCELS of a field its families occupy, mapped to the lowest family id holding each.
 *
 * The id matters, and it is the tie-break that keeps a repaint from oscillating. When two farmers end up in
 * one parcel — which a repaint can do, since strips are cut from the cell list — the LOWER id keeps it and
 * the other moves. Both deciding to move would swap them every cycle for ever.
 *
 * A parcel index, never a cell index. See this module's header.
 */
export function takenParcels(
  state: GameState,
  zone: Zone,
  exceptId: number,
): ReadonlyMap<number, number> {
  const out = new Map<number, number>();
  const count = parcelCount(zone.cells.length);
  for (const family of state.families) {
    if (family.zoneId !== zone.id || family.id === exceptId) continue;
    if (family.job === JobKind.None) continue;
    const parcel = parcelOfCell(zone.cells, family.workCell);
    if (parcel < 0 || parcel >= count) continue;
    const holder = out.get(parcel);
    if (holder === undefined || family.id < holder) out.set(parcel, family.id);
  }
  return out;
}

/**
 * The cell of `zone` a forester should plant next, or -1 when every cell is taken.
 *
 * The nearest cell that has NO tree in it yet, so a plantation grows outward from the side closest to the
 * settlement — which is both what a person would do and deterministic, where hashing a free cell would
 * need an ordinal into a list whose length changes.
 *
 * Re-asked every cycle, unlike `pickWorkCell`, because the answer moves: the cell planted last cycle is no
 * longer free. That is the one job whose work cell is not fixed at assignment.
 */
export function pickPlantingCell(
  ctx: SimContext,
  zone: Zone,
  planted: ReadonlySet<number>,
  /** Cells another forester on this zone is already walking to, so two never aim at the same hole. */
  taken: ReadonlySet<number>,
  toX: number,
  toZ: number,
): number {
  const open: number[] = [];
  for (const cell of zone.cells) {
    if (planted.has(cell) || taken.has(cell)) continue;
    open.push(cell);
  }
  return nearestCell(ctx, open, toX, toZ);
}

/** Nearest of `cells` to a point, ties broken by the lower cell index. */
export function nearestCell(
  ctx: SimContext,
  cells: readonly number[],
  toX: number,
  toZ: number,
): number {
  // A zone's cells are ZONE cells (8 m). Taking the context rather than a size and a cell size means a
  // caller cannot pass the nav grid's numbers by mistake, which is exactly the error that would put
  // every worker at a quarter of its intended distance from the store.
  const span = zoneSize(ctx);
  const step = zoneCellSize(ctx);
  let best = -1;
  let bestDistance = 0;
  for (const cell of cells) {
    const i = cell % span;
    const j = (cell - i) / span;
    const dx = i * step - toX;
    const dz = j * step - toZ;
    const distance = dx * dx + dz * dz;
    if (best >= 0 && distance >= bestDistance) continue;
    best = cell;
    bestDistance = distance;
  }
  return best;
}
