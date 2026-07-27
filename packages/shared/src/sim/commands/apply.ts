/**
 * Command application — total, and therefore free of game rules.
 *
 * Every decision was made in `validate`. This function writes, and cannot fail: no
 * branch here asks whether something is allowed, so there is no path on which it applies
 * half a command and leaves the state inconsistent.
 *
 * It mutates `state` in place. `step` has already shallow-cloned the containers, and each
 * element is copied on write, so nothing an input array holds is touched.
 */

import { Control, EMPTY_PATH, type GameState, type PathPoint } from "../types";
import type { Plan } from "./types";
import { applyEraseZone, applyPaintZone } from "./applyZones";
import { applyRelocateFamily, applySetJob } from "./jobs";
import { applyBuyExplorer, applyBuyFamily, applyBuySettlers } from "./growth";
import {
  applyCancelBuilding,
  applyDemolishBuilding,
  applyFoundSettlement,
  applyPlaceBuilding,
  applyUpgradeCentre,
} from "./applyBuildings";

/**
 * Ring offsets for a group's formation slots, in units of one radius.
 *
 * Deterministic and index-based: unit k in the ascending-id list takes offset k. With one
 * unit it degenerates to no offset at all, which is the case in this scope — but the seam
 * is built correctly now, because a group arriving at a single point would otherwise pile
 * into one place and then be pushed apart by separation, which looks like a shove.
 */
const FORMATION: readonly (readonly [number, number])[] = [
  [0, 0],
  [1.6, 0],
  [-1.6, 0],
  [0, 1.6],
  [0, -1.6],
  [1.2, 1.2],
  [-1.2, 1.2],
  [1.2, -1.2],
  [-1.2, -1.2],
];

/** Offset the final waypoint per unit so a group spreads out on arrival. */
function withFormationOffset(
  path: readonly PathPoint[],
  slot: number,
  radius: number,
): readonly PathPoint[] {
  if (path.length === 0) return EMPTY_PATH;
  const offset = FORMATION[slot % FORMATION.length]!;
  if (offset[0] === 0 && offset[1] === 0) return path;
  const out = path.map((p) => ({ x: p.x, z: p.z }));
  const last = out[out.length - 1]!;
  last.x += offset[0] * radius;
  last.z += offset[1] * radius;
  return out;
}

export interface ApplyOpts {
  /** Unit footprint radius, for formation spacing. */
  radius: number;
}

export function applyCommand(
  state: GameState,
  plan: Extract<Plan, { ok: true }>,
  opts: ApplyOpts,
): void {
  const command = plan.command;
  switch (command.type) {
    case "pauseMatch": {
      state.pause = { by: command.owner, sinceTick: state.tick };
      // The cooldown is stamped when the pause STARTS, so its length does not depend on how
      // long the pause ran.
      for (let k = 0; k < state.players.length; k++) {
        const player = state.players[k]!;
        if (player.slot !== command.owner) continue;
        state.players[k] = { ...player, lastPauseTick: state.tick };
      }
      return;
    }

    case "resumeMatch": {
      state.pause = null;
      return;
    }

    case "foundSettlement":
      // Consumes the party and raises its Camp — see `applyBuildings.ts`.
      applyFoundSettlement(state, plan, command);
      return;

    case "placeBuilding":
      applyPlaceBuilding(state, plan, command);
      return;

    case "cancelBuilding":
      applyCancelBuilding(state, command);
      return;

    case "demolishBuilding":
      applyDemolishBuilding(state, command);
      return;

    case "upgradeCentre":
      applyUpgradeCentre(state, command);
      return;

    case "paintZone":
      applyPaintZone(state, plan);
      return;

    case "eraseZone":
      applyEraseZone(state, plan);
      return;

    case "setJob":
      applySetJob(state, plan, command);
      return;

    case "relocateFamily":
      applyRelocateFamily(state, plan, command);
      return;

    case "buyFamily":
      applyBuyFamily(state, plan, command);
      return;

    case "buySettlers":
      applyBuySettlers(state, plan, command);
      return;

    case "buyExplorer":
      applyBuyExplorer(state, plan, command);
      return;

    case "setControl": {
      for (let k = 0; k < state.players.length; k++) {
        const player = state.players[k]!;
        if (player.slot !== command.slot) continue;
        state.players[k] = {
          ...player,
          control: command.control === 1 ? Control.Away : Control.Human,
        };
      }
      return;
    }

    case "stopUnits": {
      for (const index of plan.unitIndices) {
        const unit = state.units[index]!;
        // Position is NOT rewound to the last waypoint: a unit stops where it stands,
        // which is what the player saw when they pressed stop.
        state.units[index] = { ...unit, path: EMPTY_PATH, pathSeg: 0 };
      }
      return;
    }

    case "moveUnits": {
      const path = plan.path ?? EMPTY_PATH;
      for (let slot = 0; slot < plan.unitIndices.length; slot++) {
        const index = plan.unitIndices[slot]!;
        const unit = state.units[index]!;
        const assigned = withFormationOffset(path, slot, opts.radius);
        if (command.queue && unit.path.length > unit.pathSeg) {
          // Keep the waypoints still ahead, then append. Consumed ones are dropped so a
          // queued route does not grow without bound over a long game.
          const remaining = unit.path.slice(unit.pathSeg);
          state.units[index] = {
            ...unit,
            path: [...remaining, ...assigned],
            pathSeg: 0,
          };
        } else {
          state.units[index] = { ...unit, path: assigned, pathSeg: 0 };
        }
      }
      return;
    }
  }
}
