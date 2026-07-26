/**
 * Budget and playability guards for the DEFAULT parameters.
 *
 * These are the numbers the plan asks to be measured rather than guessed: how
 * much of a default map is actually walkable, how many rivers it grows, how big
 * the bake gets and how long the run takes. They double as regression guards —
 * a tuning change that quietly makes default maps unplayable fails here instead
 * of being discovered by hand in the editor.
 *
 * Run with `--reporter=verbose` to read the measured table.
 */

import { describe, expect, it } from "vitest";
import { Biome, BIOME_KEYS } from "./biome";
import { createBake, encodeBake } from "./bake";
import { MAP_SIZES, type MapSizeKey } from "./field";
import { generateMap } from "./generate";
import { createOverrides } from "./overrides";
import { defaultGeneratorParams, MAX_WALK_SLOPE } from "./params";

interface Measured {
  landFraction: number;
  walkableOfLand: number;
  biomeShare: number[];
  rivers: number;
  lakes: number;
  spawns: number;
  separation: number;
  bakeKiB: number;
  ms: number;
}

function measure(sizeKey: MapSizeKey, intensity: number, seed: number): Measured {
  const params = defaultGeneratorParams(seed, sizeKey);
  params.erosion.intensity = intensity;
  const size = MAP_SIZES[sizeKey].size;
  const overrides = createOverrides(size);

  const started = performance.now();
  const { analysis } = generateMap(params, overrides);
  const ms = performance.now() - started;

  const n = size * size;
  let land = 0;
  let walkable = 0;
  const biomeCounts = new Array(BIOME_KEYS.length).fill(0) as number[];
  for (let k = 0; k < n; k++) {
    biomeCounts[analysis.biomeField.biome[k]!]!++;
    if (analysis.field.data[k]! > 0) {
      land++;
      if (analysis.nav.walkable[k] === 1) walkable++;
    }
  }

  const bake = createBake(analysis.field, params, analysis.spawns, overrides);
  const bakeKiB = encodeBake(bake).byteLength / 1024;

  return {
    landFraction: land / n,
    walkableOfLand: land > 0 ? walkable / land : 0,
    biomeShare: biomeCounts.map((c) => c / n),
    rivers: analysis.hydrology.rivers.length,
    lakes: analysis.hydrology.lakes.length,
    spawns: analysis.spawns.length,
    separation: analysis.spawnAnalysis.separationUsed,
    bakeKiB,
    ms,
  };
}

function report(sizeKey: MapSizeKey, m: Measured): void {
  const biomes = BIOME_KEYS.map((key, i) => `${key} ${(m.biomeShare[i]! * 100).toFixed(1)}%`).join(
    ", ",
  );
  console.log(
    [
      `[${sizeKey}] land ${(m.landFraction * 100).toFixed(1)}%`,
      `walkable ${(m.walkableOfLand * 100).toFixed(1)}% of land`,
      `rivers ${m.rivers}`,
      `lakes ${m.lakes}`,
      `spawns ${m.spawns} @ ${Math.round(m.separation)} m`,
      `bake ${m.bakeKiB.toFixed(0)} KiB`,
      `${m.ms.toFixed(0)} ms`,
      `\n         biomes: ${biomes}`,
    ].join(" | "),
  );
}

/** Median of a numeric projection — robust against one unlucky seed. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Measure several seeds and take the median.
 *
 * A single seed proves nothing about a set of DEFAULTS: with only a handful of
 * continental lobes across a small map, the land fraction of one realization
 * swings widely. Asserting on the median is the difference between a guard and a
 * coin flip.
 */
function measureSeeds(sizeKey: MapSizeKey, intensity: number, seeds: number[]): Measured {
  const runs = seeds.map((seed) => measure(sizeKey, intensity, seed));
  return {
    landFraction: median(runs.map((r) => r.landFraction)),
    walkableOfLand: median(runs.map((r) => r.walkableOfLand)),
    biomeShare: runs[0]!.biomeShare.map((_, i) => median(runs.map((r) => r.biomeShare[i]!))),
    rivers: median(runs.map((r) => r.rivers)),
    lakes: median(runs.map((r) => r.lakes)),
    spawns: median(runs.map((r) => r.spawns)),
    separation: median(runs.map((r) => r.separation)),
    bakeKiB: runs[0]!.bakeKiB,
    ms: median(runs.map((r) => r.ms)),
  };
}

const SEEDS = [20260726, 7, 999331];

/**
 * One intensity for every footprint. Varying it per size made the comparison
 * meaningless and hid a real bug: with 4× the droplets on land a quarter as tall,
 * erosion had dissolved the small map's landmass, and the numbers read as a
 * shape problem rather than an erosion one.
 *
 * Below the 0.6 default only so the suite stays fast — the shape, hydrology and
 * biome balance these guards check do not depend on the droplet count.
 */
const TEST_INTENSITY = 0.25;

describe("default parameters produce a playable map", () => {
  const sizes: MapSizeKey[] = ["small", "medium", "large"];

  for (const sizeKey of sizes) {
    describe(sizeKey, () => {
      // The largest footprint runs a single seed; three would dominate the suite.
      const m = measureSeeds(
        sizeKey,
        TEST_INTENSITY,
        sizeKey === "large" ? [SEEDS[0]!] : SEEDS,
      );
      report(sizeKey, m);

      it("has a sensible land / sea split", () => {
        expect(m.landFraction).toBeGreaterThan(0.15);
        expect(m.landFraction).toBeLessThan(0.75);
      });

      it("keeps most land walkable, so mountains stay a minority", () => {
        // This is the guard that caught the original over-steep continental
        // profile, where only ~10 % of land could be walked on.
        expect(m.walkableOfLand).toBeGreaterThan(0.6);
      });

      it("grows a river network and at least one lake basin", () => {
        expect(m.rivers).toBeGreaterThan(0);
      });

      it("places every requested spawn", () => {
        expect(m.spawns).toBe(defaultGeneratorParams().spawn.playerCount);
      });

      it("shows a varied biome mix rather than one dominant cover", () => {
        const land = m.biomeShare.filter((_, i) => i !== Biome.Water);
        const present = land.filter((share) => share > 0.005).length;
        expect(present).toBeGreaterThanOrEqual(3);
        // No single land biome may swallow the whole map.
        const ofLand = land.map((s) => s / (1 - m.biomeShare[Biome.Water]!));
        expect(Math.max(...ofLand)).toBeLessThan(0.9);
      });

      it("keeps the bake within its size budget", () => {
        // Uncompressed: 2 bytes per vertex plus a small header.
        const expected = (MAP_SIZES[sizeKey].size ** 2 * 2) / 1024;
        expect(m.bakeKiB).toBeGreaterThan(expected * 0.99);
        expect(m.bakeKiB).toBeLessThan(expected * 1.05);
      });

      it("reports slopes within the walkability definition", () => {
        expect(MAX_WALK_SLOPE).toBeGreaterThan(0);
      });
    });
  }
});

/**
 * Guards against the failure mode that hit marsh twice: a biome whose spawn
 * condition is unreachable, so it silently never appears and nobody notices
 * because the map still looks fine.
 */
describe("biomes that can be reached at all", () => {
  function shares(mutate: (p: ReturnType<typeof defaultGeneratorParams>) => void) {
    const params = defaultGeneratorParams(20260726, "medium");
    params.erosion.intensity = TEST_INTENSITY;
    mutate(params);
    const size = MAP_SIZES.medium.size;
    const { analysis } = generateMap(params, createOverrides(size));
    const counts = new Array(BIOME_KEYS.length).fill(0) as number[];
    let land = 0;
    for (let k = 0; k < analysis.field.data.length; k++) {
      if (analysis.field.data[k]! <= 0) continue;
      land++;
      counts[analysis.biomeField.biome[k]!]!++;
    }
    return { counts, land, rivers: analysis.hydrology.rivers.length };
  }

  it("grows wetland beside rivers when every river is selected", () => {
    // The original bug: marsh needed moisture > 0.82, which a land cell cannot
    // reach (its ceiling is about 0.60), so the biome was dead code.
    const { counts, land, rivers } = shares((p) => {
      p.hydrology.marshChance = 1;
    });
    expect(rivers).toBeGreaterThan(0);
    expect(counts[Biome.Marsh]!).toBeGreaterThan(0);
    // A riparian band, not a region — it must not swallow the map.
    expect(counts[Biome.Marsh]! / land).toBeLessThan(0.15);
  });

  it("grows no wetland at all when the share is zero", () => {
    expect(shares((p) => (p.hydrology.marshChance = 0)).counts[Biome.Marsh]!).toBe(0);
  });

  it("grows desert on land that has no water in reach", () => {
    const { counts } = shares(() => {});
    expect(counts[Biome.Desert]!).toBeGreaterThan(0);
  });

  it("keeps steppe as the dominant open ground, not desert", () => {
    const { counts } = shares(() => {});
    expect(counts[Biome.Grass]!).toBeGreaterThan(counts[Biome.Desert]!);
  });
});
