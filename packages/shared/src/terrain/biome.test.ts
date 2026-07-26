import { describe, expect, it } from "vitest";
import { BIOME_KEYS, Biome, buildBiomeField, classifyCell } from "./biome";
import { createHeightfield } from "./field";
import { BIOME_DEFAULTS } from "./params";

const P = BIOME_DEFAULTS;

describe("classifyCell", () => {
  it("calls anything at or below sea level water", () => {
    expect(classifyCell(-5, 0.5, 0.1, false, P)).toBe(Biome.Water);
    expect(classifyCell(0, 0.5, 0.1, false, P)).toBe(Biome.Water);
  });

  it("honours the water mask even above sea level, for lakes and rivers", () => {
    expect(classifyCell(120, 0.5, 0.05, true, P)).toBe(Biome.Water);
  });

  it("puts snow on high, walkable ground", () => {
    expect(classifyCell(P.snowLine + 50, 0.4, 0.2, false, P)).toBe(Biome.Snow);
  });

  it("bares a high cliff to rock rather than snow", () => {
    // Snow does not settle on a face steeper than 1.5x the rock threshold.
    expect(classifyCell(P.snowLine + 50, 0.4, P.rockSlope * 2, false, P)).toBe(Biome.Rock);
  });

  it("bares any steep slope to rock, whatever the moisture", () => {
    expect(classifyCell(200, 0.95, P.rockSlope + 0.05, false, P)).toBe(Biome.Rock);
  });

  it("puts beach on flat ground just above the waterline", () => {
    expect(classifyCell(P.beachHeight - 1, 0.9, 0.02, false, P)).toBe(Biome.Beach);
  });

  it("needs both wetness and flatness for marsh", () => {
    const wet = P.marshMoisture + 0.05;
    expect(classifyCell(200, wet, P.marshMaxSlope * 0.5, false, P)).toBe(Biome.Marsh);
    // Same moisture, too steep to hold standing water.
    expect(classifyCell(200, wet, P.marshMaxSlope * 4, false, P)).toBe(Biome.Forest);
  });

  it("switches grass to forest exactly at the moisture threshold", () => {
    expect(classifyCell(200, P.forestMoisture - 0.01, 0.1, false, P)).toBe(Biome.Grass);
    expect(classifyCell(200, P.forestMoisture + 0.01, 0.1, false, P)).toBe(Biome.Forest);
  });

  it("has one i18n key per biome", () => {
    expect(BIOME_KEYS.length).toBe(Object.keys(Biome).length);
  });
});

describe("buildBiomeField", () => {
  const SIZE = 33;

  function field(height: number) {
    const f = createHeightfield(SIZE);
    f.data.fill(height);
    return f;
  }

  it("leaves water with no vegetation at all", () => {
    const f = field(-10);
    const bf = buildBiomeField(f, new Float32Array(SIZE * SIZE).fill(1), new Uint8Array(SIZE * SIZE).fill(1), P);
    for (let k = 0; k < bf.biome.length; k++) {
      expect(bf.biome[k]!).toBe(Biome.Water);
      expect(bf.treeDensity[k]!).toBe(0);
      expect(bf.rockDensity[k]!).toBe(0);
      expect(bf.grassDensity[k]!).toBe(0);
    }
  });

  it("gives wet flat land dense trees and dry land almost none", () => {
    const f = field(200);
    const n = SIZE * SIZE;
    const wet = buildBiomeField(f, new Float32Array(n).fill(0.7), new Uint8Array(n), P);
    const dry = buildBiomeField(f, new Float32Array(n).fill(0.1), new Uint8Array(n), P);
    const k = 16 * SIZE + 16;
    expect(wet.biome[k]!).toBe(Biome.Forest);
    expect(dry.biome[k]!).toBe(Biome.Grass);
    expect(wet.treeDensity[k]!).toBeGreaterThan(dry.treeDensity[k]!);
  });

  it("thins trees out below the snow line, not at it", () => {
    const n = SIZE * SIZE;
    const moisture = new Float32Array(n).fill(0.7);
    const low = buildBiomeField(field(200), moisture, new Uint8Array(n), P);
    const high = buildBiomeField(field(P.snowLine * 0.9), moisture, new Uint8Array(n), P);
    const k = 16 * SIZE + 16;
    // The tree line sits at 0.85x the snow line, so growth is already gone here.
    expect(high.treeDensity[k]!).toBe(0);
    expect(low.treeDensity[k]!).toBeGreaterThan(0);
  });

  it("scales every density with its global multiplier", () => {
    const n = SIZE * SIZE;
    const moisture = new Float32Array(n).fill(0.7);
    const k = 16 * SIZE + 16;
    const full = buildBiomeField(field(200), moisture, new Uint8Array(n), P);
    const none = buildBiomeField(field(200), moisture, new Uint8Array(n), {
      ...P,
      vegetationDensity: 0,
    });
    expect(full.treeDensity[k]!).toBeGreaterThan(0);
    expect(none.treeDensity[k]!).toBe(0);
  });
});
