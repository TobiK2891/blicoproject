/**
 * One unit, fifteen people — and the properties that make that safe.
 *
 * The party is where the simulation's single unit and the renderer's crowd meet, so the things
 * worth asserting are the ones that would let the two disagree: a figure standing outside the
 * footprint the simulation separates by, a key that changes between frames (which would restart the
 * clip every frame and pool-thrash), or a formation that ignores the direction of travel.
 */

import { describe, expect, it } from "vitest";
import { SETTLER_RADIUS, UnitKind } from "@blico/shared";
import { SETTLER_FAMILIES, SETTLER_FIGURES, SettlerParties, type UnitView } from "./settlerParty";

const FLAT = () => 0;

function unit(over: Partial<UnitView> = {}): UnitView {
  return {
    id: 1,
    owner: 0,
    kind: UnitKind.Settlers,
    x: 1000,
    z: 1000,
    prevX: 1000,
    prevZ: 1000,
    ...over,
  };
}

describe("a settler party", () => {
  it("carries three figures per family", () => {
    // The Camp a founding creates houses five families, so the two numbers are one decision and a
    // drift between them would put a family on screen with nowhere to live.
    expect(SETTLER_FIGURES % SETTLER_FAMILIES).toBe(0);
    expect(SETTLER_FIGURES / SETTLER_FAMILIES).toBe(3);
  });

  it("expands one unit into fifteen figures", () => {
    const figures = new SettlerParties().build([unit()], 1, FLAT);
    expect(figures).toHaveLength(SETTLER_FIGURES);
    expect(new Set(figures.map((f) => f.key)).size).toBe(SETTLER_FIGURES);
    expect(figures.every((f) => f.role === "Settler")).toBe(true);
  });

  it("keeps every figure inside the footprint the simulation separates by", () => {
    // Otherwise a figure visibly stands where another unit is allowed to be, and the crowd spills
    // outside the space the simulation thinks it occupies.
    const figures = new SettlerParties().build([unit()], 1, FLAT);
    for (const figure of figures) {
      const dx = figure.x - 1000;
      const dz = figure.z - 1000;
      expect(Math.sqrt(dx * dx + dz * dz), figure.key).toBeLessThanOrEqual(SETTLER_RADIUS);
    }
  });

  it("gives each figure a stable key across frames", () => {
    // The layer pools clones by key. A key that changed per frame would rebuild fifteen skeletons
    // every frame and restart every walk cycle — a hitch that looks like a performance problem
    // rather than the identity bug it is.
    const parties = new SettlerParties();
    const first = parties.build([unit()], 0.2, FLAT).map((f) => f.key);
    const second = parties.build([unit({ x: 1004, z: 1002 })], 0.9, FLAT).map((f) => f.key);
    expect(second).toEqual(first);
  });

  it("interpolates the group centre between ticks", () => {
    const parties = new SettlerParties();
    parties.build([unit({ prevX: 1000, x: 1100 })], 0.25, FLAT);
    expect(parties.positions.get(1)!.x).toBeCloseTo(1025, 6);
  });

  it("turns the whole formation to face the direction of travel", () => {
    const parties = new SettlerParties();
    // Travelling +x. The lead figure sits furthest FORWARD in local space, so after the rotation it
    // must be the one furthest along +x — that is the assertion that catches a swapped sin/cos.
    const east = parties.build([unit({ prevX: 900, x: 1000 })], 1, FLAT);
    const lead = east.reduce((best, f) => (f.x > best.x ? f : best));
    expect(lead.x).toBeGreaterThan(1002);
    expect(Math.abs(lead.z - 1000)).toBeLessThan(1);
    expect(east.every((f) => f.activity === "walk")).toBe(true);
  });

  it("keeps its facing after it stops, rather than snapping north", () => {
    const parties = new SettlerParties();
    const moving = parties.build([unit({ prevZ: 900, z: 1000 })], 1, FLAT);
    const stopped = parties.build([unit({ prevZ: 1000, z: 1000 })], 1, FLAT);
    expect(stopped[0]!.yaw).toBeCloseTo(moving[0]!.yaw, 9);
    expect(stopped.every((f) => f.activity === "idle")).toBe(true);
  });

  it("samples the ground under each figure, not under the group", () => {
    // Fifteen figures sharing one height leaves the downhill ones floating and buries the uphill
    // ones — and this terrain has 600 m of relief.
    const slope = (x: number) => x * 0.1;
    const figures = new SettlerParties().build([unit()], 1, slope);
    const heights = new Set(figures.map((f) => f.y.toFixed(6)));
    expect(heights.size).toBeGreaterThan(1);
    for (const figure of figures) expect(figure.y).toBeCloseTo(slope(figure.x), 6);
  });

  it("staggers the gait so the party does not march in lockstep", () => {
    const phases = new SettlerParties().build([unit()], 1, FLAT).map((f) => f.phase);
    expect(new Set(phases).size).toBe(SETTLER_FIGURES);
  });

  it("keeps parties apart, and forgets a party that is consumed", () => {
    const parties = new SettlerParties();
    const figures = parties.build([unit({ id: 1 }), unit({ id: 2, x: 2000 })], 1, FLAT);
    expect(figures).toHaveLength(SETTLER_FIGURES * 2);
    expect(new Set(figures.map((f) => f.key)).size).toBe(SETTLER_FIGURES * 2);
    // Founding removes the unit. Its remembered facing must go with it, or a later unit that
    // happens to reuse the id would inherit a stale heading.
    parties.forget(1);
    expect(parties.positions.has(1)).toBe(false);
  });
});
