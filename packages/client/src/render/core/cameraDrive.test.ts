/**
 * `CameraDrive` is listener-free and framework-free precisely so it can be tested
 * without a DOM: feed it input state, call `update`, inspect the camera.
 *
 * Three of these guard mistakes made while writing it, which is why they exist:
 * the camera drifting past a clamped target, a diagonal moving √2 too fast, and a
 * held key surviving a window blur.
 */

import { describe, expect, it } from "vitest";
import { PerspectiveCamera, Vector3 } from "three";
import { CameraDrive, type OrbitTarget } from "./cameraDrive";

const EXTENT = 8192;

/**
 * A rig satisfying `OrbitTarget` — the one property `CameraDrive` touches. No cast
 * needed, which is the point of that interface: a full `MapControls` would drag in a
 * DOM element and a whole event system for a class that only moves a `Vector3`.
 */
function makeRig(targetX = EXTENT / 2, targetZ = EXTENT / 2, height = 1000) {
  const camera = new PerspectiveCamera(55, 16 / 9, 1, 100000);
  const controls: OrbitTarget = { target: new Vector3(targetX, 0, targetZ) };
  // Looking north (toward -z) from the south, at `height` above the ground.
  camera.position.set(targetX, height, targetZ + height);
  return { camera, controls };
}

describe("keyboard panning", () => {
  it("moves target and camera by the same amount, so the framing is preserved", () => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    const beforeOffset = camera.position.clone().sub(controls.target);

    drive.setKey("KeyW", true);
    expect(drive.update(0.1, camera, controls)).toBe(true);

    const afterOffset = camera.position.clone().sub(controls.target);
    expect(afterOffset.x).toBeCloseTo(beforeOffset.x, 6);
    expect(afterOffset.y).toBeCloseTo(beforeOffset.y, 6);
    expect(afterOffset.z).toBeCloseTo(beforeOffset.z, 6);
  });

  it("pans along the camera's own axes, not the world's", () => {
    // The camera looks north, so W must decrease z.
    const north = makeRig();
    const driveN = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    driveN.setKey("KeyW", true);
    driveN.update(0.1, north.camera, north.controls);
    expect(north.controls.target.z).toBeLessThan(EXTENT / 2);
    expect(north.controls.target.x).toBeCloseTo(EXTENT / 2, 6);

    // Rotate the camera to look EAST (from the west side). W must now increase x.
    const east = makeRig();
    east.camera.position.set(EXTENT / 2 - 1000, 1000, EXTENT / 2);
    const driveE = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    driveE.setKey("KeyW", true);
    driveE.update(0.1, east.camera, east.controls);
    expect(east.controls.target.x).toBeGreaterThan(EXTENT / 2);
    expect(east.controls.target.z).toBeCloseTo(EXTENT / 2, 6);
  });

  it("does not make a diagonal faster than a straight line", () => {
    const straight = makeRig();
    const dS = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    dS.setKey("KeyW", true);
    dS.update(0.1, straight.camera, straight.controls);
    const straightDistance = straight.controls.target.distanceTo(
      new Vector3(EXTENT / 2, 0, EXTENT / 2),
    );

    const diagonal = makeRig();
    const dD = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    dD.setKey("KeyW", true);
    dD.setKey("KeyD", true);
    dD.update(0.1, diagonal.camera, diagonal.controls);
    const diagonalDistance = diagonal.controls.target.distanceTo(
      new Vector3(EXTENT / 2, 0, EXTENT / 2),
    );

    expect(diagonalDistance).toBeCloseTo(straightDistance, 4);
  });

  it("scales speed with zoom, so panning feels constant on screen", () => {
    const near = makeRig(EXTENT / 2, EXTENT / 2, 200);
    const far = makeRig(EXTENT / 2, EXTENT / 2, 2000);
    for (const rig of [near, far]) {
      const d = new CameraDrive({ extent: EXTENT, edgeScroll: false });
      d.setKey("KeyW", true);
      d.update(0.1, rig.camera, rig.controls);
    }
    const nearMoved = EXTENT / 2 - near.controls.target.z;
    const farMoved = EXTENT / 2 - far.controls.target.z;
    expect(farMoved).toBeGreaterThan(nearMoved * 5);
  });

  it("stops the camera at the border instead of letting it drift past", () => {
    // The bug this exists for: the target clamps to the map, but adding the REQUESTED
    // delta to the camera would slide the view off into the ocean while the target
    // stood still. Hold a key against the edge for a long time and check both stop.
    const { camera, controls } = makeRig(EXTENT / 2, 20);
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    drive.setKey("KeyW", true);
    for (let k = 0; k < 200; k++) drive.update(0.1, camera, controls);

    expect(controls.target.z).toBe(0);
    // The camera keeps its offset from the pinned target — it has not run away.
    expect(camera.position.z - controls.target.z).toBeCloseTo(1000, 3);
  });

  it("reports no movement on an idle frame", () => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    expect(drive.update(0.1, camera, controls)).toBe(false);
  });
});

describe("edge scrolling", () => {
  const rigAt = (x: number, y: number, opts?: { down?: boolean; overWorld?: boolean }) => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT });
    drive.setPointer(x, y, 1280, 720, opts?.overWorld ?? true);
    if (opts?.down) drive.setPointerDown(true);
    const moved = drive.update(0.1, camera, controls);
    return { moved, camera, controls };
  };

  it("pans when the pointer sits in the band", () => {
    expect(rigAt(2, 360).moved).toBe(true);
    expect(rigAt(1278, 360).moved).toBe(true);
    expect(rigAt(640, 1).moved).toBe(true);
    expect(rigAt(640, 719).moved).toBe(true);
  });

  it("does nothing in the middle of the screen", () => {
    expect(rigAt(640, 360).moved).toBe(false);
  });

  it("is suppressed while a button is held, so a marquee drag cannot pan", () => {
    expect(rigAt(2, 360, { down: true }).moved).toBe(false);
  });

  it("is suppressed when the pointer is over a HUD panel", () => {
    expect(rigAt(2, 360, { overWorld: false }).moved).toBe(false);
  });

  it("is suppressed when the window has lost focus", () => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT });
    drive.setPointer(2, 360, 1280, 720, true);
    drive.setWindowFocused(false);
    expect(drive.update(0.1, camera, controls)).toBe(false);
  });

  it("can be turned off as a setting", () => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT });
    drive.setPointer(2, 360, 1280, 720, true);
    drive.setEdgeScroll(false);
    expect(drive.update(0.1, camera, controls)).toBe(false);
  });

  it("ramps with depth into the band rather than switching on hard", () => {
    const shallow = rigAt(EDGE_INNER, 360);
    const deep = rigAt(0, 360);
    const shallowMoved = Math.abs(shallow.controls.target.x - EXTENT / 2);
    const deepMoved = Math.abs(deep.controls.target.x - EXTENT / 2);
    expect(deepMoved).toBeGreaterThan(shallowMoved);
  });
});

/** One pixel inside the 12 px band, so the ramp is near its minimum. */
const EDGE_INNER = 11;

describe("held keys and focus", () => {
  it("forgets held keys on focus loss, so the camera cannot pan forever", () => {
    // A keydown whose keyup is swallowed by alt-tab used to leave the camera panning
    // until the user pressed and released the key again.
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    drive.setKey("KeyW", true);
    drive.setWindowFocused(false);
    drive.setWindowFocused(true);
    expect(drive.update(0.1, camera, controls)).toBe(false);
  });

  it("ignores keys it does not bind", () => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    drive.setKey("KeyZ", true);
    expect(drive.update(0.1, camera, controls)).toBe(false);
  });
});

describe("focusOn", () => {
  it("centres the target and carries the camera, preserving height and angle", () => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    const beforeOffset = camera.position.clone().sub(controls.target);

    drive.focusOn(1000, 2000, camera, controls);

    expect(controls.target.x).toBeCloseTo(1000, 6);
    expect(controls.target.z).toBeCloseTo(2000, 6);
    const afterOffset = camera.position.clone().sub(controls.target);
    expect(afterOffset.x).toBeCloseTo(beforeOffset.x, 6);
    expect(afterOffset.y).toBeCloseTo(beforeOffset.y, 6);
    expect(afterOffset.z).toBeCloseTo(beforeOffset.z, 6);
  });

  it("clamps to the map and still keeps the camera's offset", () => {
    const { camera, controls } = makeRig();
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    const beforeOffset = camera.position.clone().sub(controls.target);

    drive.focusOn(-5000, EXTENT + 5000, camera, controls);

    expect(controls.target.x).toBe(0);
    expect(controls.target.z).toBe(EXTENT);
    const afterOffset = camera.position.clone().sub(controls.target);
    expect(afterOffset.x).toBeCloseTo(beforeOffset.x, 6);
    expect(afterOffset.z).toBeCloseTo(beforeOffset.z, 6);
  });
});

describe("azimuth reset", () => {
  it("eases the camera back to due north and then stops", () => {
    const { camera, controls } = makeRig();
    // Put the camera due EAST of the target: azimuth = +PI/2.
    camera.position.set(controls.target.x + 1000, 1000, controls.target.z);
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    drive.resetAzimuth();

    let frames = 0;
    while (drive.update(1 / 60, camera, controls) && frames < 600) frames++;
    expect(frames).toBeLessThan(600);

    // Assert the ANGLE, not an offset in metres: the ease stops at an angular
    // epsilon, so the residual x-offset scales with the orbit radius and a metre
    // tolerance would be a different test on every zoom level.
    const dx = camera.position.x - controls.target.x;
    const dz = camera.position.z - controls.target.z;
    expect(Math.abs(Math.atan2(dx, dz))).toBeLessThan(0.01);
    // North means the camera sits on +z from the target, looking toward -z.
    expect(dz).toBeGreaterThan(900);
    // Height and orbit radius are untouched — only the azimuth changed.
    expect(camera.position.y).toBeCloseTo(1000, 6);
    expect(camera.position.distanceTo(controls.target)).toBeCloseTo(
      Math.sqrt(1000 * 1000 + 1000 * 1000),
      3,
    );
  });

  it("can be cancelled, as a manual rotation must", () => {
    const { camera, controls } = makeRig();
    camera.position.set(controls.target.x + 1000, 1000, controls.target.z);
    const drive = new CameraDrive({ extent: EXTENT, edgeScroll: false });
    drive.resetAzimuth();
    drive.cancelAzimuthReset();
    expect(drive.update(1 / 60, camera, controls)).toBe(false);
  });
});
