import { describe, expect, it } from "vitest";
import {
  BAKE_HEIGHT_STEP,
  compressBake,
  createBake,
  decodeBake,
  decompressBake,
  encodeBake,
  hashBake,
  bakeToHeightfield,
} from "./bake";
import { MAP_SIZES, createHeightfield } from "./field";
import { addHeightDelta, createOverrides, setBiomeOverride } from "./overrides";
import { defaultGeneratorParams } from "./params";
import { Biome } from "./biome";

const SIZE = MAP_SIZES.small.size;

function testField() {
  const f = createHeightfield(SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      // Something with both land and sea, and non-trivial values.
      f.data[j * SIZE + i] = 300 - i * 2.5 + Math.round(j * 0.75 * 4) / 4;
    }
  }
  return f;
}

const params = defaultGeneratorParams(777, "small");
const spawns = [
  { x: 100, z: 200 },
  { x: 3000, z: 3200 },
];

describe("bake round-trip", () => {
  it("preserves heights within the quantization step", () => {
    const f = testField();
    const bake = createBake(f, params, spawns, createOverrides(SIZE));
    const restored = bakeToHeightfield(decodeBake(encodeBake(bake)));
    for (let k = 0; k < f.data.length; k++) {
      expect(Math.abs(restored.data[k]! - f.data[k]!)).toBeLessThanOrEqual(
        BAKE_HEIGHT_STEP / 2 + 1e-6,
      );
    }
  });

  it("preserves the params needed to re-derive hydrology and biomes", () => {
    const bake = createBake(testField(), params, spawns, createOverrides(SIZE));
    const decoded = decodeBake(encodeBake(bake));
    expect(decoded.size).toBe(SIZE);
    expect(decoded.cellSize).toBe(bake.cellSize);
    expect(decoded.seed).toBe(777);
    expect(decoded.hydrology).toEqual(params.hydrology);
    expect(decoded.biome).toEqual(params.biome);
    expect(decoded.spawns).toEqual(spawns);
  });

  it("preserves biome overrides but drops the already-baked height layer", () => {
    const o = createOverrides(SIZE);
    addHeightDelta(o, 4, 4, 50);
    setBiomeOverride(o, 4, 4, Biome.Rock);
    const bake = createBake(testField(), params, spawns, o);
    const decoded = decodeBake(encodeBake(bake));
    const chunk = [...decoded.overrides.chunks.values()][0]!;
    expect(chunk.biome).not.toBeNull();
    // Height deltas are folded into `heights`; carrying them here too would
    // apply them twice.
    expect(chunk.height).toBeNull();
  });

  it("rejects a corrupt buffer instead of half-loading it", () => {
    const buffer = encodeBake(createBake(testField(), params, spawns, createOverrides(SIZE)));
    const bad = new Uint8Array(buffer.slice(0));
    bad[0] = 0;
    expect(() => decodeBake(bad.buffer as ArrayBuffer)).toThrow(/bad magic/);
    expect(() => decodeBake(new ArrayBuffer(4))).toThrow(/too short/);
  });
});

describe("bake hash", () => {
  it("is stable across repeated encodes of the same content", async () => {
    const a = createBake(testField(), params, spawns, createOverrides(SIZE));
    const b = createBake(testField(), params, spawns, createOverrides(SIZE));
    expect(await hashBake(a)).toBe(await hashBake(b));
  });

  it("is 64 lowercase hex characters", async () => {
    const hash = await hashBake(createBake(testField(), params, spawns, createOverrides(SIZE)));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when a sculpted height delta changes", async () => {
    const f = testField();
    const before = await hashBake(createBake(f, params, spawns, createOverrides(SIZE)));
    // Sculpting raises the field, which is what actually goes into the bake.
    const sculpted = testField();
    const o = createOverrides(SIZE);
    addHeightDelta(o, 20, 20, 12);
    // Mirror what the pipeline does: apply the delta, then bake.
    sculpted.data[20 * SIZE + 20]! += 12;
    const after = await hashBake(createBake(sculpted, params, spawns, o));
    expect(after).not.toBe(before);
  });

  it("changes when a painted biome changes", async () => {
    const f = testField();
    const before = await hashBake(createBake(f, params, spawns, createOverrides(SIZE)));
    const o = createOverrides(SIZE);
    setBiomeOverride(o, 9, 9, Biome.Snow);
    expect(await hashBake(createBake(f, params, spawns, o))).not.toBe(before);
  });

  it("changes when a re-derivation parameter changes", async () => {
    const f = testField();
    const before = await hashBake(createBake(f, params, spawns, createOverrides(SIZE)));
    const other = defaultGeneratorParams(777, "small");
    other.hydrology.riverDensity = 0.9;
    // River density is re-derived from the bake, so it MUST be part of its identity.
    expect(await hashBake(createBake(f, other, spawns, createOverrides(SIZE)))).not.toBe(before);
  });

  it("is unaffected by the order overrides were painted in", async () => {
    const f = testField();
    const a = createOverrides(SIZE);
    setBiomeOverride(a, 40, 40, Biome.Rock);
    setBiomeOverride(a, 5, 5, Biome.Snow);
    const b = createOverrides(SIZE);
    setBiomeOverride(b, 5, 5, Biome.Snow);
    setBiomeOverride(b, 40, 40, Biome.Rock);
    expect(await hashBake(createBake(f, params, spawns, a))).toBe(
      await hashBake(createBake(f, params, spawns, b)),
    );
  });
});

describe("bake compression", () => {
  it("round-trips and shrinks a smooth heightfield substantially", async () => {
    const buffer = encodeBake(createBake(testField(), params, spawns, createOverrides(SIZE)));
    const packed = await compressBake(buffer);
    const restored = await decompressBake(packed);
    expect(new Uint8Array(restored)).toEqual(new Uint8Array(buffer));
    expect(packed.byteLength).toBeLessThan(buffer.byteLength);
  });
});
