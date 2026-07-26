import { describe, expect, it } from "vitest";
import { Biome, type BiomeField } from "./biome";
import { createHeightfield } from "./field";
import {
  HEIGHT_DELTA_STEP,
  OVERRIDE_CHUNK,
  StrokeRecorder,
  addHeightDelta,
  applyBiomeOverrides,
  applyHeightOverrides,
  cloneOverrides,
  createOverrides,
  deserializeOverrides,
  getBiomeOverride,
  getDensityOverride,
  getHeightDelta,
  isOverridesEmpty,
  pruneOverrides,
  restoreSnapshot,
  serializeOverrides,
  setBiomeOverride,
  setDensityOverride,
  setHeightDelta,
} from "./overrides";

const SIZE = 65;

function emptyBiomeField(size: number, fill = Biome.Grass): BiomeField {
  const n = size * size;
  return {
    biome: new Uint8Array(n).fill(fill),
    treeDensity: new Uint8Array(n).fill(10),
    rockDensity: new Uint8Array(n).fill(20),
    grassDensity: new Uint8Array(n).fill(30),
    slope: new Float32Array(n),
  };
}

describe("height overrides", () => {
  it("starts empty and stays empty for a zero delta", () => {
    const o = createOverrides(SIZE);
    expect(isOverridesEmpty(o)).toBe(true);
    addHeightDelta(o, 10, 10, 0);
    expect(isOverridesEmpty(o)).toBe(true);
  });

  it("round-trips a delta at the quantization step", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 5, 7, 12.5);
    expect(getHeightDelta(o, 5, 7)).toBeCloseTo(12.5, 6);
    // A value between steps snaps to the nearest one.
    addHeightDelta(o, 5, 8, HEIGHT_DELTA_STEP * 0.4);
    expect(getHeightDelta(o, 5, 8)).toBe(0);
  });

  it("accumulates repeated brush passes without drifting", () => {
    const o = createOverrides(SIZE);
    for (let pass = 0; pass < 40; pass++) addHeightDelta(o, 3, 3, 0.25);
    expect(getHeightDelta(o, 3, 3)).toBeCloseTo(10, 6);
  });

  it("setHeightDelta replaces instead of accumulating", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 2, 2, 30);
    setHeightDelta(o, 2, 2, -5);
    expect(getHeightDelta(o, 2, 2)).toBeCloseTo(-5, 6);
  });

  it("ignores out-of-range vertices", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, -1, 0, 10);
    addHeightDelta(o, 0, SIZE, 10);
    expect(isOverridesEmpty(o)).toBe(true);
  });

  it("applies into the field and leaves untouched vertices alone", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 10, 12, 40);
    const f = createHeightfield(SIZE);
    f.data.fill(100);
    applyHeightOverrides(f, o);
    expect(f.data[12 * SIZE + 10]!).toBeCloseTo(140, 6);
    expect(f.data[12 * SIZE + 11]!).toBeCloseTo(100, 6);
  });

  it("only materializes the chunks actually touched", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 1, 1, 5);
    addHeightDelta(o, OVERRIDE_CHUNK + 1, 1, 5);
    expect(o.chunks.size).toBe(2);
  });
});

describe("biome and density overrides", () => {
  it("reports -1 where nothing is painted", () => {
    const o = createOverrides(SIZE);
    expect(getBiomeOverride(o, 4, 4)).toBe(-1);
    expect(getDensityOverride(o, "treeDensity", 4, 4)).toBe(-1);
  });

  it("round-trips a painted biome and clears back to derived", () => {
    const o = createOverrides(SIZE);
    setBiomeOverride(o, 4, 4, Biome.Forest);
    expect(getBiomeOverride(o, 4, 4)).toBe(Biome.Forest);
    setBiomeOverride(o, 4, 4, null);
    expect(getBiomeOverride(o, 4, 4)).toBe(-1);
  });

  it("round-trips a density of 0, distinguishing it from unpainted", () => {
    const o = createOverrides(SIZE);
    setDensityOverride(o, "treeDensity", 6, 6, 0);
    // 0 is a real value (a cleared glade), not "no override".
    expect(getDensityOverride(o, "treeDensity", 6, 6)).toBe(0);
    expect(getDensityOverride(o, "treeDensity", 7, 6)).toBe(-1);
  });

  it("wins over the derived value when applied", () => {
    const o = createOverrides(SIZE);
    setBiomeOverride(o, 8, 9, Biome.Rock);
    setDensityOverride(o, "treeDensity", 8, 9, 0);
    const bf = emptyBiomeField(SIZE);
    applyBiomeOverrides(bf, o, SIZE);
    const k = 9 * SIZE + 8;
    expect(bf.biome[k]!).toBe(Biome.Rock);
    expect(bf.treeDensity[k]!).toBe(0);
    // Neighbour keeps the derived values.
    expect(bf.biome[k + 1]!).toBe(Biome.Grass);
    expect(bf.treeDensity[k + 1]!).toBe(10);
  });

  it("never paints over water", () => {
    const o = createOverrides(SIZE);
    setBiomeOverride(o, 8, 9, Biome.Forest);
    const bf = emptyBiomeField(SIZE, Biome.Water);
    applyBiomeOverrides(bf, o, SIZE);
    // The sea level decides what is water; a brush must not desync the biome
    // map from the water map.
    expect(bf.biome[9 * SIZE + 8]!).toBe(Biome.Water);
  });
});

describe("pruneOverrides", () => {
  it("drops chunks that were painted back to neutral", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 3, 3, 10);
    addHeightDelta(o, 3, 3, -10);
    expect(o.chunks.size).toBe(1);
    pruneOverrides(o);
    expect(isOverridesEmpty(o)).toBe(true);
  });

  it("keeps chunks that still carry a change", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 3, 3, 10);
    pruneOverrides(o);
    expect(o.chunks.size).toBe(1);
  });
});

describe("serialization", () => {
  it("round-trips every layer", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 5, 5, -17.25);
    setBiomeOverride(o, 5, 6, Biome.Snow);
    setDensityOverride(o, "treeDensity", 5, 7, 200);
    setDensityOverride(o, "rockDensity", 5, 8, 100);
    setDensityOverride(o, "grassDensity", 5, 9, 5);

    const restored = deserializeOverrides(SIZE, serializeOverrides(o));
    expect(getHeightDelta(restored, 5, 5)).toBeCloseTo(-17.25, 6);
    expect(getBiomeOverride(restored, 5, 6)).toBe(Biome.Snow);
    expect(getDensityOverride(restored, "treeDensity", 5, 7)).toBe(200);
    expect(getDensityOverride(restored, "rockDensity", 5, 8)).toBe(100);
    expect(getDensityOverride(restored, "grassDensity", 5, 9)).toBe(5);
  });

  it("emits chunks in a stable order, so a bake hash is reproducible", () => {
    const a = createOverrides(SIZE);
    addHeightDelta(a, OVERRIDE_CHUNK + 1, OVERRIDE_CHUNK + 1, 5);
    addHeightDelta(a, 1, 1, 5);
    const b = createOverrides(SIZE);
    addHeightDelta(b, 1, 1, 5);
    addHeightDelta(b, OVERRIDE_CHUNK + 1, OVERRIDE_CHUNK + 1, 5);
    // Painted in the opposite order, serialized identically.
    expect(serializeOverrides(a)).toEqual(serializeOverrides(b));
  });
});

describe("stroke recording and undo", () => {
  it("restores only the chunks the stroke touched", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 1, 1, 100); // pre-existing edit, must survive
    const before = getHeightDelta(o, 1, 1);

    const rec = new StrokeRecorder(o);
    rec.touch(40, 40);
    addHeightDelta(o, 40, 40, 25);
    const snapshot = rec.commit();
    expect(rec.touchedCount).toBe(1);
    expect(getHeightDelta(o, 40, 40)).toBeCloseTo(25, 6);

    const redo = restoreSnapshot(o, snapshot);
    expect(getHeightDelta(o, 40, 40)).toBe(0);
    expect(getHeightDelta(o, 1, 1)).toBeCloseTo(before, 6);

    // The inverse snapshot redoes the stroke.
    restoreSnapshot(o, redo);
    expect(getHeightDelta(o, 40, 40)).toBeCloseTo(25, 6);
  });

  it("removes a chunk that did not exist before the stroke", () => {
    const o = createOverrides(SIZE);
    const rec = new StrokeRecorder(o);
    rec.touch(5, 5);
    addHeightDelta(o, 5, 5, 10);
    restoreSnapshot(o, rec.commit());
    expect(isOverridesEmpty(o)).toBe(true);
  });
});

describe("cloneOverrides", () => {
  it("produces an independent copy", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 2, 2, 8);
    const copy = cloneOverrides(o);
    addHeightDelta(o, 2, 2, 8);
    expect(getHeightDelta(copy, 2, 2)).toBeCloseTo(8, 6);
    expect(getHeightDelta(o, 2, 2)).toBeCloseTo(16, 6);
  });
});
