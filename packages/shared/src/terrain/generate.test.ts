import { describe, expect, it } from "vitest";
import { Biome } from "./biome";
import { MAP_SIZES, extentOf } from "./field";
import { analyse, generateBase, generateMap, type ProgressReport } from "./generate";
import { addHeightDelta, createOverrides } from "./overrides";
import { defaultGeneratorParams, MAX_WALK_SLOPE } from "./params";
import { validateSpawn } from "./spawns";

const SIZE = MAP_SIZES.small.size;

/** A cheap but representative run: erosion on, intensity low enough to stay fast. */
function params(seed = 2026) {
  const p = defaultGeneratorParams(seed, "small");
  p.erosion.intensity = 0.15;
  return p;
}

const noOverrides = () => createOverrides(SIZE);

describe("generateMap", () => {
  const { base, analysis } = generateMap(params(), noOverrides());

  it("produces a field of the declared size and extent", () => {
    expect(analysis.field.size).toBe(SIZE);
    expect(extentOf(analysis.field)).toBe(MAP_SIZES.small.extent);
    expect(base.eroded.length).toBe(SIZE * SIZE);
  });

  it("places sea level at y = 0, with both land and water present", () => {
    let land = 0;
    let sea = 0;
    for (let k = 0; k < analysis.field.data.length; k++) {
      if (analysis.field.data[k]! > 0) land++;
      else sea++;
    }
    expect(land).toBeGreaterThan(0);
    expect(sea).toBeGreaterThan(0);
  });

  it("frames the map with ocean so no land runs off the edge", () => {
    const { size, data } = analysis.field;
    for (let i = 0; i < size; i++) {
      expect(data[i]!).toBeLessThanOrEqual(0);
      expect(data[(size - 1) * size + i]!).toBeLessThanOrEqual(0);
      expect(data[i * size]!).toBeLessThanOrEqual(0);
      expect(data[i * size + size - 1]!).toBeLessThanOrEqual(0);
    }
  });

  it("derives rivers that all run downhill into the sea, a lake or a confluence", () => {
    expect(analysis.hydrology.rivers.length).toBeGreaterThan(0);
    for (const river of analysis.hydrology.rivers) {
      for (let k = 1; k < river.points.length; k++) {
        expect(river.points[k]!.y).toBeLessThanOrEqual(river.points[k - 1]!.y + 1e-4);
      }
    }
  });

  it("classifies land into more than one biome", () => {
    const seen = new Set<number>();
    for (let k = 0; k < analysis.biomeField.biome.length; k++) {
      seen.add(analysis.biomeField.biome[k]!);
    }
    seen.delete(Biome.Water);
    expect(seen.size).toBeGreaterThan(1);
  });

  it("marks nothing walkable that is water or too steep", () => {
    const { walkable } = analysis.nav;
    const { data } = analysis.field;
    for (let k = 0; k < walkable.length; k++) {
      if (walkable[k] !== 1) continue;
      expect(data[k]!).toBeGreaterThan(0);
      expect(analysis.hydrology.isWater[k]!).toBe(0);
      expect(analysis.biomeField.slope[k]!).toBeLessThanOrEqual(MAX_WALK_SLOPE);
    }
  });

  it("finds one dominant walkable landmass", () => {
    expect(analysis.nav.largestRegion).toBeGreaterThanOrEqual(0);
    expect(analysis.nav.walkableFraction).toBeGreaterThan(0.05);
  });

  it("proposes the requested number of valid, well-separated spawns", () => {
    expect(analysis.spawns.length).toBe(params().spawn.playerCount);
    for (let s = 0; s < analysis.spawns.length; s++) {
      const spawn = analysis.spawns[s]!;
      const issues = validateSpawn(
        analysis.spawnContext,
        params().spawn,
        spawn.x,
        spawn.z,
        analysis.spawns,
        s,
      );
      // The only issue tolerated is "too-close", and only when the map genuinely
      // could not hold the requested separation — which `separationUsed` reports.
      for (const issue of issues) {
        if (issue.code === "too-close") {
          expect(analysis.spawnAnalysis.separationUsed).toBeLessThan(
            params().spawn.minSeparation,
          );
        } else {
          expect(issue.code).toBe("__no_issue_expected__");
        }
      }
      expect(spawn.score.total).toBeGreaterThan(0);
    }
  });

  it("puts every spawn on the main landmass", () => {
    const { field, nav } = analysis;
    for (const spawn of analysis.spawns) {
      const i = Math.round(spawn.x / field.cellSize);
      const j = Math.round(spawn.z / field.cellSize);
      expect(nav.region[j * field.size + i]!).toBe(nav.largestRegion);
    }
  });
});

describe("the waterline slider", () => {
  /** Land fraction for a given waterline, shape only (erosion adds nothing here). */
  const landFractionAt = (waterLine: number) => {
    const p = params();
    p.shape.waterLine = waterLine;
    p.erosion.enabled = false;
    const base = generateBase(p);
    let land = 0;
    for (let k = 0; k < base.eroded.length; k++) if (base.eroded[k]! > 0) land++;
    return land / base.eroded.length;
  };

  it("sweeps continuously from archipelago to continuous land", () => {
    const archipelago = landFractionAt(0.7);
    const coast = landFractionAt(0.1);
    const inland = landFractionAt(-0.6);
    expect(archipelago).toBeLessThan(coast);
    expect(coast).toBeLessThan(inland);
    // The extremes really are the two ends the design promises: barely any land
    // at one end, a continuous landmass at the other.
    expect(archipelago).toBeLessThan(0.12);
    expect(inland).toBeGreaterThan(0.5);
  });

  it("is monotone across the whole range, with no mode boundary to fall off", () => {
    let previous = Infinity;
    for (const waterLine of [-0.8, -0.4, 0, 0.3, 0.6, 0.9]) {
      const land = landFractionAt(waterLine);
      expect(land).toBeLessThanOrEqual(previous);
      previous = land;
    }
  });
});

describe("erosion", () => {
  it("is deterministic and actually moves material", () => {
    const p = params();
    const a = generateBase(p);
    const b = generateBase(p);
    expect(Array.from(a.eroded)).toEqual(Array.from(b.eroded));
    expect(a.erosionStats.droplets).toBeGreaterThan(0);
    expect(a.erosionStats.steps).toBeGreaterThan(a.erosionStats.droplets);

    const flat = params();
    flat.erosion.enabled = false;
    const untouched = generateBase(flat);
    let changed = 0;
    for (let k = 0; k < a.eroded.length; k++) {
      if (Math.abs(a.eroded[k]! - untouched.eroded[k]!) > 0.01) changed++;
    }
    expect(changed).toBeGreaterThan(a.eroded.length * 0.05);
  });
});

describe("analyse with overrides", () => {
  it("re-uses the cached base, so sculpting never re-erodes", () => {
    const base = generateBase(params());
    const snapshot = Array.from(base.eroded);
    const o = createOverrides(SIZE);
    addHeightDelta(o, 128, 128, 60);
    analyse(base, o);
    // `analyse` must not mutate the cached base — that is what makes repeated
    // strokes cheap and undo exact.
    expect(Array.from(base.eroded)).toEqual(snapshot);
  });

  it("lifts the sculpted vertex in the derived field", () => {
    const base = generateBase(params());
    const plain = analyse(base, createOverrides(SIZE));
    const o = createOverrides(SIZE);
    addHeightDelta(o, 128, 128, 60);
    const sculpted = analyse(base, o);
    const k = 128 * SIZE + 128;
    expect(sculpted.field.data[k]! - plain.field.data[k]!).toBeCloseTo(60, 4);
  });

  it("keeps author spawn positions instead of re-proposing them", () => {
    const base = generateBase(params());
    const first = analyse(base, createOverrides(SIZE));
    expect(first.spawns.length).toBeGreaterThan(0);

    // Nudge one spawn the way a drag would, then re-analyse.
    const moved = first.spawns.map((s) => ({ x: s.x, z: s.z }));
    moved[0] = { x: moved[0]!.x + 64, z: moved[0]!.z - 32 };
    const again = analyse(base, createOverrides(SIZE), moved);

    expect(again.spawns.map((s) => [s.x, s.z])).toEqual(moved.map((s) => [s.x, s.z]));
    // The moved spawn is re-scored at its new position rather than left stale.
    expect(again.spawns[0]!.score.total).toBeGreaterThan(0);
  });
});

describe("progress reporting", () => {
  it("is monotone and ends at 1", () => {
    const reports: ProgressReport[] = [];
    const p = params();
    p.erosion.intensity = 0.05;
    generateMap(p, noOverrides(), [], (r) => reports.push(r));
    expect(reports.length).toBeGreaterThan(3);
    for (let k = 1; k < reports.length; k++) {
      expect(reports[k]!.overall).toBeGreaterThanOrEqual(reports[k - 1]!.overall - 1e-9);
    }
    expect(reports[reports.length - 1]!.overall).toBeCloseTo(1, 6);
  });
});
