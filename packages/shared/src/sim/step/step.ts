/**
 * One simulation tick.
 *
 * Pure: it takes a state and returns a new one, never mutating its input. Containers are
 * shallow-cloned once and elements are copied on write, so an unchanged unit costs a
 * reference and an idle match allocates almost nothing.
 */

import { PATH_EXPANSIONS_PER_TICK } from "../config";
import type { SimContext } from "../context";
import { applyCommand } from "../commands/apply";
import { validateCommand, type TickBudget } from "../commands/validate";
import type { Command } from "../commands/types";
import type { PathScratch } from "../path/astar";
import { Phase, UnitKind, type GameConfig, type GameState } from "../types";
import { advanceAlongPath, separateUnits } from "./movement";

/**
 * A rejected or notable event. Write-only: the resulting state and its checksum are
 * byte-identical whether or not a collector is passed, so a client can gather events for
 * the UI while the server ignores them and both still agree.
 */
export type SimEvent =
  | { type: "commandRejected"; tick: number; owner: number; reason: string }
  | { type: "orderIncomplete"; tick: number; owner: number; unitIds: readonly number[] };

export function step(
  state: GameState,
  commands: readonly Command[],
  config: GameConfig,
  ctx: SimContext,
  scratch: PathScratch,
  events?: SimEvent[],
): GameState {
  const tick = state.tick + 1;

  // Tick numbers must stay aligned across peers even after the match has ended, or a
  // late-joining spectator computes a checksum for a different tick than everyone else.
  if (state.phase === Phase.Ended) return { ...state, tick };

  const next: GameState = {
    ...state,
    tick,
    players: state.players.slice(),
    units: state.units.slice(),
  };

  const budget: TickBudget = { expansions: PATH_EXPANSIONS_PER_TICK };

  // Commands are applied in the order the RELAY produced them — system first, then slots
  // ascending. `step` deliberately does not re-sort: a test asserts the relay's ordering
  // instead, so a relay bug fails loudly rather than being silently masked here.
  for (const command of commands) {
    const plan = validateCommand(next, command, ctx, budget, scratch);
    if (!plan.ok) {
      events?.push({
        type: "commandRejected",
        tick,
        owner: command.owner,
        reason: plan.reason,
      });
      continue;
    }
    applyCommand(next, plan, { radius: config.stats[UnitKind.Settlers].radius });
    if (plan.complete === false && plan.command.type === "moveUnits") {
      // The order was issued, but only reaches as far as it can. The UI decides whether
      // to say so — it must not, for a target in unexplored terrain.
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

  // Movement, then separation. Vision stamping joins here once fog exists, and must come
  // LAST: the position that gets stamped has to be the position that gets checksummed, or
  // `explored` and `x`/`z` disagree by one tick and every desync investigation starts a
  // tick behind where the divergence actually happened.
  advanceAlongPath(next, config);
  separateUnits(next, config);

  return next;
}
