/**
 * The lockstep test that ADR 0004 has always asserted and nothing checked.
 *
 * ADR 0004 says: "anything re-derived from the bake at play time falls back under
 * the reproducible rule, because each peer computes it independently." That is a
 * claim about `analyseBake`, and until this file it was unverified — a one-cell
 * disagreement about walkability between two peers is an instant desync the first
 * time a unit paths near it.
 *
 * Also guards the decode path, which had never been called before the match layer
 * needed it and carried an `as` across its trust boundary.
 */

import { describe, expect, it } from "vitest";
import { analyseBake } from "./analyseBake";
import { BAKE_FORMAT_VERSION, createBake, decodeBake, encodeBake, type MapBake } from "./bake";
import { BakeHeaderSchema } from "./bake.schema";
import { CELL_SIZE, MAP_SIZES } from "./field";
import { generateMap } from "./generate";
import { createOverrides, setBiomeOverride } from "./overrides";
import { Biome } from "./biome";
import { defaultGeneratorParams } from "./params";

/** A real small map, eroded lightly so the suite stays fast. */
function smallBake(seed = 4242): { bake: MapBake; buffer: ArrayBuffer } {
  const params = defaultGeneratorParams(seed, "small");
  params.erosion.intensity = 0.15;
  const size = MAP_SIZES.small.size;
  const overrides = createOverrides(size);
  const { analysis } = generateMap(params, overrides);
  const bake = createBake(analysis.field, params, analysis.spawns, overrides);
  return { bake, buffer: encodeBake(bake) };
}

describe("analyseBake is reproducible across independent runs", () => {
  const { bake } = smallBake();

  it("derives bit-identical walkability twice", () => {
    // The whole lockstep contract in one assertion. Two peers each run this once.
    const a = analyseBake(bake);
    const b = analyseBake(bake);
    expect(a.nav.walkable).toEqual(b.nav.walkable);
    expect(a.nav.largestRegion).toBe(b.nav.largestRegion);
    expect(a.nav.region).toEqual(b.nav.region);
  });

  it("derives bit-identical biomes and hydrology twice", () => {
    const a = analyseBake(bake);
    const b = analyseBake(bake);
    expect(a.biomeField.biome).toEqual(b.biomeField.biome);
    expect(a.hydrology.isWater).toEqual(b.hydrology.isWater);
    expect(a.hydrology.acc).toEqual(b.hydrology.acc);
    expect(a.hydrology.rivers.length).toBe(b.hydrology.rivers.length);
  });

  it("derives navigation from the hydrology's slope, not the biome pass's", () => {
    // `buildNavField` takes `hydrology.slope`, and `biomeField.slope` is that same array passed
    // through. There used to be a `forSim` flag that skipped the biome pass, and this assertion was
    // made by running with and without it; the flag is gone because the simulation now reads the
    // biome, so the aliasing is asserted directly instead.
    //
    // It is worth keeping, and worth MORE than before: a biome is now a rule input, so the pressure
    // to let it reach navigation is real. Two identical arrays here mean navigation cannot have
    // developed an opinion about ground type without someone noticing.
    const a = analyseBake(bake);
    expect(a.biomeField.slope).toBe(a.hydrology.slope);
  });

  it("lets a painted biome change the biome and nothing about walkability", () => {
    // The property the deleted flag was really protecting: hand-painting rock onto a meadow must
    // recolour it without making it a cliff. If overrides ever reached `buildNavField`, one peer
    // painting a biome would change where units can walk — and since biome overrides travel in the
    // bake, that would be a desync between a peer that decoded them and one that did not.
    const seed = 555;
    const params = defaultGeneratorParams(seed, "small");
    params.erosion.intensity = 0.15;
    const size = MAP_SIZES.small.size;
    const clean = createOverrides(size);
    const { analysis } = generateMap(params, clean);

    let target = -1;
    for (let k = 0; k < analysis.field.data.length; k++) {
      if (analysis.field.data[k]! > 20 && analysis.biomeField.biome[k] !== Biome.Rock) {
        target = k;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);

    const before = analyseBake(createBake(analysis.field, params, analysis.spawns, clean));
    const painted = createOverrides(size);
    setBiomeOverride(painted, target % size, (target - (target % size)) / size, Biome.Rock);
    const after = analyseBake(createBake(analysis.field, params, analysis.spawns, painted));

    expect(after.biomeField.biome[target]).toBe(Biome.Rock);
    expect(after.nav.walkable).toEqual(before.nav.walkable);
  });

  it("survives an encode/decode round trip with identical derivation", () => {
    // The realistic path: the host bakes, the bytes travel, a peer decodes and
    // derives. Heights are quantized on the way IN, so a round trip must be exact.
    const viaBytes = decodeBake(encodeBake(bake));
    expect(viaBytes.heights).toEqual(bake.heights);
    const a = analyseBake(bake);
    const b = analyseBake(viaBytes);
    expect(b.nav.walkable).toEqual(a.nav.walkable);
    expect(b.biomeField.biome).toEqual(a.biomeField.biome);
  });

  it("carries biome overrides through the bake into the derivation", () => {
    // Overrides are the one thing the bake stores rather than re-derives, so a
    // painted glade must survive encode → decode → analyse.
    const params = defaultGeneratorParams(99, "small");
    params.erosion.enabled = false;
    const size = MAP_SIZES.small.size;
    const overrides = createOverrides(size);
    const { analysis } = generateMap(params, overrides);

    // Find a land cell and paint it rock, which no default land cell here is.
    let target = -1;
    for (let k = 0; k < analysis.field.data.length; k++) {
      if (analysis.field.data[k]! > 20 && analysis.biomeField.biome[k] !== Biome.Rock) {
        target = k;
        break;
      }
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const i = target % size;
    const j = (target - i) / size;
    setBiomeOverride(overrides, i, j, Biome.Rock);

    const bakeWithPaint = createBake(analysis.field, params, analysis.spawns, overrides);
    const decoded = decodeBake(encodeBake(bakeWithPaint));
    expect(analyseBake(decoded).biomeField.biome[target]).toBe(Biome.Rock);
  });

  it("reports monotone progress that ends at 1", () => {
    const seen: number[] = [];
    analyseBake(bake, (r) => seen.push(r.overall));
    expect(seen.length).toBeGreaterThan(3);
    for (let k = 1; k < seen.length; k++) {
      expect(seen[k]!).toBeGreaterThanOrEqual(seen[k - 1]!);
    }
    expect(seen.at(-1)).toBeCloseTo(1, 6);
  });
});

describe("decodeBake rejects malformed bytes", () => {
  const { bake, buffer } = smallBake(7);

  /** Rewrite the header JSON of a valid bake, keeping the framing consistent. */
  function withHeader(mutate: (h: Record<string, unknown>) => void): ArrayBuffer {
    const view = new DataView(buffer);
    const jsonLen = view.getUint32(8, true);
    const json = new TextDecoder().decode(new Uint8Array(buffer, 12, jsonLen));
    const header = JSON.parse(json) as Record<string, unknown>;
    mutate(header);
    const bytes = new TextEncoder().encode(JSON.stringify(header));
    const padded = bytes.length + (bytes.length % 2);
    const heightBytes = bake.heights.length * 2;
    const out = new ArrayBuffer(12 + padded + heightBytes);
    const ov = new DataView(out);
    ov.setUint32(0, view.getUint32(0, true), true);
    ov.setUint16(4, BAKE_FORMAT_VERSION, true);
    ov.setUint16(6, 0, true);
    ov.setUint32(8, bytes.length, true);
    new Uint8Array(out, 12, bytes.length).set(bytes);
    new Int16Array(out, 12 + padded, bake.heights.length).set(bake.heights);
    return out;
  }

  it("accepts the encoder's own output", () => {
    expect(() => decodeBake(buffer)).not.toThrow();
  });

  it("accepts the encoder's header through the schema", () => {
    // Keeps the hand-written `BakeHeader` (which pins canonical key order) and the
    // Zod schema from drifting apart — a structural type assertion would pass while
    // the key ORDER silently diverged, so this checks the actual bytes instead.
    const view = new DataView(buffer);
    const jsonLen = view.getUint32(8, true);
    const json = new TextDecoder().decode(new Uint8Array(buffer, 12, jsonLen));
    expect(BakeHeaderSchema.safeParse(JSON.parse(json)).success).toBe(true);
  });

  it("rejects a buffer shorter than the header", () => {
    expect(() => decodeBake(new ArrayBuffer(8))).toThrow(/too short/);
  });

  it("rejects bad magic", () => {
    const bad = buffer.slice(0);
    new DataView(bad).setUint32(0, 0xdeadbeef, true);
    expect(() => decodeBake(bad)).toThrow(/bad magic/);
  });

  it("rejects an unsupported format version", () => {
    const bad = buffer.slice(0);
    new DataView(bad).setUint16(4, BAKE_FORMAT_VERSION + 1, true);
    expect(() => decodeBake(bad)).toThrow(/format version/);
  });

  it("rejects a header that is not valid JSON", () => {
    const bad = buffer.slice(0);
    // Replace the opening brace with a comma, so the header reads `,"size":…`.
    new Uint8Array(bad, 12, 1).set([0x2c]);
    expect(() => decodeBake(bad)).toThrow(/valid JSON/);
  });

  it("rejects an absurd size instead of allocating for it", () => {
    // THE defect this schema exists for: `size * size` used to size an Int16Array
    // straight from unvalidated JSON, so `size: 100000` asked for 20 GB.
    expect(() => decodeBake(withHeader((h) => (h.size = 100000)))).toThrow();
  });

  it("rejects a size that is not one of the three legal rasters", () => {
    expect(() => decodeBake(withHeader((h) => (h.size = 512)))).toThrow();
  });

  it("rejects a wrong cell size", () => {
    expect(() => decodeBake(withHeader((h) => (h.cellSize = CELL_SIZE * 2)))).toThrow();
  });

  it("rejects an out-of-range hydrology parameter", () => {
    expect(() =>
      decodeBake(withHeader((h) => ((h.hydrology as Record<string, number>).riverDensity = 1e9))),
    ).toThrow();
  });

  it("rejects more spawns than any map may have", () => {
    expect(() =>
      decodeBake(
        withHeader((h) => {
          h.spawns = Array.from({ length: 40 }, (_, k) => ({ x: k, z: k }));
        }),
      ),
    ).toThrow();
  });

  it("rejects truncated height data", () => {
    expect(() => decodeBake(buffer.slice(0, buffer.byteLength - 64))).toThrow(/expected \d+ bytes/);
  });

  it("rejects trailing garbage rather than ignoring it", () => {
    // `<=` would accept this. Two peers holding "the same" bake with different
    // trailing bytes would hash differently, which is the failure this prevents.
    const padded = new ArrayBuffer(buffer.byteLength + 16);
    new Uint8Array(padded).set(new Uint8Array(buffer));
    expect(() => decodeBake(padded)).toThrow(/expected \d+ bytes/);
  });
});
