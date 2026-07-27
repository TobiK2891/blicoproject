import { MOUSE, OrthographicCamera, PerspectiveCamera } from "three";
import type { Vector3 } from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SKY_RADIUS_FACTOR } from "./renderer";

/**
 * Three presets: a free-orbit perspective for viewing, a locked top-down
 * orthographic for precise editing, and the in-match RTS variant.
 *
 * Ported from the predecessor; the real changes are that the minimum zoom distance
 * is now ABSOLUTE, and that the match preset gives up two mouse buttons to gameplay.
 */

/**
 * Closest the orbit camera may come to its target, in metres. Absolute, not a
 * fraction of the map: the predecessor used `span * 0.04`, which on a 16 km map
 * would stop the camera 650 m up and make it impossible to look at anything
 * closely on exactly the maps where detail matters most.
 */
const MIN_ORBIT_DISTANCE = 50;

/** Far plane must clear the sky dome's far side, or the background renders black. */
function farPlaneFor(extent: number): number {
  return extent * (1.5 + SKY_RADIUS_FACTOR) * 1.05;
}

/**
 * Near plane in metres, ABSOLUTE.
 *
 * It used to be `max(1, extent * 0.002)`, which is 16.4 m on an 8 km map and 32.8 m on a 16 km one —
 * and that is a visible defect, not a subtlety. The camera may orbit as close as 50 m at 18° above
 * the horizon, which puts the ground a few metres in front of it; everything nearer than the near
 * plane is clipped, so the lower part of the screen showed the sky straight through the hill in
 * front of the camera, bounded by a dead-straight horizontal edge. (A near plane IS a plane, which
 * is what makes that edge diagnostic.)
 *
 * One metre. People are 1.60 m tall and buildings start at 4 m, so anything larger than about a
 * metre makes the whole close-up scale unviewable. The cost is depth precision: with a far plane
 * around 19 km the ratio is ~19 000, which resolves to roughly a metre at the 4 km the match camera
 * can reach — far coarser than the 16 m terrain grid, so nothing z-fights.
 */
const NEAR_PLANE_M = 1;

/** Free-orbit RTS perspective camera, framed on the whole map. */
export function createViewCamera(aspect: number, extent: number): PerspectiveCamera {
  const cam = new PerspectiveCamera(55, aspect, NEAR_PLANE_M, farPlaneFor(extent));
  cam.position.set(extent / 2, extent * 0.55, extent / 2 + extent * 0.55);
  cam.lookAt(extent / 2, 0, extent / 2);
  return cam;
}

export function createViewControls(
  cam: PerspectiveCamera,
  dom: HTMLElement,
  extent: number,
): MapControls {
  const c = new MapControls(cam, dom);
  c.enableDamping = true;
  c.dampingFactor = 0.08;
  c.zoomToCursor = true;
  c.minDistance = MIN_ORBIT_DISTANCE;
  c.maxDistance = extent * 1.5;
  c.minPolarAngle = 0.05;
  c.maxPolarAngle = 1.25; // < PI/2 keeps the camera above the horizon
  c.target.set(extent / 2, 0, extent / 2);
  c.update();
  return c;
}

/**
 * How far out the match camera may zoom, as a fraction of the map, and its hard cap
 * in metres.
 *
 * Deliberately much tighter than the editor's `extent * 1.5`. Zooming out to see a
 * 16 km map makes a 7 m settler group sub-pixel, so "zoom all the way out to find
 * your units" — the predecessor's only reconnaissance gesture, because it had no
 * minimap — stops being useful anyway. The minimap replaces it, and capping the zoom
 * keeps the world at a scale where a unit is something you can actually click.
 */
const MATCH_MAX_DISTANCE_FRACTION = 0.55;
const MATCH_MAX_DISTANCE_M = 4000;

/**
 * In-match controls.
 *
 * The camera gives up LEFT and RIGHT entirely: LEFT is the selection marquee, RIGHT
 * issues orders. That is the RTS convention, and it is also a fix. The predecessor
 * bound RIGHT to PAN and therefore had to disambiguate "order" from "pan" on every
 * single right-click, by distance travelled — so a shaky hand lost the order.
 *
 * What replaces right-drag panning: edge scrolling, keyboard pan and minimap drag
 * (see `cameraDrive.ts`). Those three were exactly what the predecessor lacked, so
 * this trades a gesture nobody needs for three that were missed.
 */
export function createMatchControls(
  cam: PerspectiveCamera,
  dom: HTMLElement,
  extent: number,
): MapControls {
  const c = new MapControls(cam, dom);
  c.enableDamping = true;
  c.dampingFactor = 0.08;
  c.zoomToCursor = true;
  c.minDistance = MIN_ORBIT_DISTANCE;
  c.maxDistance = Math.min(extent * MATCH_MAX_DISTANCE_FRACTION, MATCH_MAX_DISTANCE_M);
  c.minPolarAngle = 0.05;
  c.maxPolarAngle = 1.25; // < PI/2 keeps the camera above the horizon
  // MapControls defaults to LEFT: PAN. Setting it to null is what frees the button
  // for the marquee — without this, a drag pans the camera instead of selecting.
  c.mouseButtons = { LEFT: null, MIDDLE: MOUSE.ROTATE, RIGHT: null };
  c.target.set(extent / 2, 0, extent / 2);
  c.update();
  return c;
}

/** Top-down orthographic camera for locked edit mode. */
export function createEditCamera(
  width: number,
  height: number,
  extent: number,
): OrthographicCamera {
  const half = extent * 0.55;
  const aspect = width / height || 1;
  const cam = new OrthographicCamera(
    -half * aspect,
    half * aspect,
    half,
    -half,
    Math.max(1, extent * 0.002),
    farPlaneFor(extent),
  );
  // Screen-up becomes map -z, so the top-down view matches the overlay maps.
  cam.up.set(0, 0, -1);
  cam.position.set(extent / 2, extent, extent / 2);
  cam.lookAt(extent / 2, 0, extent / 2);
  return cam;
}

export function createEditControls(
  cam: OrthographicCamera,
  dom: HTMLElement,
  extent: number,
): OrbitControls {
  const c = new OrbitControls(cam, dom);
  // enableRotate = false preserves the straight-down orientation. Do NOT clamp
  // the polar angle to 0 instead: OrbitControls treats camera.up = (0,0,-1) as
  // its polar axis, so polar 0 would put the camera on the horizon.
  c.enableRotate = false;
  c.enableDamping = true;
  c.dampingFactor = 0.08;
  c.zoomToCursor = true;
  c.target.set(extent / 2, 0, extent / 2);
  c.update();
  return c;
}

/** Clamp a controls target to the map footprint so the view cannot drift off. */
export function clampTarget(target: Vector3, extent: number): void {
  target.x = Math.max(0, Math.min(extent, target.x));
  target.z = Math.max(0, Math.min(extent, target.z));
}
