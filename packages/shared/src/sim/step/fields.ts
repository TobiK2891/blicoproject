/**
 * Grain growing in the ground.
 *
 * ## Why this is not part of `advanceJobs`
 *
 * A field ripens whether or not anybody is assigned to it. That is not a detail: a field that froze the
 * moment its farmer was reassigned would make taking a family off work quietly destructive, with nothing
 * on screen to explain it — and a player who reassigned a farmer for thirty seconds would come back to a
 * field that had lost a minute. So the crop is a property of the ZONE and advances with the zones, and the
 * farmer's cycle in `jobs.ts` only ever changes a stage at the two moments it visits.
 *
 * ## What it costs
 *
 * One decrement per sown field per tick. A settlement may hold a dozen zones and only the Agriculture ones
 * are ever sown, so this is a handful of integers — and `state.zones` is cloned lazily, so a match with no
 * fields at all allocates nothing and returns after one length check.
 */

import { RIPEN_TICKS } from "../config";
import { FieldStage, growsCrop, type ZoneKindId } from "../zones/types";
import type { GameState, Zone } from "../types";

export function advanceFields(state: GameState): void {
  if (state.zones.length === 0) return;

  let next: Zone[] | null = null;
  for (let index = 0; index < state.zones.length; index++) {
    const zone = state.zones[index]!;
    if (zone.stage !== FieldStage.Sown) continue;
    if (!growsCrop(zone.kind as ZoneKindId)) continue;

    const remaining = zone.stageTicks - 1;
    next ??= state.zones.slice();
    next[index] =
      remaining > 0
        ? { ...zone, stageTicks: remaining }
        : { ...zone, stage: FieldStage.Ripe, stageTicks: 0 };
  }
  if (next) state.zones = next;
}

/** Set a field growing. Used by the farmer's sowing trip; here so the two stages share one place. */
export function sow(zone: Zone): Zone {
  return { ...zone, stage: FieldStage.Sown, stageTicks: RIPEN_TICKS };
}

/** Take the crop off. Leaves bare earth, ready to be sown again. */
export function reap(zone: Zone): Zone {
  return { ...zone, stage: FieldStage.Unsown, stageTicks: 0 };
}
