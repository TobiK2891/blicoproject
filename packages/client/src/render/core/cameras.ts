import { OrthographicCamera, PerspectiveCamera } from "three";
import type { Vector3 } from "three";
import { MapControls } from "three/addons/controls/MapControls.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { SKY_RADIUS_FACTOR } from "./renderer";

/**
 * Two cameras: a free-orbit RTS perspective for viewing and a locked top-down
 * orthographic for precise editing. Ported from the predecessor; the one real
 * change is that the minimum zoom distance is now ABSOLUTE.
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

/** Free-orbit RTS perspective camera, framed on the whole map. */
export function createViewCamera(aspect: number, extent: number): PerspectiveCamera {
  const cam = new PerspectiveCamera(55, aspect, Math.max(1, extent * 0.002), farPlaneFor(extent));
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
