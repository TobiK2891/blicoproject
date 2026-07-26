import { Vector3, type Camera } from "three";
import { raycastTerrain, type Heightfield } from "@blico/shared";

/**
 * Picking units — against SIMULATION positions, not against meshes.
 *
 * `coords.ts` already made this argument for the ground: picking goes through the
 * heightfield because "it is exact, needs no BVH, works for chunks that have not been
 * built, and cannot disagree with the simulation about where the ground is." Every clause
 * applies to units too, and the last one is the important one — a pick that disagrees with
 * the sim selects a unit that is not where the player clicked.
 *
 * So there are no invisible hit volumes. The predecessor gave every troop and ship a
 * `CylinderGeometry` tagged with `userData.troopId` and raycast recursively over several
 * groups with a priority order buried in the loop. That means one `Mesh` per unit, which
 * rules out `InstancedMesh`, and it means the hit volume can drift from the position.
 *
 * ## Screen space, not a world-space ray
 *
 * A unit is picked if its projected centre lands within a pixel tolerance of the cursor.
 * That is what keeps a 7 m unit clickable at every zoom level: a world-space radius test
 * that feels right at 200 m is a sub-pixel target at 4 000 m. This is why real-time
 * strategy games pick in screen space.
 *
 * ## Two details that matter
 *
 * Each unit is projected at ITS OWN ground height. The predecessor projected through a
 * single fixed `SHIP_SELECT_PROJECT_Y`; on 600 m relief that is hundreds of metres out and
 * mis-selects. And the winning candidate gets ONE occlusion raycast, because a pure
 * screen-space test happily selects a unit standing behind a mountain.
 */

export interface PickTarget {
  id: number;
  x: number;
  /** World height of the point to project — the unit's own ground level plus a lift. */
  y: number;
  z: number;
}

/**
 * Pointer tolerance in CSS pixels.
 *
 * Generous on purpose: at maximum zoom a 7 m unit subtends well under a pixel, and a
 * tolerance smaller than the target makes selection feel broken before it feels precise.
 */
export const PICK_RADIUS_PX = 18;

/** Reused projection scratch. Module-level and never retained. */
const _projected = new Vector3();

/** Project a world point to CSS pixels within `dom`. Returns null when behind the camera. */
function project(
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  camera: Camera,
): { px: number; py: number; depth: number } | null {
  _projected.set(x, y, z).project(camera);
  // `z` outside [-1, 1] after projection is outside the frustum in depth — behind the
  // camera or past the far plane. Without this a unit behind the viewer projects to a
  // mirrored on-screen position and becomes clickable.
  if (_projected.z < -1 || _projected.z > 1) return null;
  return {
    px: (_projected.x * 0.5 + 0.5) * width,
    py: (-_projected.y * 0.5 + 0.5) * height,
    depth: _projected.z,
  };
}

/**
 * Is a world point hidden behind terrain from the camera's viewpoint?
 *
 * One raycast, run only for the candidate that already won the screen-space test — so a
 * click costs a single terrain march rather than one per unit. Reuses the existing
 * primitive, whose own header calls itself the natural line-of-sight tool.
 */
function occluded(
  target: PickTarget,
  camera: Camera,
  field: Heightfield,
  lift: number,
): boolean {
  const ox = camera.position.x;
  const oy = camera.position.y;
  const oz = camera.position.z;
  const dx = target.x - ox;
  const dy = target.y + lift - oy;
  const dz = target.z - oz;
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (distance < 1e-3) return false;
  const hit = raycastTerrain(field, ox, oy, oz, dx / distance, dy / distance, dz / distance);
  if (!hit) return false;
  const hx = hit.x - ox;
  const hy = hit.y - oy;
  const hz = hit.z - oz;
  const hitDistance = Math.sqrt(hx * hx + hy * hy + hz * hz);
  // A small slack so a unit standing ON a slope is not occluded by the very ground it
  // stands on, which the ray grazes on the way in.
  return hitDistance < distance - 4;
}

export interface PickOpts {
  /** Metres above the unit's ground position to aim the occlusion ray at. */
  occlusionLift?: number;
  /** Skip the occlusion test — useful for a marquee, where it costs one ray per hit. */
  skipOcclusion?: boolean;
}

/**
 * The nearest target to a screen position, or null.
 *
 * Ties break by camera depth, so a unit in front wins over one behind it at the same
 * screen position.
 */
export function pickAtScreen(
  clientX: number,
  clientY: number,
  dom: HTMLElement,
  camera: Camera,
  targets: readonly PickTarget[],
  field: Heightfield,
  opts: PickOpts = {},
): number | null {
  const rect = dom.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const limit = PICK_RADIUS_PX * PICK_RADIUS_PX;

  let bestId: number | null = null;
  let bestDistance = 0;
  let bestDepth = 0;
  for (const target of targets) {
    const p = project(target.x, target.y, target.z, rect.width, rect.height, camera);
    if (!p) continue;
    const dx = p.px - x;
    const dy = p.py - y;
    const distance = dx * dx + dy * dy;
    if (distance > limit) continue;
    if (bestId !== null && distance >= bestDistance && p.depth >= bestDepth) continue;
    bestId = target.id;
    bestDistance = distance;
    bestDepth = p.depth;
  }

  if (bestId === null || opts.skipOcclusion) return bestId;
  const winner = targets.find((t) => t.id === bestId)!;
  return occluded(winner, camera, field, opts.occlusionLift ?? 4) ? null : bestId;
}

/**
 * Every target whose projected centre falls inside a client-space rectangle.
 *
 * No occlusion test: a marquee across a mountain range would cost one terrain march per
 * unit inside it, and dragging a box is a coarse gesture where selecting a unit just
 * behind a ridge is closer to what the player meant than dropping it.
 */
export function pickInRect(
  rect: { minX: number; minY: number; maxX: number; maxY: number },
  dom: HTMLElement,
  camera: Camera,
  targets: readonly PickTarget[],
): number[] {
  const bounds = dom.getBoundingClientRect();
  const minX = rect.minX - bounds.left;
  const maxX = rect.maxX - bounds.left;
  const minY = rect.minY - bounds.top;
  const maxY = rect.maxY - bounds.top;

  const out: number[] = [];
  for (const target of targets) {
    const p = project(target.x, target.y, target.z, bounds.width, bounds.height, camera);
    if (!p) continue;
    if (p.px < minX || p.px > maxX || p.py < minY || p.py > maxY) continue;
    out.push(target.id);
  }
  return out;
}
