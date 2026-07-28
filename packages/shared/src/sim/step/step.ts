/**
 * One simulation tick.
 *
 * Pure with respect to `state`: it takes one and returns a new one, never mutating its input.
 * Containers are shallow-cloned once and elements copied on write, so an unchanged unit costs a
 * reference and an idle match allocates almost nothing.
 *
 * `runtime` is the one mutable argument, and only in one way: its derived terrain is brought
 * back in line with the state's settlements on entry. That is a self-heal, not a side effect —
 * a stale terrain would desync silently, one peer pathing over a levelled saddle another still
 * thinks is a cliff.
 */

import { PATH_EXPANSIONS_PER_TICK, SETTLEMENTS_PER_TICK } from "../config";
import { applyCommand } from "../commands/apply";
import { validateCommand, type TickBudget } from "../commands/validate";
import type { Command } from "../commands/types";
import { syncTerrain, type SimRuntime } from "../runtime";
import { Phase, UnitKind, type GameConfig, type GameState, type UnitKindId } from "../types";
import { advanceAlongPath, separateUnits } from "./movement";
import { advanceConstruction } from "./construction";

import { advanceJobs } from "./jobs";
import { consumeFood } from "./upkeep";
import { stampVision } from "../fog";

/**
 * A rejected or notable event. Write-only: the resulting state and its checksum are
 * byte-identical whether or not a collector is passed, so a client can gather events for the
 * UI while the server ignores them and both still agree.
 */
export type SimEvent =
  | { type: "commandRejected"; tick: number; owner: number; reason: string }
  | { type: "orderIncomplete"; tick: number; owner: number; unitIds: readonly number[] }
  | { type: "settlementFounded"; tick: number; owner: number; x: number; z: number }
  | {
      type: "buildingFinished";
      tick: number;
      owner: number;
      buildingId: number;
      kind: number;
    }
  /**
   * A lumberjack took a tree.
   *
   * Carried as an event rather than left for the client to notice, because the renderer has to drop the
   * instance and a diff over `zone.count` per frame is a scan of every zone. The zone id is enough: the
   * tree that went is the next one in canonical order, which both peers derive identically (ADR 0028).
   */
  | { type: "treeFelled"; tick: number; owner: number; zoneId: number };

/** Which kind a command may spawn, for the separation radius `applyCommand` needs. */
function spawnKind(command: Command): UnitKindId {
  return command.type === "buyExplorer" ? UnitKind.Explorer : UnitKind.Settlers;
}

export function step(
  state: GameState,
  commands: readonly Command[],
  config: GameConfig,
  runtime: SimRuntime,
  events?: SimEvent[],
): GameState {
  const tick = state.tick + 1;

  // Tick numbers must stay aligned across peers even after the match has ended, or a late
  // spectator computes a checksum for a different tick than everyone else.
  if (state.phase === Phase.Ended) return { ...state, tick };

  // Cheap insurance against a caller holding a terrain derived from a different settlement
  // list — see `syncTerrain`.
  syncTerrain(runtime, state);

  const next: GameState = {
    ...state,
    tick,
    players: state.players.slice(),
    units: state.units.slice(),
  };
  // `buildings` and `families` are NOT cloned here. Both passes below clone lazily on their first
  // real write, which matters because most ticks change neither — a settlement with nothing under
  // construction should allocate nothing at all.

  const budget: TickBudget = {
    expansions: PATH_EXPANSIONS_PER_TICK,
    settlements: SETTLEMENTS_PER_TICK,
  };

  // Commands are applied in the order the RELAY produced them — system first, then slots
  // ascending. `step` deliberately does not re-sort: a test asserts the relay's ordering
  // instead, so a relay bug fails loudly rather than being silently masked here.
  for (const command of commands) {
    const plan = validateCommand(next, command, runtime, budget);
    if (!plan.ok) {
      events?.push({ type: "commandRejected", tick, owner: command.owner, reason: plan.reason });
      continue;
    }
    // The radius of the kind the command is about. Hardcoding the party's was harmless while there was
    // one kind and would now hold a new explorer 6 m off its own core instead of 2.
    applyCommand(next, plan, { radius: config.stats[spawnKind(plan.command)].radius });

    if (plan.command.type === "foundSettlement" && plan.pad) {
      // Rebuild immediately, in the same tick. A unit ordered later in this very tick has to
      // path over the new ground — and every peer rebuilds at the same point in the same tick,
      // which is what keeps it deterministic.
      syncTerrain(runtime, next);
      events?.push({
        type: "settlementFounded",
        tick,
        owner: plan.command.owner,
        x: plan.pad.x,
        z: plan.pad.z,
      });
    }
    if (plan.complete === false && plan.command.type === "moveUnits") {
      // The order was issued, but only reaches as far as it can. The UI decides whether to say
      // so — it must not, for a target in unexplored terrain.
      events?.push({
        type: "orderIncomplete",
        tick,
        owner: plan.command.owner,
        unitIds: plan.command.unitIds,
      });
    }
  }

  // A pause stops the WORLD, not the clock. Commands above still ran — that is how a
  // `resumeMatch` gets through — but nothing moves, and nothing that moves gets stamped.
  //
  // Checked AFTER the commands so a pause issued this tick takes effect immediately and a
  // resume issued this tick lets the world move in the same tick.
  if (next.pause) return next;

  // The world's own clock, and it advances only past this point — which is the whole of what makes it
  // different from `tick`. Everything that measures elapsed time reads it: a crop ripening, a sapling
  // maturing, a family getting hungry. Before this existed those three read `tick` and therefore kept
  // running through a pause, so a two-minute pause returned a matured plantation and a settlement whose
  // every family came due for food at once.
  next.grownTicks = state.grownTicks + 1;

  // Movement, then separation, then construction, then vision. Vision must come LAST: the position
  // that gets stamped has to be the position that gets checksummed, or `explored` and `x`/`z`
  // disagree by one tick and every desync investigation starts a tick behind the actual divergence.
  //
  // Construction goes before it because a finished building is a vision source, so it should be
  // seeing from the tick it stands rather than from the one after.
  advanceAlongPath(next, config);
  separateUnits(next, config);
  advanceConstruction(next, config.tickRate, events);
  // Jobs after construction, because a building that finished THIS tick is a store a gatherer may
  // deliver into on the same tick — the alternative is a one-tick gap that reads as a stutter, and the
  // ordering has to be fixed either way for the two peers to agree.
  //
  // There is no field pass any more. A crop used to need one — `advanceFields` decremented a countdown per
  // sown field, and had to run BEFORE the jobs so a field ripening this tick could be reaped this tick. A
  // parcel now stores the tick it comes ripe on, so ripeness is a comparison a farmer makes when it arrives
  // and the ordering question disappears with the pass (ADR 0034).
  advanceJobs(next, runtime, events);
  // Upkeep LAST of the three, so a good delivered this tick can be eaten this tick. Otherwise a
  // settlement whose last food arrives on the same tick a family comes due would report a hunger that
  // was already solved.
  consumeFood(next);
  stampVision(next, runtime, config);

  return next;
}
