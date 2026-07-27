/**
 * One tick of work: families walk out, gather, walk back and put a good down.
 *
 * ## No pathfinding, and no allocation when nothing changes
 *
 * Every family here is a record with a phase and a timer. The walk durations were worked out once at
 * assignment (`jobs/assign.ts`), so a tick with two hundred working families runs two hundred integer
 * decrements. `families`, `buildings` and `zones` are cloned lazily on the first real write, so a
 * settlement whose families are all mid-walk costs one array scan and nothing else.
 *
 * ## The pass is four files, not one
 *
 * The cycle outgrew a single module once the Farmer's two stages and the Bakery arrived (invariant 7), and
 * it split along the seams it already had:
 *
 * - `writer.ts` — the copy-on-write buffer, and what a stall is
 * - `begin.ts` — the checks that decide whether a family can set out
 * - `work.ts` — the two moments a cycle changes the world
 * - `bakery.ts` — the one job that turns one good into another
 *
 * This file is the loop and the phase machine, which is all that is left.
 */

import { PLANT_TICKS, TRANSFER_TICKS, WORK_TICKS } from "../../config";
import { JobKind, type JobId } from "../../econ/goods";
import { WorkPhase } from "../../jobs/types";
import type { SimRuntime } from "../../runtime";
import type { Family, GameState } from "../../types";
import type { SimEvent } from "../step";
import { flush, newWriter, writeFamily, type Writer } from "./writer";
import { tryBegin } from "./begin";
import { finishDeposit, finishWork } from "./work";

export function advanceJobs(state: GameState, runtime: SimRuntime, events?: SimEvent[]): void {
  if (state.families.length === 0) return;

  const w = newWriter();

  for (let index = 0; index < state.families.length; index++) {
    const family = (w.families ?? state.families)[index]!;
    // Building takes precedence and has its own machine. A family cannot hold both.
    if (family.job === JobKind.None || family.siteId !== 0) continue;

    if (family.workPhase === WorkPhase.Idle) {
      tryBegin(state, runtime, w, index, family);
      continue;
    }

    const remaining = family.workTicks - 1;
    if (remaining > 0) {
      writeFamily(state, w, index, { ...family, workTicks: remaining });
      continue;
    }
    advancePhase(state, runtime, w, index, family, events);
  }

  flush(state, w);
}

/** A phase's timer ran out. Move to the next one and act on the transition. */
function advancePhase(
  state: GameState,
  runtime: SimRuntime,
  w: Writer,
  index: number,
  family: Family,
  events?: SimEvent[],
): void {
  switch (family.workPhase) {
    case WorkPhase.ToWork:
      writeFamily(state, w, index, {
        ...family,
        workPhase: WorkPhase.Working,
        // Three durations, and each one is a different KIND of statement. A transporter only loads a cart.
        // A forester's is set from the rate the design asks for, because its cycle is the planting plus one
        // step rather than the planting plus two walks (`PLANT_TICKS`). Everybody else does the standard
        // thirty seconds of real work.
        workTicks: workTicksFor(family.job),
      });
      return;

    case WorkPhase.Working:
      finishWork(state, runtime, w, index, family, events);
      return;

    case WorkPhase.ToStore:
      writeFamily(state, w, index, {
        ...family,
        workPhase: WorkPhase.Depositing,
        workTicks: TRANSFER_TICKS,
      });
      return;

    case WorkPhase.Depositing:
      finishDeposit(state, w, index, family);
      return;

    default:
      return;
  }
}

/** How long one work phase lasts, per job. */
function workTicksFor(job: JobId): number {
  if (job === JobKind.Transporter) return TRANSFER_TICKS;
  if (job === JobKind.Forester) return PLANT_TICKS;
  return WORK_TICKS;
}

export { carryAmount } from "./bakery";
// The renderer needs this one: a figure has to stand at the tree that vanishes, and the only way for that
// to be true rather than nearly true is for both sides to ask the same function.
export { workSpotOf } from "./where";
