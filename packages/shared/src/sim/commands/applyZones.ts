/**
 * Applying the two zone commands. Total: every decision was made in `zones.ts`.
 *
 * ## `state.zones` is always REPLACED, never mutated
 *
 * That is not stylistic. The derived owner map detects staleness by comparing the array reference it
 * was built from (`zones/overlap.ts`), so mutating a zone in place would leave a map that silently
 * disagrees with the state — one peer allowing a paint another refuses, which is a desync that would
 * present as a UI bug. The same copy-on-write discipline `buildings` and `families` already follow,
 * here with a second reason to hold to it.
 */

import { mergeCells, removeCells } from "../zones/overlap";
import { fitParcels, NO_PARCELS } from "../zones/parcels";
import type { ZoneKindId } from "../zones/types";
import type { GameState, Zone } from "../types";
import type { Command, Plan } from "./types";

export function applyPaintZone(state: GameState, plan: Plan & { ok: true }): void {
  const command = plan.command as Extract<Command, { type: "paintZone" }>;
  const cells = plan.zoneCells ?? [];
  if (cells.length === 0) return;

  const zones = state.zones.slice();
  const index = plan.zoneIndex ?? -1;
  if (index >= 0) {
    const existing = zones[index]!;
    const merged = mergeCells(existing.cells, cells);
    // A wider field holds more parcels, and the new ones arrive bare. Entries are kept BY INDEX, so the
    // strips a player is already watching keep their crop — which is the whole reason this is a re-fit
    // rather than a rebuild. See `zones/parcels.ts`.
    zones[index] = {
      ...existing,
      cells: merged,
      ripeAt: fitParcels(existing.kind, merged.length, existing.ripeAt),
    };
  } else {
    zones.push({
      id: state.nextZoneId,
      owner: command.owner,
      settlementId: command.settlementId,
      kind: command.kind as ZoneKindId,
      // Already ascending and distinct — `cellsOf` sorted and deduplicated them.
      cells,
      // Bare earth. `fitParcels` gives the five kinds that grow nothing the shared frozen empty array, so a
      // match with no fields allocates nothing for crops at all.
      ripeAt: fitParcels(command.kind as ZoneKindId, cells.length, NO_PARCELS),
    });
    state.nextZoneId += 1;
  }
  state.zones = zones;
}

export function applyEraseZone(state: GameState, plan: Plan & { ok: true }): void {
  const cells = plan.zoneCells ?? [];
  if (cells.length === 0) return;

  const removed = new Set(cells);
  const zones: Zone[] = [];
  for (const zone of state.zones) {
    const kept = removeCells(zone.cells, removed);
    if (kept.length === zone.cells.length) {
      zones.push(zone);
      continue;
    }
    // A zone erased down to nothing is gone rather than kept as an empty husk: a family assigned to
    // it must find no zone and stall with that reason, which an empty zone would not produce.
    if (kept.length === 0) continue;
    // Which trees it has taken is not its business any more — `state.felled` holds them — so shrinking a
    // zone can no longer put trees back, which is the wart the comment here used to describe.
    //
    // A narrower field holds fewer parcels, and it drops them off the TAIL. So erasing the far end of a
    // field loses that strip's crop and leaves every nearer strip exactly as it was.
    zones.push({ ...zone, cells: kept, ripeAt: fitParcels(zone.kind, kept.length, zone.ripeAt) });
  }
  state.zones = zones;
}
