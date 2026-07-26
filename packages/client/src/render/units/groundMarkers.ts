import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Line,
  LineBasicMaterial,
  LineLoop,
} from "three";
import type { GroundSampler } from "../core/models";

/**
 * Selection rings and order markers — lines that follow the ground.
 *
 * ## Why not flat rings and flat decals
 *
 * A flat `RingGeometry` laid at a single height intersects the terrain as soon as the slope
 * exceeds a few degrees: half the ring disappears into the hillside and the other half
 * floats. This terrain has 600 m of relief and `MAX_WALK_SLOPE` is 0.75, so "a few degrees"
 * is most of the map.
 *
 * The fix is the pattern `MapCanvas.placeCursor` already established for the brush cursor:
 * a `Line` whose every vertex is sampled from the heightfield and lifted a little, with the
 * position buffer reused and `needsUpdate` set. Both classes here share it, because writing
 * it twice is how the two would eventually disagree about the lift.
 */

/** Metres above the surface, to avoid z-fighting with the terrain. */
const LIFT = 1.2;

/** Segments per selection ring. 24 reads as circular at any zoom this camera allows. */
const RING_SEGMENTS = 24;

/**
 * Rewrite a line's vertices to follow the ground.
 *
 * `points` are world x/z pairs; y comes from the sampler. The buffer is reused, so this
 * allocates nothing per frame.
 */
function traceGround(
  line: Line,
  points: readonly (readonly [number, number])[],
  groundAt: GroundSampler,
): void {
  const attribute = line.geometry.getAttribute("position") as BufferAttribute;
  const array = attribute.array as Float32Array;
  for (let k = 0; k < points.length; k++) {
    const [x, z] = points[k]!;
    array[k * 3] = x;
    array[k * 3 + 1] = groundAt(x, z) + LIFT;
    array[k * 3 + 2] = z;
  }
  attribute.needsUpdate = true;
  line.geometry.setDrawRange(0, points.length);
  // Units and markers move, so a cached bounding sphere would cull them wrongly.
  line.geometry.computeBoundingSphere();
}

function makeLine(maxPoints: number, colour: number, loop: boolean): Line {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(maxPoints * 3), 3));
  const material = new LineBasicMaterial({ color: colour, transparent: true, opacity: 0.9 });
  const line = loop ? new LineLoop(geometry, material) : new Line(geometry, material);
  line.frustumCulled = false;
  return line;
}

/** Circle offsets, computed once. Trigonometry is fine here — this is render code. */
const RING_OFFSETS: readonly (readonly [number, number])[] = Array.from(
  { length: RING_SEGMENTS },
  (_, k) => {
    const angle = (k / RING_SEGMENTS) * Math.PI * 2;
    return [Math.cos(angle), Math.sin(angle)] as const;
  },
);

export interface SelectionRingsOpts {
  colour: number;
  /** Ring radius in metres. */
  radius: number;
}

/** One terrain-hugging ring per selected unit. */
export class SelectionRings {
  readonly group = new Group();
  private readonly pool: Line[] = [];
  private readonly opts: SelectionRingsOpts;
  private readonly scratch: [number, number][] = RING_OFFSETS.map(() => [0, 0]);

  constructor(opts: SelectionRingsOpts) {
    this.opts = opts;
  }

  /** Draw a ring around each position. Pool grows on demand and never shrinks. */
  update(
    positions: readonly { x: number; z: number }[],
    groundAt: GroundSampler,
  ): void {
    while (this.pool.length < positions.length) {
      const line = makeLine(RING_SEGMENTS, this.opts.colour, true);
      this.pool.push(line);
      this.group.add(line);
    }
    for (let k = 0; k < this.pool.length; k++) {
      const line = this.pool[k]!;
      const at = positions[k];
      line.visible = at !== undefined;
      if (!at) continue;
      for (let s = 0; s < RING_OFFSETS.length; s++) {
        const [cx, cz] = RING_OFFSETS[s]!;
        this.scratch[s]![0] = at.x + cx * this.opts.radius;
        this.scratch[s]![1] = at.z + cz * this.opts.radius;
      }
      traceGround(line, this.scratch, groundAt);
    }
  }

  dispose(): void {
    for (const line of this.pool) {
      this.group.remove(line);
      line.geometry.dispose();
      (line.material as LineBasicMaterial).dispose();
    }
    this.pool.length = 0;
  }
}

/** A destination and the route queued behind it, for one unit. */
export interface OrderMarker {
  /** Waypoints still ahead, in world metres. Empty for an idle unit. */
  path: readonly { x: number; z: number }[];
  /** Where the unit is now, so the first leg starts from it. */
  fromX: number;
  fromZ: number;
}

export interface OrderMarkersOpts {
  colour: number;
  /** Radius of the destination diamond, in metres. */
  markerRadius: number;
  /** Longest route drawn, in waypoints. Beyond this the tail is dropped. */
  maxWaypoints?: number;
}

/**
 * Destination markers plus the polyline through queued waypoints.
 *
 * Deliberately NOT a path preview in the pathfinding sense — it draws the route the
 * simulation actually assigned, which it can only do because the sim hands the polyline
 * back. Drawing a straight line to the target instead would be a picture that lies as soon
 * as anything is in the way.
 */
export class OrderMarkers {
  readonly group = new Group();
  private readonly routes: Line[] = [];
  private readonly diamonds: Line[] = [];
  private readonly opts: OrderMarkersOpts;
  private readonly maxWaypoints: number;

  constructor(opts: OrderMarkersOpts) {
    this.opts = opts;
    this.maxWaypoints = opts.maxWaypoints ?? 64;
  }

  update(markers: readonly OrderMarker[], groundAt: GroundSampler): void {
    while (this.routes.length < markers.length) {
      const route = makeLine(this.maxWaypoints + 1, this.opts.colour, false);
      const diamond = makeLine(4, this.opts.colour, true);
      this.routes.push(route);
      this.diamonds.push(diamond);
      this.group.add(route);
      this.group.add(diamond);
    }

    for (let k = 0; k < this.routes.length; k++) {
      const route = this.routes[k]!;
      const diamond = this.diamonds[k]!;
      const marker = markers[k];
      const active = marker !== undefined && marker.path.length > 0;
      route.visible = active;
      diamond.visible = active;
      if (!marker || !active) continue;

      const points: [number, number][] = [[marker.fromX, marker.fromZ]];
      const limit = Math.min(marker.path.length, this.maxWaypoints);
      for (let p = 0; p < limit; p++) {
        const point = marker.path[p]!;
        points.push([point.x, point.z]);
      }
      traceGround(route, points, groundAt);

      // A diamond at the final waypoint. Four points as a loop, rotated 45° so it does not
      // read as an axis-aligned box lying on the ground.
      const end = marker.path[marker.path.length - 1]!;
      const r = this.opts.markerRadius;
      traceGround(
        diamond,
        [
          [end.x, end.z - r],
          [end.x + r, end.z],
          [end.x, end.z + r],
          [end.x - r, end.z],
        ],
        groundAt,
      );
    }
  }

  dispose(): void {
    for (const line of [...this.routes, ...this.diamonds]) {
      this.group.remove(line);
      line.geometry.dispose();
      (line.material as LineBasicMaterial).dispose();
    }
    this.routes.length = 0;
    this.diamonds.length = 0;
  }
}
