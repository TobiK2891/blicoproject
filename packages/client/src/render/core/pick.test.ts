/**
 * Picking a crowd, which is what a unit actually is now.
 *
 * These exist because of a real defect. Units were drawn at their authored 1.60 m and a settler
 * party became fifteen figures spread across its footprint, but the pick target stayed the party's
 * CENTRE with a fixed 24 px tolerance. Zoomed in, the crowd covers well over a hundred pixels — so
 * clicking a settler at the edge of his own group missed by 50 px and selected nothing, while the
 * player was plainly clicking a person. The panel said "Nothing selected" and there was no way to
 * found a settlement, because the button only exists when something is selected.
 *
 * The fix is that the tolerance grows with the target's projected size. What is worth testing is
 * exactly that: near the camera the group is generously clickable, and far away it falls back to
 * the pixel floor rather than shrinking to nothing.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { PerspectiveCamera } from "three";
import { createHeightfield, type Heightfield } from "@blico/shared";
import { PICK_RADIUS_PX, pickAtScreen, pickInRect, type PickTarget } from "./pick";

const VIEW_W = 1600;
const VIEW_H = 900;
/** Footprint radius of a settler party, in metres — the same number the input layer passes. */
const PARTY_RADIUS = 6;

/** A flat field at y = 0, so occlusion never interferes with what these tests are about. */
function flatField(): Heightfield {
  return createHeightfield(65, 16);
}

/** A stand-in for the canvas: `getBoundingClientRect` is all `pick` uses. */
function fakeDom(): HTMLElement {
  return {
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: VIEW_W,
      height: VIEW_H,
      right: VIEW_W,
      bottom: VIEW_H,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  } as unknown as HTMLElement;
}

/**
 * A camera looking straight down at `(x, z)` from `height` metres.
 *
 * Straight down keeps the projection trivial to reason about: the target lands dead centre, and a
 * horizontal offset in metres maps to a predictable pixel offset.
 */
function cameraAbove(x: number, z: number, height: number): PerspectiveCamera {
  const camera = new PerspectiveCamera(55, VIEW_W / VIEW_H, 1, 40_000);
  camera.position.set(x, height, z);
  camera.lookAt(x, 0, z);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

/** Pixels one metre subtends at `distance`, for this camera. Mirrors `toleranceFor`. */
function pixelsPerMetre(camera: PerspectiveCamera, distance: number): number {
  return (VIEW_H * 0.5) / Math.tan((camera.fov * Math.PI) / 360) / distance;
}

describe("picking a party", () => {
  let dom: HTMLElement;
  let field: Heightfield;

  beforeEach(() => {
    dom = fakeDom();
    field = flatField();
  });

  it("hits a click on the edge of the crowd, not only its centre", () => {
    // 120 m up: the party's 6 m radius projects to well over the 24 px floor, so the edge of the
    // group is a long way from its centre in pixels. THE regression this file exists for.
    const camera = cameraAbove(500, 500, 120);
    const target: PickTarget = { id: 7, x: 500, y: 0.8, z: 500, radius: PARTY_RADIUS };
    const edgePx = PARTY_RADIUS * pixelsPerMetre(camera, 120);
    expect(edgePx).toBeGreaterThan(PICK_RADIUS_PX);

    // Just inside the crowd's projected edge, and far outside the old fixed tolerance.
    const clickX = VIEW_W / 2 + edgePx * 0.9;
    expect(pickAtScreen(clickX, VIEW_H / 2, dom, camera, [target], field)).toBe(7);
  });

  it("still misses a click clearly outside the crowd", () => {
    // The tolerance has to grow, not become unbounded — otherwise a click on empty ground selects
    // a party several times its own width away and orders become impossible to issue.
    const camera = cameraAbove(500, 500, 120);
    const target: PickTarget = { id: 7, x: 500, y: 0.8, z: 500, radius: PARTY_RADIUS };
    const edgePx = PARTY_RADIUS * pixelsPerMetre(camera, 120);
    const clickX = VIEW_W / 2 + edgePx * 2.5;
    expect(pickAtScreen(clickX, VIEW_H / 2, dom, camera, [target], field)).toBeNull();
  });

  it("falls back to the pixel floor when the party is far away", () => {
    // At 3 km a 6 m party is a couple of pixels wide. Scaling alone would make it unclickable, which
    // is what the floor is for — zoomed out, the party must stay acquirable by the mouse.
    const camera = cameraAbove(500, 500, 3000);
    const target: PickTarget = { id: 7, x: 500, y: 0.8, z: 500, radius: PARTY_RADIUS };
    expect(PARTY_RADIUS * pixelsPerMetre(camera, 3000)).toBeLessThan(PICK_RADIUS_PX);
    // Inside the floor.
    expect(
      pickAtScreen(VIEW_W / 2 + PICK_RADIUS_PX * 0.8, VIEW_H / 2, dom, camera, [target], field),
    ).toBe(7);
    // Outside it.
    expect(
      pickAtScreen(VIEW_W / 2 + PICK_RADIUS_PX * 2, VIEW_H / 2, dom, camera, [target], field),
    ).toBeNull();
  });

  it("treats a radiusless target as a point, with the floor only", () => {
    const camera = cameraAbove(500, 500, 120);
    const target: PickTarget = { id: 3, x: 500, y: 0.8, z: 500 };
    expect(pickAtScreen(VIEW_W / 2 + 10, VIEW_H / 2, dom, camera, [target], field)).toBe(3);
    expect(pickAtScreen(VIEW_W / 2 + 60, VIEW_H / 2, dom, camera, [target], field)).toBeNull();
  });

  it("prefers the nearer of two overlapping parties", () => {
    const camera = cameraAbove(500, 500, 200);
    const near: PickTarget = { id: 1, x: 500, y: 0.8, z: 500, radius: PARTY_RADIUS };
    const far: PickTarget = { id: 2, x: 503, y: 0.8, z: 500, radius: PARTY_RADIUS };
    expect(pickAtScreen(VIEW_W / 2, VIEW_H / 2, dom, camera, [near, far], field)).toBe(1);
  });

  it("selects a party a marquee only clips the edge of", () => {
    // Same defect in the marquee: dragging a box across the visible edge of a crowd and getting
    // nothing is as wrong as clicking that edge and getting nothing.
    const camera = cameraAbove(500, 500, 120);
    const target: PickTarget = { id: 9, x: 500, y: 0.8, z: 500, radius: PARTY_RADIUS };
    const edgePx = PARTY_RADIUS * pixelsPerMetre(camera, 120);
    const box = {
      minX: VIEW_W / 2 + edgePx * 0.5,
      maxX: VIEW_W / 2 + edgePx * 4,
      minY: VIEW_H / 2 - 40,
      maxY: VIEW_H / 2 + 40,
    };
    expect(pickInRect(box, dom, camera, [target])).toEqual([9]);
  });

  it("leaves a party well outside the marquee alone", () => {
    const camera = cameraAbove(500, 500, 120);
    const target: PickTarget = { id: 9, x: 500, y: 0.8, z: 500, radius: PARTY_RADIUS };
    const edgePx = PARTY_RADIUS * pixelsPerMetre(camera, 120);
    const box = {
      minX: VIEW_W / 2 + edgePx * 3,
      maxX: VIEW_W / 2 + edgePx * 6,
      minY: VIEW_H / 2 - 40,
      maxY: VIEW_H / 2 + 40,
    };
    expect(pickInRect(box, dom, camera, [target])).toEqual([]);
  });

  it("ignores a target behind the camera", () => {
    // Without the depth guard a point behind the viewer projects to a mirrored on-screen position
    // and becomes clickable.
    const camera = cameraAbove(500, 500, 120);
    const behind: PickTarget = { id: 4, x: 500, y: 400, z: 500, radius: PARTY_RADIUS };
    expect(pickAtScreen(VIEW_W / 2, VIEW_H / 2, dom, camera, [behind], field)).toBeNull();
  });
});
