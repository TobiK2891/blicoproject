/**
 * A field is worked in parcels, one farmer to each.
 *
 * ## Why a field had to be cut up at all
 *
 * A field used to carry one `stage` and one `stageTicks` for the whole painted area, and that made a
 * second farmer on it worse than useless. The first one sowed, the field became `Sown`, and the second
 * arrived to find nothing to do and stalled `Ripening`; when it ripened they raced, one reaped, and the
 * other sowed again. Two farmers produced what one produced. `CELLS_PER_WORKER[Agriculture]` was 0 with
 * the stated justification that "a field is bounded by its own ripening clock" — which was true, and was
 * the problem: the clock bounded the FIELD, so painting more ground bought nothing.
 *
 * So a field holds several parcels, each with its own crop, and one farmer works one parcel. Painting
 * more ground now buys more grain, which is what every other zone kind already did.
 *
 * ## Strips in the zone's own cell order
 *
 * Parcel `p` owns `cells[p * PARCEL_CELLS …]`. Three geometries were considered and this is the only one
 * that gives every farmer the fifty cells the rule promises:
 *
 * - **World-anchored blocks** (a 7×7 square of zone cells) never shift when a field is repainted, which is
 *   the property ADR 0028 fought for. But a small or ragged field straddling a block boundary comes out as
 *   slivers: a 60-cell disc across two blocks would support two farmers on thirty cells each.
 * - **One zone per parcel** was very nearly free — `MAX_ZONES_PER_SETTLEMENT` is raisable, it is only a
 *   divisor for a derived wire bound — and fails on a rule one layer away: a stroke that touches an
 *   existing zone of the same kind EXTENDS it (ADR 0030), so two adjacent fields cannot be painted at all.
 *   A player would have to leave a deliberate gap between every strip.
 * - **Strips** shift when the field is repainted, and that is the price paid here. It is bounded (a
 *   boundary can move by at most `PARCEL_CELLS - 1` cells), it happens only on a paint and never while
 *   anybody is working, and what moves is which cells carry a crop rather than which trees exist.
 *
 * The cell list is ascending, so a strip is a run of scanline order — a few full rows on a compact field,
 * a long ribbon on a very wide one. Both read as farmland.
 *
 * ## `max(1, floor)`, and the last parcel keeps the remainder
 *
 * The parcel count IS the worker cap, so it has to be a floor: with a ceiling, 60 cells would be two
 * parcels and two farmers — thirty cells each, against the fifty the rule states. `max(1, …)` is what
 * keeps a small field workable at all rather than supporting nobody.
 *
 * This is deliberately NOT ADR 0030's density argument, which it contradicts. That rule is about area
 * replenishing a stock nothing models, and a 99-cell foraging zone genuinely should support nobody. A
 * field's ground is not a stock: every cell of it grows grain, and a 30-cell field that no farmer could
 * work would be painted ground with no purpose. See ADR 0034.
 *
 * ## The crop is a deadline, not a countdown
 *
 * One integer per parcel: the world tick it comes ripe on, `0` for bare earth. `FieldStage` survives as a
 * DERIVED label (`stageOf`) rather than as stored state, and `advanceFields` — a pass that decremented one
 * counter per sown field every tick — is gone entirely.
 *
 * That is ADR 0033's argument applied a second time. A countdown is a write per parcel per tick, and worse,
 * it REPLACES `state.zones` every tick — which is the array whose identity `zoneMapFor` compares to decide
 * whether its 16 MB owner map is stale. A stamp is written once and never touched.
 *
 * The clock is `GameState.grownTicks`, not `tick`, because `tick` advances through a pause (see
 * `step/step.ts`) and a crop that ripened while the world was stopped would be a pause that only stopped
 * some things.
 */

import { MAX_PARCELS_PER_ZONE, PARCEL_CELLS } from "../../protocol/limits";
import { RIPEN_TICKS } from "../config";
import type { Zone } from "../types";
import { FieldStage, growsCrop, type FieldStageId, type ZoneKindId } from "./types";

export { PARCEL_CELLS };

/**
 * The `ripeAt` every zone that grows nothing carries.
 *
 * One frozen instance rather than a fresh `[]` per zone, the same reasoning `EMPTY_PATH` gives: five of the
 * six kinds never grow anything, and a match with no fields at all should allocate nothing for crops. Kept
 * non-optional so the checksum and the snapshot have one shape to handle rather than two.
 */
export const NO_PARCELS: readonly number[] = Object.freeze([]);

/** Bare earth. Named because `0` as a tick would read as "ripe at the start of the match". */
export const UNSOWN = 0;

/** How many parcels a field of this many cells holds. Never zero for a non-empty field. */
export function parcelCount(cells: number): number {
  if (cells <= 0) return 0;
  const whole = Math.floor(cells / PARCEL_CELLS);
  return whole > 1 ? whole : 1;
}

/**
 * The parcel a cell belongs to, or **-1** when the cell is not in the zone.
 *
 * -1 rather than 0, and every caller has to look: read as an index it would silently sow parcel 0, which is
 * invariant 15's failure mode — a wrong number rather than a crash, so nothing reports it.
 *
 * Binary search, because `cells` is ascending by construction and a farmer asks this every cycle.
 */
export function parcelOfCell(cells: readonly number[], cell: number): number {
  let lo = 0;
  let hi = cells.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const at = cells[mid]!;
    if (at === cell) {
      const p = Math.floor(mid / PARCEL_CELLS);
      const last = parcelCount(cells.length) - 1;
      return p < last ? p : last;
    }
    if (at < cell) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** The cells of one parcel. The last parcel runs to the end of the list. */
export function parcelCells(cells: readonly number[], parcel: number): number[] {
  const count = parcelCount(cells.length);
  if (parcel < 0 || parcel >= count) return [];
  const start = parcel * PARCEL_CELLS;
  const end = parcel === count - 1 ? cells.length : start + PARCEL_CELLS;
  return cells.slice(start, end);
}

/**
 * What is growing in one parcel.
 *
 * The ONE place an out-of-range parcel is interpreted, and it answers `Unsown` — so a caller that lost
 * track of the count reads bare earth rather than reaching past the array.
 */
export function stageOf(zone: Zone, parcel: number, now: number): FieldStageId {
  const ripeAt = zone.ripeAt[parcel] ?? UNSOWN;
  if (ripeAt === UNSOWN) return FieldStage.Unsown;
  return now >= ripeAt ? FieldStage.Ripe : FieldStage.Sown;
}

/** Ticks until this parcel is ripe, or 0 if it is bare or already ripe. For the panel only. */
export function ticksToRipe(zone: Zone, parcel: number, now: number): number {
  const ripeAt = zone.ripeAt[parcel] ?? UNSOWN;
  if (ripeAt === UNSOWN || now >= ripeAt) return 0;
  return ripeAt - now;
}

/** Set one parcel growing. Returns a NEW zone; the caller hands it to `writeZone`. */
export function sowParcel(zone: Zone, parcel: number, now: number): Zone {
  return withParcel(zone, parcel, now + RIPEN_TICKS);
}

/** Take one parcel's crop off, leaving bare earth ready to be sown again. */
export function reapParcel(zone: Zone, parcel: number): Zone {
  return withParcel(zone, parcel, UNSOWN);
}

function withParcel(zone: Zone, parcel: number, value: number): Zone {
  const count = parcelCount(zone.cells.length);
  if (parcel < 0 || parcel >= count) return zone;
  const ripeAt = fitParcels(zone.kind, zone.cells.length, zone.ripeAt).slice();
  ripeAt[parcel] = value;
  return { ...zone, ripeAt };
}

/**
 * `ripeAt` re-fitted to a cell count.
 *
 * The whole of the re-alignment, and it is called from exactly three places — the paint, the erase and the
 * snapshot decoder — because those are the three ways a cell count can change under an array.
 *
 * Entries are kept **by index**: parcel 0 stays parcel 0 whatever happens to the cells inside it. New
 * parcels arrive bare and a shrunk field drops its tail. That is what makes extending a field leave the
 * strips a player is already watching alone, rather than resetting the crop they are waiting on.
 *
 * On the way in from the wire this is what makes the array length DATA to reconcile rather than a length to
 * trust: a payload claiming ninety-six parcels for a three-cell zone comes out as one.
 */
export function fitParcels(
  kind: ZoneKindId,
  cells: number,
  ripeAt: readonly number[],
): readonly number[] {
  if (!growsCrop(kind)) return NO_PARCELS;
  const want = parcelCount(cells);
  if (want === 0) return NO_PARCELS;
  if (ripeAt.length === want) return ripeAt;
  const out: number[] = [];
  for (let p = 0; p < want; p++) out.push(ripeAt[p] ?? UNSOWN);
  return out;
}

/** How many of a field's parcels are bare, growing and ripe. The panel's one line about a field. */
export function cropTally(
  zone: Zone,
  now: number,
): { bare: number; growing: number; ripe: number } {
  let bare = 0;
  let growing = 0;
  let ripe = 0;
  for (let p = 0; p < parcelCount(zone.cells.length); p++) {
    const stage = stageOf(zone, p, now);
    if (stage === FieldStage.Ripe) ripe++;
    else if (stage === FieldStage.Sown) growing++;
    else bare++;
  }
  return { bare, growing, ripe };
}

/** The bound the wire enforces, re-exported so the schema and the sim name the same constant. */
export { MAX_PARCELS_PER_ZONE };
