import { Raycaster, Vector2, Vector3, type Camera } from "three";
import { raycastSeaLevel, raycastTerrain, type Heightfield, type TerrainHit } from "@blico/shared";

/**
 * Screen-to-world picking.
 *
 * COORDINATE CONVENTION, in one place so a mirror bug is impossible:
 * world `(x, y, z)` is metres, `y` is up, and sea level is `y = 0` (ADR 0009).
 * The heightfield's `(x, z)` are the same metres — there is no separate map
 * space to convert from, which the predecessor needed (its editor `y` became
 * world `z`).
 *
 * Picking goes through the heightfield, not the rendered meshes: it is exact,
 * needs no BVH, works for chunks that have not been built, and cannot disagree
 * with the simulation about where the ground is.
 */

const _ray = new Raycaster();
const _ndc = new Vector2();

/** Camera ray for a screen position, in world space. Reused, do not retain. */
const _origin = new Vector3();
const _direction = new Vector3();

interface CameraRay {
  origin: Vector3;
  direction: Vector3;
}

/** Build the world-space camera ray through a client-space screen point. */
export function screenRay(
  clientX: number,
  clientY: number,
  dom: HTMLElement,
  camera: Camera,
): CameraRay {
  const r = dom.getBoundingClientRect();
  _ndc.set(((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1));
  _ray.setFromCamera(_ndc, camera);
  _origin.copy(_ray.ray.origin);
  _direction.copy(_ray.ray.direction);
  return { origin: _origin, direction: _direction };
}

/**
 * The terrain point under the cursor, or null when the ray leaves the map without
 * touching ground. This is what every brush uses — casting against the water
 * plane instead lands the cursor sideways of the pointer as soon as terrain rises.
 */
export function screenToTerrain(
  clientX: number,
  clientY: number,
  dom: HTMLElement,
  camera: Camera,
  field: Heightfield,
): TerrainHit | null {
  const { origin, direction } = screenRay(clientX, clientY, dom, camera);
  return raycastTerrain(
    field,
    origin.x,
    origin.y,
    origin.z,
    direction.x,
    direction.y,
    direction.z,
  );
}

/**
 * The water-surface point under the cursor (y = 0), or null. Used where there is
 * no terrain to hit — pointing at open ocean, and framing the camera target.
 */
export function screenToSeaLevel(
  clientX: number,
  clientY: number,
  dom: HTMLElement,
  camera: Camera,
): { x: number; z: number } | null {
  const { origin, direction } = screenRay(clientX, clientY, dom, camera);
  return raycastSeaLevel(
    origin.x,
    origin.y,
    origin.z,
    direction.x,
    direction.y,
    direction.z,
  );
}

/**
 * Terrain if the ray hits it, otherwise the water plane. The pick a tool wants
 * when "somewhere on the map" is good enough — placing a spawn, panning to a
 * point, reading a coordinate.
 */
export function screenToGround(
  clientX: number,
  clientY: number,
  dom: HTMLElement,
  camera: Camera,
  field: Heightfield,
): { x: number; y: number; z: number } | null {
  const hit = screenToTerrain(clientX, clientY, dom, camera, field);
  if (hit) return { x: hit.x, y: hit.y, z: hit.z };
  const sea = screenToSeaLevel(clientX, clientY, dom, camera);
  return sea ? { x: sea.x, y: 0, z: sea.z } : null;
}

/** Nearest heightfield vertex to a world position, clamped into the field. */
export function worldToVertex(
  field: Heightfield,
  x: number,
  z: number,
): { i: number; j: number } {
  const i = Math.round(x / field.cellSize);
  const j = Math.round(z / field.cellSize);
  const max = field.size - 1;
  return {
    i: i < 0 ? 0 : i > max ? max : i,
    j: j < 0 ? 0 : j > max ? max : j,
  };
}

/** World position of a heightfield vertex (y from the field). */
export function vertexToWorld(field: Heightfield, i: number, j: number): Vector3 {
  return new Vector3(i * field.cellSize, field.data[j * field.size + i] ?? 0, j * field.cellSize);
}
