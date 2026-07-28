/**
 * Command validation — read-only, and the only place a game rule is decided.
 *
 * Checks run cheapest-first, so the common rejection (a click in the sea) never reaches the
 * pathfinder. Anything expensive that validation works out is carried forward in the `Plan`
 * rather than recomputed by `apply`.
 *
 * Everything here reads `runtime.terrain`, never `runtime.ctx.walkable`. The context holds the
 * BAKE's walkability; the runtime holds the effective one once settlements have levelled parts
 * of the map. Reading the wrong one would let a unit be refused a route across ground that has
 * been flat for the last ten minutes.
 */

import {
  MAX_SETTLEMENTS_PER_PLAYER,
  PATH_MIN_QUERY_CHARGE,
  PAUSE_COOLDOWN_TICKS,
  PAUSE_FREE_RESUME_TICKS,
  SETTLEMENT_BLEND,
  SETTLEMENT_HALF_EXTENT,
  SETTLEMENT_MIN_SEPARATION,
} from "../config";
// The selection cap is a WIRE bound and a game rule at once, so it has exactly one home — in
// `protocol/limits.ts`. It used to be declared here too, and the compiler caught the collision when
// the protocol layer landed. That is the same "a duplicated constant will drift" lesson the editor's
// paintable-biome list taught, only cheaper.
import { MAX_SELECTION } from "../../protocol/limits";
import { makeBuildPad, padBounds } from "../../terrain/pads";
import { fellTrees, treesInRect } from "../zones/trees";
import { Control, UnitKind, type GameState, type PlayerState, type Unit } from "../types";
import type { SimRuntime } from "../runtime";
import { findPath, pathBudgetFor } from "../path/astar";
import { sameRegion, snapToWalkable } from "../path/grid";
import { walkableAt } from "../path/los";
import { PAUSED_COMMANDS, SYSTEM_SLOT, type Command, type Plan } from "./types";
import { validateEraseZone, validatePaintZone } from "./zones";
import { validateRelocateFamily, validateSetJob } from "./jobs";
import { validateBuyExplorer, validateBuyFamily, validateBuySettlers } from "./growth";
import {
  validateCancelBuilding,
  validateDemolishBuilding,
  validatePlaceBuilding,
  validateUpgradeCentre,
} from "./buildings";

/** Rings `snapToWalkable` searches outward from a click. */
const SNAP_RINGS = 3;

/**
 * Per-tick budgets, mutated in place as commands consume them.
 *
 * `expansions` counts pathfinding work rather than queries: counting queries bounds the wrong
 * thing, since sixteen cheap orders cost almost nothing while sixteen pathological ones cost
 * sixteen times the worst single query — measured at 48 ms before the cap became a constant.
 */
export interface TickBudget {
  expansions: number;
  /** Settlements still allowed this tick. Each one rebuilds the whole search graph. */
  settlements: number;
}

/**
 * Resolve unit ids to ascending indices, rejecting anything not owned by the sender.
 *
 * Ascending order is part of the determinism contract: `apply` writes in this order, and the
 * formation offset a unit receives depends on its position in the list.
 */
function resolveUnits(
  state: GameState,
  owner: number,
  unitIds: readonly number[],
): { indices: number[] } | { reason: "no-such-unit" | "not-owner" | "empty-selection" } {
  if (unitIds.length === 0) return { reason: "empty-selection" };
  const indices: number[] = [];
  // `state.units` is ascending by id, so a linear scan yields ascending indices without a
  // sort — and a sort would need a comparator, which is another thing to get wrong.
  const wanted = new Set(unitIds);
  for (let k = 0; k < state.units.length; k++) {
    const unit = state.units[k]!;
    if (!wanted.has(unit.id)) continue;
    if (unit.owner !== owner) return { reason: "not-owner" };
    indices.push(k);
  }
  if (indices.length === 0) return { reason: "no-such-unit" };
  return { indices };
}

/** The player whose slot this is, or undefined. */
function playerOf(state: GameState, slot: number): PlayerState | undefined {
  for (const p of state.players) if (p.slot === slot) return p;
  return undefined;
}

export function validateCommand(
  state: GameState,
  command: Command,
  runtime: SimRuntime,
  budget: TickBudget,
): Plan {
  const ctx = runtime.ctx;
  const grid = runtime.terrain.pathGrid;
  const nav = { size: ctx.size, walkable: runtime.terrain.walkable };

  // Nothing but pause control and system commands survives a pause. Checked once here rather
  // than per case, so a command added later cannot forget the rule.
  if (state.pause && !PAUSED_COMMANDS.includes(command.type)) {
    return { ok: false, reason: "paused", command };
  }

  switch (command.type) {
    // The building rules live in their own module. Movement and pausing have nothing to say about
    // construction, and this function was already close to the four-hundred-line limit.
    case "placeBuilding":
      return validatePlaceBuilding(state, command, runtime);
    case "cancelBuilding":
      return validateCancelBuilding(state, command);
    case "demolishBuilding":
      return validateDemolishBuilding(state, command);
    case "upgradeCentre":
      return validateUpgradeCentre(state, command);

    // Likewise the zone rules — brushing ground has nothing in common with either.
    case "paintZone":
      return validatePaintZone(state, command, runtime, playerOf(state, command.owner));
    case "eraseZone":
      return validateEraseZone(state, command, runtime, playerOf(state, command.owner));

    // The only new path query in the phase, charged against the same tick budget a move order is.
    case "setJob":
      return validateSetJob(state, command, runtime, budget);
    case "relocateFamily":
      return validateRelocateFamily(state, command);
    case "buyFamily":
      return validateBuyFamily(state, command);
    case "buySettlers":
      return validateBuySettlers(state, command);
    case "buyExplorer":
      return validateBuyExplorer(state, command);

    case "pauseMatch": {
      const player = playerOf(state, command.owner);
      if (!player) return { ok: false, reason: "not-owner", command };
      if (state.pause) return { ok: false, reason: "already-paused", command };
      if (state.tick - player.lastPauseTick < PAUSE_COOLDOWN_TICKS) {
        return { ok: false, reason: "pause-cooldown", command };
      }
      return { ok: true, command, unitIndices: [] };
    }

    case "resumeMatch": {
      if (!playerOf(state, command.owner)) return { ok: false, reason: "not-owner", command };
      if (!state.pause) return { ok: false, reason: "not-paused", command };
      // The pauser may lift it at once; everyone else waits out the free-resume window. That
      // window is what keeps a pause from outliving the player who called it.
      const own = state.pause.by === command.owner;
      if (!own && state.tick - state.pause.sinceTick < PAUSE_FREE_RESUME_TICKS) {
        return { ok: false, reason: "pause-too-recent", command };
      }
      return { ok: true, command, unitIndices: [] };
    }

    case "setControl": {
      // Unreachable from a client — see `SYSTEM_SLOT`.
      if (command.owner !== SYSTEM_SLOT) return { ok: false, reason: "not-owner", command };
      if (!playerOf(state, command.slot)) return { ok: false, reason: "no-such-unit", command };
      return { ok: true, command, unitIndices: [] };
    }

    case "stopUnits": {
      if (command.unitIds.length > MAX_SELECTION) {
        return { ok: false, reason: "too-many-units", command };
      }
      const resolved = resolveUnits(state, command.owner, command.unitIds);
      if ("reason" in resolved) return { ok: false, reason: resolved.reason, command };
      return { ok: true, command, unitIndices: resolved.indices };
    }

    case "foundSettlement": {
      const player = playerOf(state, command.owner);
      if (!player || player.control !== Control.Human) {
        return { ok: false, reason: "not-controlled", command };
      }
      if (player.padCount >= MAX_SETTLEMENTS_PER_PLAYER) {
        return { ok: false, reason: "settlement-limit", command };
      }
      const resolved = resolveUnits(state, command.owner, [command.unitId]);
      if ("reason" in resolved) return { ok: false, reason: resolved.reason, command };
      const unit = state.units[resolved.indices[0]!]!;
      // Only a settler party founds. Asked of the KIND rather than assumed from "it is a unit", which is
      // what makes an explorer's inability to found a rule the UI can read (`UnitKind`) instead of an
      // accident of there having been one kind when this was written.
      if (unit.kind !== UnitKind.Settlers) {
        return { ok: false, reason: "wrong-unit-kind", command };
      }
      // Founding while walking would make the site ambiguous — by the time the command is
      // applied the unit has moved, so the player would not get the spot they clicked.
      if (unit.path.length > unit.pathSeg) {
        return { ok: false, reason: "must-stand-still", command };
      }
      for (const settlement of state.settlements) {
        const dx = settlement.pad.x - unit.x;
        const dz = settlement.pad.z - unit.z;
        if (dx * dx + dz * dz < SETTLEMENT_MIN_SEPARATION * SETTLEMENT_MIN_SEPARATION) {
          return { ok: false, reason: "too-close-to-settlement", command };
        }
      }
      // The whole footprint must be standable ground, not merely its centre: a pad half over
      // water would level a shelf out into the sea.
      const half = SETTLEMENT_HALF_EXTENT;
      for (const [ox, oz] of [
        [0, 0],
        [-half, -half],
        [half, -half],
        [-half, half],
        [half, half],
      ] as const) {
        if (!walkableAt(nav, unit.x + ox, unit.z + oz)) {
          return { ok: false, reason: "unsuitable-ground", command };
        }
      }
      // Each founding rebuilds the entire coarse graph, so the tick allows one.
      if (budget.settlements <= 0) return { ok: false, reason: "settlement-budget", command };
      budget.settlements--;

      // Level to the mean of the footprint, quantized — `makeBuildPad` does both, which is why
      // pads can enter the checksum at all.
      const pad = makeBuildPad(ctx.field, unit.x, unit.z, half, half, SETTLEMENT_BLEND);
      // The pad's own rectangle, not the Camp's footprint: the renderer already grows nothing inside a
      // pad, so clearing anything smaller would leave the simulation believing in trees that are not
      // drawn — and a lumberjack would be sent to fell one standing in the middle of the camp.
      const bounds = padBounds(pad);
      return {
        ok: true,
        command,
        unitIndices: resolved.indices,
        pad,
        clearedTrees: fellTrees(
          state,
          treesInRect(ctx, runtime.trees, bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ),
        ),
      };
    }

    case "moveUnits": {
      if (command.unitIds.length > MAX_SELECTION) {
        return { ok: false, reason: "too-many-units", command };
      }
      // An away slot must not act. Hardens the window between a reconnect and the `setControl`
      // that restores the seat.
      const player = playerOf(state, command.owner);
      if (!player || player.control !== Control.Human) {
        return { ok: false, reason: "not-controlled", command };
      }
      if (
        !Number.isFinite(command.x) ||
        !Number.isFinite(command.z) ||
        command.x < 0 ||
        command.z < 0 ||
        command.x > ctx.extent ||
        command.z > ctx.extent
      ) {
        return { ok: false, reason: "out-of-bounds", command };
      }
      const resolved = resolveUnits(state, command.owner, command.unitIds);
      if ("reason" in resolved) return { ok: false, reason: resolved.reason, command };

      const goalNode = snapToWalkable(grid, command.x, command.z, SNAP_RINGS);
      if (goalNode < 0) return { ok: false, reason: "no-standing-room", command };

      // The lowest-id selected unit leads; the others follow its route. One command is one
      // search, so the tick budget scales with ORDERS and not with selection size — otherwise
      // "select forty units, right-click" costs forty searches in one tick.
      const leader = state.units[resolved.indices[0]!]!;
      const startNode = snapToWalkable(grid, leader.x, leader.z, SNAP_RINGS);
      if (startNode < 0) return { ok: false, reason: "no-standing-room", command };

      // Refuse before searching if the tick has no room left. The threshold is the minimum
      // charge rather than zero, so a query can never start knowing it cannot be paid for.
      if (budget.expansions < PATH_MIN_QUERY_CHARGE) {
        return { ok: false, reason: "path-budget", command };
      }
      // Never let one query exceed what remains in the tick, so the LAST order of a busy tick
      // degrades to a partial route instead of overrunning the budget it was checked against.
      const queryBudget = Math.min(pathBudgetFor(grid), budget.expansions);

      const result = findPath(grid, nav, runtime.scratch, startNode, goalNode, leader.x, leader.z, {
        budget: queryBudget,
        // The unit stops where the player clicked, not at the middle of the 32 m node containing it.
        exactGoal: { x: command.x, z: command.z },
      });
      // Charged whether or not the search succeeded: a failed search did the work anyway.
      budget.expansions -= Math.max(result?.expansions ?? 0, PATH_MIN_QUERY_CHARGE);
      if (!result) return { ok: false, reason: "no-path", command };

      return {
        ok: true,
        command,
        unitIndices: resolved.indices,
        path: result.points,
        // `sameRegion` is the authoritative answer, not whether the search happened to reach
        // the node: a caller showing "unreachable" must agree with the graph.
        complete: result.complete && sameRegion(grid, startNode, goalNode),
      };
    }
  }
}

/** Exposed for tests: a unit's remaining route length in waypoints. */
export function remainingWaypoints(unit: Unit): number {
  return unit.path.length - unit.pathSeg;
}
