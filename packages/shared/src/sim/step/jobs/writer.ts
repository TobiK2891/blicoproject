/**
 * The lazy copy-on-write buffer every job pass shares, and what a stall means.
 *
 * ## Why the writes are collected rather than applied
 *
 * `step` is pure with respect to `state`: it takes one and returns a new one. Cloning `families`,
 * `buildings` and `zones` on entry would allocate three arrays every tick for a settlement in which
 * nothing happened — and most ticks are exactly that, because a family changes state four times per
 * ninety-second cycle and spends the rest of it decrementing a timer.
 *
 * So each array is cloned on its FIRST real write and the pass hands the buffer back at the end. A
 * settlement whose families are all mid-walk costs one scan and no allocation at all.
 *
 * ## A stall is a state, not an error
 *
 * When a job cannot proceed the family goes idle-but-assigned and records WHY. Nothing is auto-repaired:
 * the player brushed the zone and the player fixes it. The one exception writes itself — `tryBegin` runs
 * every tick for an idle family, so the moment the cause is gone the work resumes without a command.
 */

import { Stall, WorkPhase, type StallId } from "../../jobs/types";
import type { Building, Family, GameState, Zone } from "../../types";

export interface Writer {
  families: Family[] | null;
  buildings: Building[] | null;
  zones: Zone[] | null;
}

export function newWriter(): Writer {
  return { families: null, buildings: null, zones: null };
}

/** Hand every buffer that was touched back to the state. */
export function flush(state: GameState, w: Writer): void {
  if (w.families) state.families = w.families;
  if (w.buildings) state.buildings = w.buildings;
  if (w.zones) state.zones = w.zones;
}

export function writeFamily(state: GameState, w: Writer, index: number, next: Family): void {
  w.families ??= state.families.slice();
  w.families[index] = next;
}

export function writeBuilding(state: GameState, w: Writer, index: number, next: Building): void {
  w.buildings ??= state.buildings.slice();
  w.buildings[index] = next;
}

export function writeZone(
  state: GameState,
  w: Writer,
  id: number,
  change: (zone: Zone) => Zone,
): void {
  const source = w.zones ?? state.zones;
  for (let index = 0; index < source.length; index++) {
    if (source[index]!.id !== id) continue;
    w.zones ??= state.zones.slice();
    w.zones[index] = change(w.zones[index]!);
    return;
  }
}

/** Park a family with a reason, keeping whatever it is holding. */
export function stall(
  state: GameState,
  w: Writer,
  index: number,
  family: Family,
  reason: StallId,
): void {
  // Already parked for this reason: writing an identical record would clone the array for nothing, and
  // `tryBegin` re-runs this every tick for as long as the cause lasts.
  if (family.workPhase === WorkPhase.Idle && family.stall === reason) return;
  writeFamily(state, w, index, {
    ...family,
    workPhase: WorkPhase.Idle,
    workTicks: 0,
    stall: reason,
  });
}

/** The buildings the pass should read: its own buffer if it has one. */
export function currentBuildings(state: GameState, w: Writer): readonly Building[] {
  return w.buildings ?? state.buildings;
}

/** The zones the pass should read. */
export function currentZones(state: GameState, w: Writer): readonly Zone[] {
  return w.zones ?? state.zones;
}

export { Stall };
