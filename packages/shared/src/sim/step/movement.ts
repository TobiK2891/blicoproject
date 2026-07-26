/**
 * Per-tick unit motion and separation.
 *
 * Determinism: `+ - * /`, `Math.sqrt`, comparisons only. No `Math.hypot` — that is the
 * one function CLAUDE.md invariant 4 singles out as not bit-specified across engines, and
 * the predecessor had it in exactly this hot path.
 */

import { EMPTY_PATH, type GameConfig, type GameState } from "../types";

/**
 * Metres within which a waypoint counts as reached.
 *
 * Needed because a unit moves in discrete steps and will almost never land exactly on a
 * point. Small relative to a step (0.2 m at 4 m/s and 20 Hz) so it does not visibly cut
 * corners, but large enough that floating-point residue cannot leave a unit orbiting its
 * own waypoint forever.
 */
const ARRIVE_EPSILON = 0.05;

/**
 * Advance every unit along its route.
 *
 * Consumes as many waypoints as the tick's distance allows, rather than at most one. The
 * predecessor consumed one waypoint per tick, which silently capped a unit's speed
 * whenever waypoints were closer together than one step — so a smoothed path with a few
 * short segments made a unit crawl for no visible reason.
 */
export function advanceAlongPath(state: GameState, config: GameConfig): void {
  for (let k = 0; k < state.units.length; k++) {
    const unit = state.units[k]!;
    if (unit.path.length <= unit.pathSeg) continue;

    const stats = config.stats[unit.kind];
    let remaining = stats.speed / config.tickRate;
    let x = unit.x;
    let z = unit.z;
    let seg = unit.pathSeg;

    while (remaining > 0 && seg < unit.path.length) {
      const target = unit.path[seg]!;
      const dx = target.x - x;
      const dz = target.z - z;
      const distance = Math.sqrt(dx * dx + dz * dz);

      if (distance <= ARRIVE_EPSILON) {
        // Already there — take the waypoint without spending any distance, so a run of
        // coincident points cannot stall the unit for a tick each.
        x = target.x;
        z = target.z;
        seg++;
        continue;
      }
      if (distance <= remaining) {
        x = target.x;
        z = target.z;
        remaining -= distance;
        seg++;
        continue;
      }
      const t = remaining / distance;
      x += dx * t;
      z += dz * t;
      remaining = 0;
    }

    const done = seg >= unit.path.length;
    state.units[k] = {
      ...unit,
      x,
      z,
      path: done ? EMPTY_PATH : unit.path,
      pathSeg: done ? 0 : seg,
    };
  }
}

/**
 * Push overlapping units apart.
 *
 * O(n²) with two relaxation passes, which is fine at this scale and is what the
 * predecessor used; the note to keep is that it must be replaced with a spatial hash
 * before unit counts reach the hundreds, not that it is wrong now.
 *
 * Iterates in ascending index order — which is ascending id — so the result does not
 * depend on array traversal order differing between peers. Coincident units are separated
 * along an axis derived from their ids rather than from a random direction, because a
 * random one would need the PRNG stream and would make separation part of the RNG's
 * consumption order.
 */
export function separateUnits(state: GameState, config: GameConfig): void {
  const count = state.units.length;
  if (count < 2) return;

  // Work on plain arrays so the two passes do not allocate a unit object each.
  const xs = new Float64Array(count);
  const zs = new Float64Array(count);
  const radii = new Float64Array(count);
  for (let k = 0; k < count; k++) {
    const unit = state.units[k]!;
    xs[k] = unit.x;
    zs[k] = unit.z;
    radii[k] = config.stats[unit.kind].radius;
  }

  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < count; a++) {
      for (let b = a + 1; b < count; b++) {
        const minimum = radii[a]! + radii[b]!;
        let dx = xs[b]! - xs[a]!;
        let dz = zs[b]! - zs[a]!;
        let distance = Math.sqrt(dx * dx + dz * dz);

        if (distance >= minimum) continue;
        if (distance < 1e-6) {
          // Exactly coincident. Pick a direction from the ids so both peers pick the
          // same one; alternating the axis keeps a stack of three from lining up.
          const idA = state.units[a]!.id;
          const idB = state.units[b]!.id;
          if (((idA + idB) & 1) === 0) {
            dx = 1;
            dz = 0;
          } else {
            dx = 0;
            dz = 1;
          }
          distance = 1;
        }
        // Half the overlap each, so neither unit is privileged by its index.
        const push = (minimum - distance) / 2 / distance;
        xs[a]! -= dx * push;
        zs[a]! -= dz * push;
        xs[b]! += dx * push;
        zs[b]! += dz * push;
      }
    }
  }

  for (let k = 0; k < count; k++) {
    const unit = state.units[k]!;
    if (unit.x === xs[k] && unit.z === zs[k]) continue;
    state.units[k] = { ...unit, x: xs[k]!, z: zs[k]! };
  }
}
