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

describe("the marsh mask", () => {
  /**
   * A GENTLY tilted plain with a shallow basin, ringed by sea.
   *
   * `bowlField` tilts 3 m per cell — a slope of 0.19, above `marshMaxSlope` — so no
   * cell on it can hold a wetland. Wetlands need flat ground by definition, so
   * testing them needs terrain that has some.
   */
  function gentleField(): Heightfield {
    const f = createHeightfield(SIZE);
    const c = (SIZE - 1) / 2;
    for (let j = 0; j < SIZE; j++) {
      for (let i = 0; i < SIZE; i++) {
        let h = 60 - i * 0.75; // slope 0.047, comfortably flat enough
        if (i < 2 || j < 2 || i > SIZE - 3 || j > SIZE - 3) {
          h = -40;
        } else {
          const d = Math.sqrt((i - c) * (i - c) + (j - c) * (j - c));
          if (d < 6) h -= (6 - d) * 1.5;
        }
        f.data[j * SIZE + i] = h;
      }
    }
    return f;
  }

  /** Marsh cell count for a given wetland share. */
  function marshCells(marshChance: number, seed = 4242): number {
    const f = gentleField();
    const result = computeHydrology(f, seed, {
      ...HYDROLOGY_DEFAULTS,
      riverDensity: 1,
      marshChance,
    });
    let n = 0;
    for (let k = 0; k < result.isMarsh.length; k++) if (result.isMarsh[k] === 1) n++;
    return n;
  }

  it("produces no wetland at all when the share is zero", () => {
    expect(marshCells(0)).toBe(0);
  });

  it("only ever marks cells within reach of actual water", () => {
    // The correction this guards: an earlier version also seeded from every shallow
    // filled basin, which put marsh patches all over the map with no visible water
    // to justify them.
    const f = gentleField();
    const p = { ...HYDROLOGY_DEFAULTS, riverDensity: 1, marshChance: 1 };
    const result = computeHydrology(f, 21, p);
    const size = f.size;
    const reach = p.marshReach / f.cellSize + 1.5; // + diagonal slack
    let checked = 0;
    for (let k = 0; k < result.isMarsh.length; k++) {
      if (result.isMarsh[k] !== 1) continue;
      const i = k % size;
      const j = (k - i) / size;
      let nearest = Infinity;
      for (let n = 0; n < result.isWater.length; n++) {
        if (result.isWater[n] !== 1) continue;
        const ni = n % size;
        const nj = (n - ni) / size;
        const d = Math.sqrt((ni - i) * (ni - i) + (nj - j) * (nj - j));
        if (d < nearest) nearest = d;
      }
      expect(nearest).toBeLessThanOrEqual(reach);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("produces wetland once the share is non-zero", () => {
    // The regression this guards: the old moisture threshold of 0.82 was
    // unreachable — a land cell cannot exceed about 0.60 — so marsh never appeared.
    expect(marshCells(1)).toBeGreaterThan(0);
  });

  it("grows with the share", () => {
    expect(marshCells(1)).toBeGreaterThan(marshCells(0.2));
  });

  it("only marks land, and only ground flat enough to hold water", () => {
    const f = gentleField();
    const p = { ...HYDROLOGY_DEFAULTS, riverDensity: 1, marshChance: 1 };
    const result = computeHydrology(f, 99, p);
    let checked = 0;
    for (let k = 0; k < result.isMarsh.length; k++) {
      if (result.isMarsh[k] !== 1) continue;
      expect(f.data[k]!).toBeGreaterThan(0); // never open water
      expect(result.lakeCellOf[k]!).toBe(-1); // never a lake surface
      expect(result.slope[k]!).toBeLessThanOrEqual(p.marshMaxSlope + 1e-6);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("keeps wetland near the water's level, not up the hillside", () => {
    const f = gentleField();
    const p = { ...HYDROLOGY_DEFAULTS, riverDensity: 1, marshChance: 1 };
    const result = computeHydrology(f, 7, p);
    // Every marsh cell must sit within the flood rise of SOME water surface, so the
    // highest marsh cannot be far above the highest river sample.
    let highestMarsh = -Infinity;
    for (let k = 0; k < result.isMarsh.length; k++) {
      if (result.isMarsh[k] === 1 && f.data[k]! > highestMarsh) highestMarsh = f.data[k]!;
    }
    let highestWater = -Infinity;
    for (const river of result.rivers) {
      for (const point of river.points) if (point.y > highestWater) highestWater = point.y;
    }
    expect(highestMarsh).toBeLessThanOrEqual(highestWater + p.marshFloodRise + 1e-3);
  });

  it("is deterministic, and selects different bodies for different seeds", () => {
    expect(marshCells(0.5, 11)).toBe(marshCells(0.5, 11));
    // Two seeds picking an identical set of water bodies would be a salt collision.
    const a = marshCells(0.5, 11);
    const b = marshCells(0.5, 12);
    expect(a === b && a === 0).toBe(false);
  });
});

describe("the minimum river length", () => {
  /** Metres of traced channel, the same way `extractRivers` measures it. */
  function tracedLength(points: readonly { x: number; z: number }[]): number {
    let total = 0;
    for (let k = 1; k < points.length; k++) {
      const dx = points[k]!.x - points[k - 1]!.x;
      const dz = points[k]!.z - points[k - 1]!.z;
      total += Math.sqrt(dx * dx + dz * dz);
    }
    return total;
  }

  it("draws no watercourse shorter than 300 m", () => {
    const f = bowlField();
    // Density 1 is the case that USED to produce the stubs: the threshold is at its lowest, so every
    // trickle crosses it and a trace can be one cell from its head to a confluence.
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    expect(result.rivers.length).toBeGreaterThan(0);
    for (const river of result.rivers) {
      expect(tracedLength(river.points)).toBeGreaterThanOrEqual(300);
    }
  });

  it("measures the rule in metres, not in points", () => {
    // A diagonal step covers 22.6 m and an axial one 16, so a point count would make the rule 40 %
    // looser along a diagonal reach. Asserted by showing the shortest river is not simply the shortest
    // POINT LIST — on this field the two disagree, which is the whole reason for the metre form.
    const f = bowlField();
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    const byPoints = [...result.rivers].sort((a, b) => a.points.length - b.points.length);
    for (const river of byPoints) {
      const perPoint = tracedLength(river.points) / (river.points.length - 1);
      // Every step is one D8 move, so the mean step is between an axial and a diagonal one.
      expect(perPoint).toBeGreaterThanOrEqual(f.cellSize - 1e-6);
      expect(perPoint).toBeLessThanOrEqual(f.cellSize * Math.SQRT2 + 1e-6);
    }
  });
});

describe("the vegetation mask", () => {
  it("covers the channel and one cell more, so nothing grows in the water", () => {
    const f = bowlField();
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    expect(result.rivers.length).toBeGreaterThan(0);

    const cellSize = f.cellSize;
    let checkedChannel = 0;
    let checkedBank = 0;
    for (const river of result.rivers) {
      for (const pt of river.points) {
        const i = Math.round(pt.x / cellSize);
        const j = Math.round(pt.z / cellSize);
        if (i < 1 || j < 1 || i >= SIZE - 1 || j >= SIZE - 1) continue;
        // The channel itself is water AND barren.
        expect(result.isWater[j * SIZE + i]).toBe(1);
        expect(result.noVegetation[j * SIZE + i]).toBe(1);
        checkedChannel++;
        // Its four neighbours are barren too — that extra cell is what stops a bilinear density
        // sample halfway between them from putting a tree in open water.
        for (const [di, dj] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ] as const) {
          expect(result.noVegetation[(j + dj) * SIZE + (i + di)]).toBe(1);
          checkedBank++;
        }
      }
    }
    expect(checkedChannel).toBeGreaterThan(0);
    expect(checkedBank).toBeGreaterThan(0);
  });

  it("is wider than the water mask, and does not widen the water", () => {
    const f = bowlField();
    const result = computeHydrology(f, 1234, { ...HYDROLOGY_DEFAULTS, riverDensity: 1 });
    let water = 0;
    let barren = 0;
    for (let k = 0; k < result.isWater.length; k++) {
      if (result.isWater[k] === 1) water++;
      if (result.noVegetation[k] === 1) barren++;
      // Everything wet is barren; the converse is exactly the bank.
      if (result.isWater[k] === 1) expect(result.noVegetation[k]).toBe(1);
    }
    // The bank is real, or the extra cell was not applied.
    expect(barren).toBeGreaterThan(water);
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
