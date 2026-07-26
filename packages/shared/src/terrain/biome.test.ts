import { describe, expect, it } from "vitest";
import { BIOME_KEYS, Biome, buildBiomeField, classifyCell } from "./biome";
import { buildSlopeField, createHeightfield } from "./field";
import { BIOME_DEFAULTS } from "./params";

const P = BIOME_DEFAULTS;

/** Classify with the common case of "not water, not marsh". */
function classify(height: number, moisture: number, slope: number) {
  return classifyCell(height, moisture, slope, false, false, P);
}

describe("classifyCell", () => {
  it("calls anything at or below sea level water", () => {
    expect(classify(-5, 0.5, 0.1)).toBe(Biome.Water);
    expect(classify(0, 0.5, 0.1)).toBe(Biome.Water);
  });

  it("honours the water mask even above sea level, for lakes and rivers", () => {
    expect(classifyCell(120, 0.5, 0.05, true, false, P)).toBe(Biome.Water);
  });

  it("puts snow on high, walkable ground", () => {
    expect(classify(P.snowLine + 50, 0.4, 0.2)).toBe(Biome.Snow);
  });

  it("bares a high cliff to rock rather than snow", () => {
    // Snow does not settle on a face steeper than 1.5x the rock threshold.
    expect(classify(P.snowLine + 50, 0.4, P.rockSlope * 2)).toBe(Biome.Rock);
  });

  it("bares any steep slope to rock, whatever the moisture", () => {
    expect(classify(200, 0.95, P.rockSlope + 0.05)).toBe(Biome.Rock);
  });

  it("takes marsh from the mask, not from moisture", () => {
    // A wetland is defined by poor drainage, which no local combination of height,
    // moisture and slope can express — hence the mask.
    expect(classifyCell(200, 0.2, 0.02, false, true, P)).toBe(Biome.Marsh);
    expect(classifyCell(200, 0.99, 0.02, false, false, P)).not.toBe(Biome.Marsh);
  });

  it("prefers marsh over beach, so a delta is wetland and not sand", () => {
    expect(classifyCell(P.beachHeight - 1, 0.5, 0.02, false, true, P)).toBe(Biome.Marsh);
  });

  it("lets rock win over marsh, since steep ground cannot hold water", () => {
    expect(classifyCell(200, 0.5, P.rockSlope + 0.1, false, true, P)).toBe(Biome.Rock);
  });

  it("puts beach on flat ground just above the waterline", () => {
    expect(classify(P.beachHeight - 1, 0.9, 0.02)).toBe(Biome.Beach);
  });

  it("runs forest, steppe and desert as one moisture gradient", () => {
    expect(classify(200, P.forestMoisture + 0.01, 0.1)).toBe(Biome.Forest);
    expect(classify(200, P.forestMoisture - 0.01, 0.1)).toBe(Biome.Grass);
    expect(classify(200, P.desertMoisture + 0.01, 0.1)).toBe(Biome.Grass);
    expect(classify(200, P.desertMoisture - 0.01, 0.1)).toBe(Biome.Desert);
  });

  it("cannot put desert next to water, because proximity alone scores 0.45", () => {
    // The moisture term for a cell touching water is at least 0.45, so the desert
    // threshold is capped below that by design — a desert is arid BECAUSE there is
    // no water in reach.
    expect(P.desertMoisture).toBeLessThan(0.45);
    expect(classify(200, 0.45, 0.1)).not.toBe(Biome.Desert);
  });

  it("has one i18n key per biome", () => {
    expect(BIOME_KEYS.length).toBe(Object.keys(Biome).length);
  });
});

describe("buildBiomeField", () => {
  const SIZE = 33;
  const N = SIZE * SIZE;

  function field(height: number) {
    const f = createHeightfield(SIZE);
    f.data.fill(height);
    return f;
  }

  /** Build with a uniform moisture and no water or marsh anywhere. */
  function build(height: number, moisture: number, params = P) {
    const f = field(height);
    return buildBiomeField(
      f,
      new Float32Array(N).fill(moisture),
      new Uint8Array(N),
      new Uint8Array(N),
      buildSlopeField(f),
      params,
    );
  }

  it("leaves water with no vegetation at all", () => {
    const f = field(-10);
    const bf = buildBiomeField(
      f,
      new Float32Array(N).fill(1),
      new Uint8Array(N).fill(1),
      new Uint8Array(N),
      buildSlopeField(f),
      P,
    );
    for (let k = 0; k < bf.biome.length; k++) {
      expect(bf.biome[k]!).toBe(Biome.Water);
      expect(bf.treeDensity[k]!).toBe(0);
      expect(bf.rockDensity[k]!).toBe(0);
    }
  });

  it("gives wet flat land dense trees and dry land almost none", () => {
    const wet = build(200, 0.7);
    const dry = build(200, 0.4);
    const k = 16 * SIZE + 16;
    expect(wet.biome[k]!).toBe(Biome.Forest);
    expect(dry.biome[k]!).toBe(Biome.Grass);
    expect(wet.treeDensity[k]!).toBeGreaterThan(dry.treeDensity[k]!);
  });

  it("leaves desert effectively bare", () => {
    const bf = build(200, 0.1);
    const k = 16 * SIZE + 16;
    expect(bf.biome[k]!).toBe(Biome.Desert);
    expect(bf.treeDensity[k]!).toBe(0);
  });

  it("scatters trees on marsh without closing the canopy", () => {
    const f = field(200);
    const bf = buildBiomeField(
      f,
      new Float32Array(N).fill(0.5),
      new Uint8Array(N),
      new Uint8Array(N).fill(1),
      buildSlopeField(f),
      P,
    );
    const k = 16 * SIZE + 16;
    expect(bf.biome[k]!).toBe(Biome.Marsh);
    expect(bf.treeDensity[k]!).toBeGreaterThan(0);
    expect(bf.treeDensity[k]!).toBeLessThan(build(200, 0.9).treeDensity[k]!);
  });

  it("thins trees out below the snow line, not at it", () => {
    const low = build(200, 0.7);
    const high = build(P.snowLine * 0.9, 0.7);
    const k = 16 * SIZE + 16;
    // The tree line sits at 0.85x the snow line, so growth is already gone here.
    expect(high.treeDensity[k]!).toBe(0);
    expect(low.treeDensity[k]!).toBeGreaterThan(0);
  });

  it("scales every density with its global multiplier", () => {
    const k = 16 * SIZE + 16;
    const full = build(200, 0.7);
    const none = build(200, 0.7, { ...P, vegetationDensity: 0 });
    expect(full.treeDensity[k]!).toBeGreaterThan(0);
    expect(none.treeDensity[k]!).toBe(0);
  });
});
