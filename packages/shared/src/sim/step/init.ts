/**
 * The initial state of a match.
 *
 * Deliberately RNG-free. Spawn assignment arrives already decided in the start message —
 * either `spawnIndex = slot`, or a permutation the lobby computed once from
 * `(seed, SALT_SIM_SPAWN)` and wrote into each player's entry. That keeps the assignment
 * auditable in the message rather than implicit in this function, and it means two peers
 * cannot disagree about who starts where even if one of them mis-orders its player list.
 */

import { createExploredMask } from "../../terrain/visibility";
import { PAUSE_COOLDOWN_TICKS } from "../config";
import { Control, EMPTY_PATH, Phase, UnitKind, type GameState, type Unit } from "../types";
import type { SimContext } from "../context";
import { nodeCenterX, nodeCenterZ, snapToWalkable } from "../path/grid";

/** How far from its spawn a unit may be relocated to find standing room. */
const SPAWN_SNAP_RINGS = 6;

export interface MatchPlayerSetup {
  slot: number;
  /** Index into `ctx.spawns`. */
  spawnIndex: number;
}

/**
 * Build the state for tick 0: one settler group per player, at its spawn.
 *
 * The spawn is snapped onto the SEARCH graph, not merely onto walkable ground. A unit
 * standing on a cell the pathfinder considers blocked cannot be given any order at all —
 * `snapToWalkable` on its own position would fail and every move would be refused. The
 * generator scores spawns for buildable land, so this normally moves nothing.
 */
export function createInitialState(
  ctx: SimContext,
  players: readonly MatchPlayerSetup[],
): GameState {
  const units: Unit[] = [];
  let nextUnitId = 1;

  // Ascending slot, so `units` comes out ascending by id and by owner together.
  const ordered = [...players].sort((a, b) => a.slot - b.slot);

  for (const setup of ordered) {
    const spawn = ctx.spawns[setup.spawnIndex];
    if (!spawn) continue;
    const node = snapToWalkable(ctx.pathGrid, spawn.x, spawn.z, SPAWN_SNAP_RINGS);
    let x = spawn.x;
    let z = spawn.z;
    if (node >= 0) {
      const ni = node % ctx.pathGrid.size;
      const nj = (node - ni) / ctx.pathGrid.size;
      x = nodeCenterX(ni);
      z = nodeCenterZ(nj);
    }
    units.push({
      id: nextUnitId++,
      owner: setup.slot,
      kind: UnitKind.Settlers,
      x,
      z,
      path: EMPTY_PATH,
      pathSeg: 0,
    });
  }

  return {
    tick: 0,
    grownTicks: 0,
    seed: ctx.seed,
    phase: Phase.Play,
    pause: null,
    players: ordered.map((p) => ({
      slot: p.slot,
      control: Control.Human,
      // Back-dated so the first pause of a match is allowed at tick 0. Zero would forbid
      // pausing for the first minute, which reads as a bug rather than as a rule.
      lastPauseTick: -PAUSE_COOLDOWN_TICKS,
      padCount: 0,
      explored: createExploredMask(ctx.size),
    })),
    units,
    settlements: [],
    // A match begins with no buildings and no families: both arrive with a founding, which is what
    // turns a travelling party into a settlement.
    buildings: [],
    families: [],
    // Nor any zones: there is nowhere to brush one until a settlement gives it a centre to be
    // within range of.
    zones: [],
    // Nowhere has been planted yet. Grows only where a forester has been — see `zones/planting.ts`.
    planted: [],
    plantedTick: [],
    felled: [],
    nextUnitId,
    nextSettlementId: 1,
    nextBuildingId: 1,
    nextFamilyId: 1,
    // Zone ids start at 1 so that zero can mean "no zone" in the derived owner map, which is a
    // zero-filled `Int32Array` — see `zones/overlap.ts`.
    nextZoneId: 1,
  };
}
