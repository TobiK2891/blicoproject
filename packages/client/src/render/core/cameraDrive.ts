import { Vector3, type PerspectiveCamera } from "three";
import { clampTarget } from "./cameras";

/**
 * Everything the match camera does that `MapControls` does not: edge scrolling,
 * keyboard panning, jumping to a point, and easing the azimuth back to north.
 *
 * These three gestures are the fix for the predecessor's single biggest usability
 * hole. It had NO edge scrolling, NO keyboard pan and NO way to jump the camera to
 * anything — navigation was right-drag pan, WASD-as-a-nudge and the wheel, so finding
 * your own units meant zooming all the way out. Verified: zero hits for
 * minimap/radar/focus/bookmark across the whole repo.
 *
 * Deliberately framework-free and listener-free: it holds input STATE, and the caller
 * feeds it from its own DOM handlers. That keeps it unit-testable (no jsdom events
 * needed) and means one class can serve both the canvas and the minimap.
 *
 * ## Two things that are easy to get wrong, and why they are done this way
 *
 * **Pan speed scales with distance to the target**, not with a fixed metres-per-second.
 * A fixed rate feels glacial when zoomed out and frantic when zoomed in; scaling by
 * distance makes it constant in *screen* terms, which is what the hand expects.
 *
 * **Panning is screen-relative**, along the camera's own forward and right axes
 * projected onto the ground — not along world X/Z. Azimuth is free in a match, so
 * world-axis panning means "W" walks sideways after you rotate, which reads as broken.
 */

/** Width of the edge-scroll band, in CSS pixels. */
const EDGE_BAND_PX = 12;

/** Pan speed as a fraction of the camera's distance-to-target, per second. */
const PAN_RATE = 0.9;

/** Fraction of the remaining azimuth error removed per second by `resetAzimuth`. */
const AZIMUTH_EASE_RATE = 6;

/** Below this many radians the azimuth ease is finished. */
const AZIMUTH_EPSILON = 0.002;

/** Keys that pan, mapped to a screen-space direction. */
const PAN_KEYS: Record<string, readonly [right: number, forward: number]> = {
  KeyW: [0, 1],
  KeyS: [0, -1],
  KeyA: [-1, 0],
  KeyD: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};

export interface CameraDriveOpts {
  extent: number;
  /** Set false to disable edge scrolling. A user setting — see `setEdgeScroll`. */
  edgeScroll?: boolean;
}

/**
 * The only part of `MapControls` this class touches.
 *
 * Typed as its own interface rather than importing `MapControls`, because naming the
 * one property makes the coupling explicit: this class moves the orbit TARGET and the
 * camera together, and everything else about the controls — damping, zoom, rotation —
 * stays theirs. `MapControls` satisfies it structurally, so callers pass it directly.
 */
export interface OrbitTarget {
  readonly target: Vector3;
}

/**
 * Scratch vectors, reused across frames. Module-level and deliberately not retained
 * anywhere — the same convention `coords.ts` documents.
 */
const forward = new Vector3();
const right = new Vector3();
const delta = new Vector3();
const offset = new Vector3();

export class CameraDrive {
  private readonly extent: number;
  private edgeScroll: boolean;

  private readonly keys = new Set<string>();
  /** Pointer position in CSS px relative to the canvas, or null when outside it. */
  private pointer: { x: number; y: number; width: number; height: number } | null = null;
  private pointerOverWorld = false;
  private pointerDown = false;
  private focused = true;
  private azimuthGoal: number | null = null;

  constructor(opts: CameraDriveOpts) {
    this.extent = opts.extent;
    this.edgeScroll = opts.edgeScroll ?? true;
  }

  setEdgeScroll(enabled: boolean): void {
    this.edgeScroll = enabled;
  }

  /**
   * Record a key transition. The CALLER decides whether to forward it — in
   * particular it must not while a text input has focus, or typing in chat walks the
   * camera across the map.
   */
  setKey(code: string, down: boolean): void {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  /**
   * Drop all held keys.
   *
   * Not optional housekeeping: a `keydown` followed by the window losing focus never
   * receives its `keyup`, so without this the camera pans forever after the user
   * alt-tabs mid-stride. Call on `blur` and on focus loss.
   */
  clearKeys(): void {
    this.keys.clear();
  }

  /**
   * Pointer position for edge scrolling, in CSS px relative to the canvas.
   *
   * `overWorld` must be false when the pointer is over a HUD panel. The HUD's
   * `pointer-events` funnel gives the caller that for free: a `pointermove` that
   * reaches the canvas is over the world by definition, and one that does not means
   * a panel swallowed it.
   */
  setPointer(x: number, y: number, width: number, height: number, overWorld: boolean): void {
    this.pointer = { x, y, width, height };
    this.pointerOverWorld = overWorld;
  }

  clearPointer(): void {
    this.pointer = null;
    this.pointerOverWorld = false;
  }

  /** Suppresses edge scrolling: a marquee drag that reaches the edge must not pan. */
  setPointerDown(down: boolean): void {
    this.pointerDown = down;
  }

  setWindowFocused(focused: boolean): void {
    this.focused = focused;
    if (!focused) this.clearKeys();
  }

  /** Start easing the azimuth back to north. Cancelled by any manual rotation. */
  resetAzimuth(): void {
    this.azimuthGoal = 0;
  }

  cancelAzimuthReset(): void {
    this.azimuthGoal = null;
  }

  /**
   * Move the camera so it looks at `(x, z)`, keeping its current height and angle.
   *
   * Writes the target and translates the position by the SAME delta, then lets the
   * caller's `controls.update()` run in the same frame. Deliberately never `lookAt`:
   * that rewrites the camera's orientation behind `MapControls`' back, and the next
   * `update()` fights it — the camera visibly snaps back.
   *
   * Snaps rather than eases. A minimap click is a "take me there" instruction and an
   * animation makes it feel unresponsive; `MapControls`' damping already smooths the
   * residual motion.
   */
  focusOn(x: number, z: number, camera: PerspectiveCamera, controls: OrbitTarget): void {
    this.moveTargetTo(x, z, camera, controls);
  }

  /**
   * Move the target to an absolute point and carry the camera with it.
   *
   * The camera is translated by the delta the target ACTUALLY moved, measured after
   * clamping. Using the requested delta instead lets the camera keep sliding once the
   * target is pinned to the border — hold a pan key against the map edge and the view
   * drifts off into the ocean while the target sits still.
   */
  private moveTargetTo(
    x: number,
    z: number,
    camera: PerspectiveCamera,
    controls: OrbitTarget,
  ): boolean {
    const fromX = controls.target.x;
    const fromZ = controls.target.z;
    controls.target.x = x;
    controls.target.z = z;
    clampTarget(controls.target, this.extent);
    const movedX = controls.target.x - fromX;
    const movedZ = controls.target.z - fromZ;
    if (movedX === 0 && movedZ === 0) return false;
    camera.position.x += movedX;
    camera.position.z += movedZ;
    return true;
  }

  /**
   * Advance panning and any azimuth ease. Returns true if the camera moved, so the
   * caller can tell a user-driven change from an idle frame.
   *
   * `dt` is seconds since the previous call, and the caller should clamp it — a
   * backgrounded tab returns with a multi-second `dt` and would teleport the camera.
   */
  update(dt: number, camera: PerspectiveCamera, controls: OrbitTarget): boolean {
    let moved = false;

    // Screen-space basis: the camera's forward direction flattened onto the ground.
    forward.subVectors(controls.target, camera.position);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
    forward.normalize();
    // right = forward × up, with up = +Y.
    right.set(-forward.z, 0, forward.x);

    let dRight = 0;
    let dForward = 0;
    for (const code of this.keys) {
      const dir = PAN_KEYS[code];
      if (!dir) continue;
      dRight += dir[0];
      dForward += dir[1];
    }

    if (this.edgeScroll && this.focused && !this.pointerDown && this.pointerOverWorld) {
      const p = this.pointer;
      if (p) {
        // Ramp with depth into the band, so brushing the edge nudges and pressing
        // against it scrolls at full speed.
        if (p.x < EDGE_BAND_PX) dRight -= 1 - p.x / EDGE_BAND_PX;
        else if (p.x > p.width - EDGE_BAND_PX) dRight += 1 - (p.width - p.x) / EDGE_BAND_PX;
        if (p.y < EDGE_BAND_PX) dForward += 1 - p.y / EDGE_BAND_PX;
        else if (p.y > p.height - EDGE_BAND_PX) dForward -= 1 - (p.height - p.y) / EDGE_BAND_PX;
      }
    }

    if (dRight !== 0 || dForward !== 0) {
      // Normalise so a diagonal is not √2 faster than a straight line.
      const len = Math.sqrt(dRight * dRight + dForward * dForward);
      if (len > 1) {
        dRight /= len;
        dForward /= len;
      }
      const speed = PAN_RATE * camera.position.distanceTo(controls.target) * dt;
      delta.set(
        (right.x * dRight + forward.x * dForward) * speed,
        0,
        (right.z * dRight + forward.z * dForward) * speed,
      );
      moved =
        this.moveTargetTo(
          controls.target.x + delta.x,
          controls.target.z + delta.z,
          camera,
          controls,
        ) || moved;
    }

    if (this.azimuthGoal !== null) {
      offset.subVectors(camera.position, controls.target);
      const azimuth = Math.atan2(offset.x, offset.z);
      let error = this.azimuthGoal - azimuth;
      // Take the short way round.
      while (error > Math.PI) error -= Math.PI * 2;
      while (error < -Math.PI) error += Math.PI * 2;
      if (Math.abs(error) < AZIMUTH_EPSILON) {
        this.azimuthGoal = null;
      } else {
        // Exponential ease, framerate-independent.
        const step = error * Math.min(1, AZIMUTH_EASE_RATE * dt);
        const cos = Math.cos(step);
        const sin = Math.sin(step);
        const x = offset.x * cos + offset.z * sin;
        const z = -offset.x * sin + offset.z * cos;
        camera.position.set(controls.target.x + x, camera.position.y, controls.target.z + z);
        moved = true;
      }
    }

    return moved;
  }
}
