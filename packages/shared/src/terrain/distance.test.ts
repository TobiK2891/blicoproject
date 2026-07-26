import { describe, expect, it } from "vitest";
import { chamferDistance, sampleField, signedShoreDistance } from "./distance";
import { CELL_SIZE, createHeightfield } from "./field";

describe("chamferDistance", () => {
  it("is zero at a seed and grows outward", () => {
    const size = 9;
    const seeds = new Uint8Array(size * size);
    seeds[4 * size + 4] = 1;
    const d = chamferDistance(size, seeds);
    expect(d[4 * size + 4]!).toBe(0);
    expect(d[4 * size + 5]!).toBeCloseTo(1, 5);
    expect(d[5 * size + 5]!).toBeCloseTo(Math.SQRT2, 5);
    expect(d[4 * size + 8]!).toBeCloseTo(4, 5);
  });

  it("over-estimates Euclidean distance by at most ~8 percent", () => {
    const size = 33;
    const seeds = new Uint8Array(size * size);
    seeds[0] = 1;
    const d = chamferDistance(size, seeds);
    for (const [i, j] of [
      [10, 0], // along an axis: exact
      [10, 10], // along the diagonal: exact
      [20, 8], // ~22° off axis: the metric's worst case
      [32, 32],
    ] as const) {
      const exact = Math.sqrt(i * i + j * j);
      // Never under-estimates (the 0.9999 allows for Float32 storage rounding).
      expect(d[j * size + i]!).toBeGreaterThan(exact * 0.9999);
      expect(d[j * size + i]!).toBeLessThan(exact * 1.09);
    }
  });

  it("is exact along the axes and the diagonals", () => {
    const size = 33;
    const seeds = new Uint8Array(size * size);
    seeds[0] = 1;
    const d = chamferDistance(size, seeds);
    expect(d[12]!).toBeCloseTo(12, 4);
    expect(d[12 * size]!).toBeCloseTo(12, 4);
    expect(d[12 * size + 12]!).toBeCloseTo(12 * Math.SQRT2, 4);
  });

  it("takes the nearest of several seeds", () => {
    const size = 17;
    const seeds = new Uint8Array(size * size);
    seeds[0] = 1;
    seeds[16 * size + 16] = 1;
    const d = chamferDistance(size, seeds);
    // A point near the far seed measures to it, not to the origin.
    expect(d[16 * size + 14]!).toBeCloseTo(2, 5);
  });

  it("reports a huge value when there is no seed at all", () => {
    const size = 5;
    const d = chamferDistance(size, new Uint8Array(size * size));
    expect(d[0]!).toBeGreaterThan(1e8);
  });
});

describe("signedShoreDistance", () => {
  const size = 33;

  /** Land on the left half, sea on the right, so the shoreline is a straight line. */
  function halfLand() {
    const f = createHeightfield(size);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        f.data[j * size + i] = i < 16 ? 100 : -100;
      }
    }
    return f;
  }

  it("is negative over land and positive over water", () => {
    const d = signedShoreDistance(halfLand());
    expect(d[10 * size + 4]!).toBeLessThan(0);
    expect(d[10 * size + 28]!).toBeGreaterThan(0);
  });

  it("measures in metres, not cells", () => {
    const d = signedShoreDistance(halfLand());
    // The last land cell is i = 15, the first water cell i = 16. Land at i = 11
    // is four cells from the water side of the boundary.
    expect(d[10 * size + 11]!).toBeCloseTo(-4 * CELL_SIZE, 4);
    expect(d[10 * size + 20]!).toBeCloseTo(4 * CELL_SIZE, 4);
  });

  it("is exactly zero on the waterline, on both sides", () => {
    const d = signedShoreDistance(halfLand());
    // i = 15 is the last land cell, i = 16 the first water cell. Both are shore.
    // Compared by magnitude: the land side yields -0, which Object.is separates
    // from +0 but which behaves as zero in every arithmetic use downstream.
    expect(Math.abs(d[10 * size + 15]!)).toBe(0);
    expect(Math.abs(d[10 * size + 16]!)).toBe(0);
  });

  it("handles an all-water field without producing NaN", () => {
    const f = createHeightfield(size);
    f.data.fill(-50);
    const d = signedShoreDistance(f);
    for (let k = 0; k < d.length; k++) expect(Number.isFinite(d[k]!)).toBe(true);
  });
});

describe("sampleField", () => {
  it("interpolates between vertices", () => {
    const size = 5;
    const values = new Float32Array(size * size);
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) values[j * size + i] = i * 10;
    }
    expect(sampleField(values, size, CELL_SIZE, 0, 0)).toBeCloseTo(0, 5);
    expect(sampleField(values, size, CELL_SIZE, CELL_SIZE, 0)).toBeCloseTo(10, 5);
    expect(sampleField(values, size, CELL_SIZE, CELL_SIZE * 1.5, 0)).toBeCloseTo(15, 5);
  });

  it("clamps outside the field", () => {
    const size = 5;
    const values = new Float32Array(size * size).fill(7);
    expect(sampleField(values, size, CELL_SIZE, -500, -500)).toBeCloseTo(7, 5);
    expect(sampleField(values, size, CELL_SIZE, 1e6, 1e6)).toBeCloseTo(7, 5);
  });
});
