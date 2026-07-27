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
import { FieldStage, type ZoneKindId } from "../zones/types";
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
    zones[index] = { ...existing, cells: mergeCells(existing.cells, cells) };
  } else {
    zones.push({
      id: state.nextZoneId,
      owner: command.owner,
      settlementId: command.settlementId,
      kind: command.kind as ZoneKindId,
      // Already ascending and distinct — `cellsOf` sorted and deduplicated them.
      cells,
      count: 0,
      // Bare earth, even for the five kinds that never grow anything. One number that is always zero for
      // them is cheaper than an optional record and a branch at every read.
      stage: FieldStage.Unsown,
      stageTicks: 0,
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
    zones.push({
      ...zone,
      cells: kept,
      // `count` is deliberately left alone. It means "trees this zone has taken", and shrinking the
      // zone does not put them back. Clamping it to the smaller area's tree total would make the
      // number depend on the order a player erased in, which is worse than letting it saturate — a
      // zone whose count exceeds its trees simply has nothing left to fell, which `treesLeft`
      // already reports as zero.
      count: zone.count,
    });
  }
  state.zones = zones;
}
