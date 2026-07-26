import { describe, expect, it } from "vitest";
import { createHeightfield, sampleHeight, type Heightfield } from "./field";
import {
  computeHydrology,
  extractLakes,
  fillDepressions,
  flowAccumulation,
  flowDirections,
  riverThresholdCells,
} from "./hydrology";
import { HYDROLOGY_DEFAULTS } from "./params";

const SIZE = 65;

/**
 * A tilted plateau ringed by sea, with a deep bowl dug into the middle.
 *
 * The tilt gives the surface a genuine drainage direction, the sea ring gives it
 * an outlet, and the bowl is an unambiguous depression — which is exactly the
 * three things the fill/flow pipeline has to handle.
 */
function bowlField(bowlDepth = 96): Heightfield {
  const f = createHeightfield(SIZE);
  const c = (SIZE - 1) / 2;
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      let h = 300 - i * 3; // drains toward +x
      if (i < 2 || j < 2 || i > SIZE - 3 || j > SIZE - 3) {
        h = -40; // sea frame
      } else {
        const d = Math.sqrt((i - c) * (i - c) + (j - c) * (j - c));
        if (d < 8) h -= (8 - d) * (bowlDepth / 8);
      }
      f.data[j * SIZE + i] = h;
    }
  }
  return f;
}

function isBorder(i: number, j: number): boolean {
  return i === 0 || j === 0 || i === SIZE - 1 || j === SIZE - 1;
}

describe("fillDepressions", () => {
  it("raises the bowl and leaves the surrounding slope untouched", () => {
    const f = bowlField();
    const { filled, depth } = fillDepressions(f);
    const c = (SIZE - 1) / 2;
    const centre = c * SIZE + c;
    expect(depth[centre]!).toBeGreaterThan(50);
    expect(filled[centre]!).toBeGreaterThan(f.data[centre]!);
    // A point on the open slope, well away from the bowl, is not filled.
    const slope = 10 * SIZE + 55;
    expect(depth[slope]!).toBeLessThan(1);
  });

  it("never lowers a cell", () => {
    const f = bowlField();
    const { filled } = fillDepressions(f);
    for (let k = 0; k < filled.length; k++) {
      expect(filled[k]!).toBeGreaterThanOrEqual(f.data[k]! - 1e-6);
    }
  });

  it("leaves no interior land cell without a downhill neighbour", () => {
    const f = bowlField();
    const { filled } = fillDepressions(f);
    const dir = flowDirections(f, filled);
    let stranded = 0;
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        const k = j * SIZE + i;
        if (f.data[k]! <= 0 || isBorder(i, j)) continue;
        if (dir[k]! < 0) stranded++;
      }
    }
    // This is THE invariant the fill exists for: no pit can trap a river.
    expect(stranded).toBe(0);
  });
});

describe("flowAccumulation", () => {
  it("routes every land cell exactly once into an outlet", () => {
    const f = bowlField();
    const { filled } = fillDepressions(f);
    const dir = flowDirections(f, filled);
    const acc = flowAccumulation(f, dir);

    let landCount = 0;
    for (let k = 0; k < f.data.length; k++) if (f.data[k]! > 0) landCount++;

    // Total discharge leaving the land equals the land area: nothing is lost and
    // nothing is double-counted.
    let discharge = 0;
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        const k = j * SIZE + i;
        if (f.data[k]! <= 0) continue;
        const d = dir[k]!;
        if (d < 0) {
          discharge += acc[k]!;
          continue;
        }
        const ni = i + [1, 1, 0, -1, -1, -1, 0, 1][d]!;
        const nj = j + [0, 1, 1, 1, 0, -1, -1, -1][d]!;
        if (f.data[nj * SIZE + ni]! <= 0) discharge += acc[k]!;
      }
    }
    expect(discharge).toBe(landCount);
    expect(Math.max(...acc)).toBeLessThanOrEqual(landCount);
  });

  it("gives every land cell at least its own contribution", () => {
    const f = bowlField();
    const { filled } = fillDepressions(f);
    const acc = flowAccumulation(f, flowDirections(f, filled));
    for (let k = 0; k < f.data.length; k++) {
      if (f.data[k]! > 0) expect(acc[k]!).toBeGreaterThanOrEqual(1);
      else expect(acc[k]!).toBe(0);
    }
  });
});

describe("extractLakes", () => {
  it("finds the bowl as one lake with a flat surface above sea level", () => {
    const f = bowlField();
    const { filled, depth } = fillDepressions(f);
    const { lakes, lakeCellOf } = extractLakes(f, filled, depth, HYDROLOGY_DEFAULTS);
    expect(lakes.length).toBe(1);
    const lake = lakes[0]!;
    expect(lake.level).toBeGreaterThan(0);
    expect(lake.maxDepth).toBeGreaterThanOrEqual(HYDROLOGY_DEFAULTS.minLakeDepth);
    expect(lake.cells.length).toBeGreaterThanOrEqual(HYDROLOGY_DEFAULTS.minLakeCells);
    for (const cell of lake.cells) expect(lakeCellOf[cell]!).toBe(0);
  });

  it("rejects a puddle shallower than the minimum depth", () => {
    const f = bowlField(2);
    const { filled, depth } = fillDepressions(f);
    const { lakes } = extractLakes(f, filled, depth, {
      ...HYDROLOGY_DEFAULTS,
      minLakeDepth: 20,
    });
    expect(lakes.length).toBe(0);
  });
});

describe("riverThresholdCells", () => {
  it("is an integer so a boundary cell can never flip between peers", () => {
    for (const d of [0, 0.25, 0.5, 0.55, 0.75, 1]) {
      expect(Number.isInteger(riverThresholdCells(d))).toBe(true);
    }
  });

  it("is monotone: more density means a lower threshold", () => {
    expect(riverThresholdCells(1)).toBeLessThan(riverThresholdCells(0.5));
    expect(riverThresholdCells(0.5)).toBeLessThan(riverThresholdCells(0));
  });
});

describe("computeHydrology", () => {
  it("produces rivers that only ever flow downhill", () => {
    const f = bowlField();
    // A dense network on this small test map, so there is something to check.
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    expect(result.rivers.length).toBeGreaterThan(0);
    for (const river of result.rivers) {
      for (let k = 1; k < river.points.length; k++) {
        // Water surface must never rise going downstream.
        expect(river.points[k]!.y).toBeLessThanOrEqual(river.points[k - 1]!.y + 1e-4);
      }
      expect(river.points.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("puts the water surface ABOVE the ground, not inside it", () => {
    const f = bowlField();
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    expect(result.rivers.length).toBeGreaterThan(0);
    let checked = 0;
    for (const river of result.rivers) {
      for (const point of river.points) {
        const ground = sampleHeight(f, point.x, point.z);
        if (ground <= 0) continue; // the extra sample past the shoreline
        // The regression this guards: placing the surface below the thalweg buried
        // every ribbon inside the terrain, so the rivers were invisible.
        expect(point.y).toBeGreaterThanOrEqual(ground - 1e-3);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("stays above the ground BETWEEN samples, so the ribbon is never dashed", () => {
    const f = bowlField();
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    let checked = 0;
    for (const river of result.rivers) {
      for (let k = 1; k < river.points.length; k++) {
        const a = river.points[k - 1]!;
        const b = river.points[k]!;
        if (a.y <= 0 || b.y <= 0) continue; // the sample past the shoreline
        // The regression this guards: checking only the sample points passed while
        // the ribbon still vanished in between, because the surface was flat and the
        // raw ground rose over it.
        for (let s = 1; s < 4; s++) {
          const t = s / 4;
          const x = a.x + (b.x - a.x) * t;
          const z = a.z + (b.z - a.z) * t;
          const y = a.y + (b.y - a.y) * t;
          const ground = sampleHeight(f, x, z);
          if (ground <= 0) continue;
          expect(y).toBeGreaterThanOrEqual(ground - 1e-3);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("widens a channel as its catchment grows", () => {
    const f = bowlField();
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    const river = result.rivers.reduce((a, b) => (a.maxCatchment > b.maxCatchment ? a : b));
    expect(river.points[river.points.length - 1]!.half).toBeGreaterThanOrEqual(
      river.points[0]!.half,
    );
  });

  it("keeps moisture in range and saturates open water", () => {
    const f = bowlField();
    const result = computeHydrology(f, 99, HYDROLOGY_DEFAULTS);
    for (let k = 0; k < result.moisture.length; k++) {
      expect(result.moisture[k]!).toBeGreaterThanOrEqual(0);
      expect(result.moisture[k]!).toBeLessThanOrEqual(1);
    }
    // Sea cells are by definition fully wet.
    expect(result.moisture[0]!).toBe(1);
  });

  it("is deterministic for identical input", () => {
    const a = computeHydrology(bowlField(), 7, HYDROLOGY_DEFAULTS);
    const b = computeHydrology(bowlField(), 7, HYDROLOGY_DEFAULTS);
    expect(Array.from(a.acc)).toEqual(Array.from(b.acc));
    expect(Array.from(a.moisture)).toEqual(Array.from(b.moisture));
    expect(a.rivers.length).toBe(b.rivers.length);
  });
});
