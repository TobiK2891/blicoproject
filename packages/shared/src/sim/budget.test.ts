/**
 * Measured costs of the simulation, per map size.
 *
 * The counterpart to `terrain/budget.test.ts`, which CLAUDE.md credits with catching four
 * real defects. Same idea: print a table and assert only loose ceilings, so a change that
 * makes the engine quietly ten times more expensive fails here instead of being discovered
 * as a stutter in a real match.
 *
 * Run with `--reporter=verbose` to read the numbers.
 *
 * The assertions are deliberately generous. This runs on whatever machine happens to build
 * the project, so a tight time bound would be a flaky test rather than a useful one. The
 * table is the product; the bounds only catch order-of-magnitude regressions.
 */

import { describe, expect, it } from "vitest";
import { CELL_SIZE, createHeightfield, MAP_SIZES, type MapSizeKey } from "../terrain/field";
import {
  createExploredMask,
  createVisionField,
  recomputeVision,
  STRENGTH_MAX,
  VISIBLE_THRESHOLD,
} from "../terrain/visibility";
import { SIM_VERSION } from "../version";
import { checksumState } from "./checksum";
import { DEFAULT_GAME_CONFIG, SETTLER_SIGHT } from "./config";
import { buildSimContext, type SimContext } from "./context";
import { runtimeFor } from "./runtime";
import { createPathScratchFor, findPath, pathBudgetFor } from "./path/astar";
import { snapToWalkable } from "./path/grid";
import { toSnapshot } from "./snapshot";
import { createInitialState } from "./step/init";
import { step } from "./step/step";
import type { Command } from "./commands/types";

/**
 * A map with a diagonal barrier maze, so a corner-to-corner query cannot early-out on a
 * straight line and has to do real search work. Measuring the straight-line case would
 * report a cost the engine never actually pays when it matters.
 */
function mazeContext(sizeKey: MapSizeKey): SimContext {
  const size = MAP_SIZES[sizeKey].size;
  const walkable = new Uint8Array(size * size).fill(1);

  // Ocean border.
  for (let k = 0; k < size; k++) {
    walkable[k] = 0;
    walkable[(size - 1) * size + k] = 0;
    walkable[k * size] = 0;
    walkable[k * size + size - 1] = 0;
  }
  // Comb walls perpendicular to the diagonal, each with one opening, alternating sides.
  const spacing = Math.max(8, Math.floor(size / 12));
  let flip = false;
  for (let i = spacing; i < size - spacing; i += spacing) {
    for (let j = 1; j < size - 1; j++) walkable[j * size + i] = 0;
    const gap = flip ? 3 : size - 6;
    for (let j = gap; j < gap + 4 && j < size - 1; j++) walkable[j * size + i] = 1;
    flip = !flip;
  }

  const field = createHeightfield(size, CELL_SIZE);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) field.data[j * size + i] = 30 + (i + j) * 0.5;
  }

  const spawns = [
    { x: 3 * CELL_SIZE, z: 3 * CELL_SIZE },
    { x: (size - 4) * CELL_SIZE, z: (size - 4) * CELL_SIZE },
  ];
  return buildSimContext(
    {
      size,
      cellSize: CELL_SIZE,
      seed: 7,
      field,
      walkable,
      isWater: new Uint8Array(size * size),
      spawns,
    },
    "d".repeat(64),
  );
}

/**
 * The realistic case: open ground scattered with lakes and rock outcrops.
 *
 * This is the shape a generated map actually has — obstacles to skirt, never a barrier that
 * has to be circumnavigated. Two earlier attempts at this fixture were both wrong in
 * instructive ways: a fully open map let the straight-line early-out answer the query with
 * zero expansions, and a single map-spanning ridge with one pass forced the search to explore
 * half the graph, making the "realistic" number a second pathological one.
 *
 * The obstacles are laid out from a fixed lattice with a per-cell offset, so the numbers are
 * stable run to run and the diagonal cannot slip through cleanly.
 */
function scatteredContext(sizeKey: MapSizeKey): SimContext {
  const size = MAP_SIZES[sizeKey].size;
  const walkable = new Uint8Array(size * size).fill(1);
  for (let k = 0; k < size; k++) {
    walkable[k] = 0;
    walkable[(size - 1) * size + k] = 0;
    walkable[k * size] = 0;
    walkable[k * size + size - 1] = 0;
  }

  // ABSOLUTE in cells, not a fraction of the map. Terrain features have a real size: a lake is
  // a few hundred metres across whether it sits on a 4 km map or a 16 km one. Scaling them
  // with the footprint made the large map almost empty, so a 2 km order there was answered by
  // the straight-line early-out and measured nothing.
  const spacing = 20; // 320 m between obstacle centres
  const radius = 6; //   ~96 m across
  for (let bj = spacing; bj < size - spacing; bj += spacing) {
    for (let bi = spacing; bi < size - spacing; bi += spacing) {
      // Offset alternate rows so the gaps never line up into a straight corridor.
      const cx = bi + ((bj / spacing) % 2 === 0 ? 0 : spacing >> 1);
      for (let j = bj - radius; j <= bj + radius; j++) {
        for (let i = cx - radius; i <= cx + radius; i++) {
          if (i < 1 || j < 1 || i >= size - 1 || j >= size - 1) continue;
          const di = i - cx;
          const dj = j - bj;
          if (di * di + dj * dj <= radius * radius) walkable[j * size + i] = 0;
        }
      }
    }
  }

  const field = createHeightfield(size, CELL_SIZE);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) field.data[j * size + i] = 30 + (i + j) * 0.5;
  }
  const spawns = [
    { x: 3 * CELL_SIZE, z: 3 * CELL_SIZE },
    { x: (size - 4) * CELL_SIZE, z: (size - 4) * CELL_SIZE },
  ];
  return buildSimContext(
    {
      size,
      cellSize: CELL_SIZE,
      seed: 7,
      field,
      walkable,
      isWater: new Uint8Array(size * size),
      spawns,
    },
    "c".repeat(64),
  );
}

interface PathMeasure {
  ms: number;
  waypoints: number;
  complete: boolean;
  expansions: number;
  budget: number;
}

interface Measured {
  contextMs: number;
  nodes: number;
  regions: number;
  retainedKiB: number;
  realistic: PathMeasure;
  pathological: PathMeasure;
  stepMsPer1000: number;
  checksumMs: number;
  snapshotBytes: number;
  visionMs: number;
  visibleCells: number;
  exploredRleBytes: number;
}

/** A timed query between two world points. */
function measurePath(
  ctx: SimContext,
  scratch: ReturnType<typeof createPathScratchFor>,
  from: { x: number; z: number },
  to: { x: number; z: number },
): PathMeasure {
  const grid = ctx.pathGrid;
  const nav = { size: ctx.size, walkable: ctx.walkable };
  const fromNode = snapToWalkable(grid, from.x, from.z, 6);
  const toNode = snapToWalkable(grid, to.x, to.z, 6);
  const budget = pathBudgetFor(grid);
  const t = performance.now();
  const path = findPath(grid, nav, scratch, fromNode, toNode, from.x, from.z, { budget });
  const ms = performance.now() - t;
  return {
    ms,
    waypoints: path?.points.length ?? -1,
    complete: path?.complete ?? false,
    expansions: path?.expansions ?? -1,
    budget,
  };
}

/**
 * Length of a TYPICAL order, in metres.
 *
 * Corner-to-corner is the wrong thing to call realistic: on a 16 km map that is 22 km of
 * walking, which at 4 m/s is ninety-four minutes. Nobody issues that order and expects it to
 * resolve in one go. Two kilometres is a long deliberate march — about eight minutes — and it
 * is the length the budget has to serve comfortably.
 */
const TYPICAL_ORDER_M = 2000;

function measure(sizeKey: MapSizeKey): Measured {
  const size = MAP_SIZES[sizeKey].size;

  const t0 = performance.now();
  const ctx = mazeContext(sizeKey);
  const contextMs = performance.now() - t0;

  const grid = ctx.pathGrid;
  // What a match holds for the whole of its life. The transient peak during `analyseBake` is
  // several times this and is measured in the terrain suite, not here.
  const retainedKiB =
    (ctx.field.data.byteLength +
      ctx.walkable.byteLength +
      grid.walkable.byteLength +
      grid.region.byteLength) /
    1024;

  const scratch = createPathScratchFor(size);
  const runtime = runtimeFor(ctx, scratch);
  // Two queries, because one number would mislead: the typical order is what a match pays
  // constantly and must have headroom; the pathological one is what bounds the worst tick.
  const scattered = scatteredContext(sizeKey);
  const start = { x: 3 * CELL_SIZE, z: 3 * CELL_SIZE };
  // A diagonal 2 km order, clamped so it stays on the map even on the smallest footprint.
  const reach = Math.min(TYPICAL_ORDER_M, (size - 8) * CELL_SIZE) / Math.SQRT2;
  const realistic = measurePath(scattered, scratch, start, {
    x: start.x + reach,
    z: start.z + reach,
  });
  const pathological = measurePath(ctx, scratch, ctx.spawns[0]!, ctx.spawns[1]!);

  const players = [
    { slot: 0, spawnIndex: 0 },
    { slot: 1, spawnIndex: 1 },
  ];
  let state = createInitialState(ctx, players);
  // One order each, so movement, separation and path consumption all run every tick rather
  // than measuring an idle loop.
  const orders: Command[] = [
    {
      type: "moveUnits",
      owner: 0,
      unitIds: [1],
      x: ctx.spawns[1]!.x,
      z: ctx.spawns[1]!.z,
      queue: false,
    },
    {
      type: "moveUnits",
      owner: 1,
      unitIds: [2],
      x: ctx.spawns[0]!.x,
      z: ctx.spawns[0]!.z,
      queue: false,
    },
  ];
  state = step(state, orders, DEFAULT_GAME_CONFIG, runtime);

  const t2 = performance.now();
  for (let k = 0; k < 1000; k++) state = step(state, [], DEFAULT_GAME_CONFIG, runtime);
  const stepMsPer1000 = performance.now() - t2;

  const t3 = performance.now();
  for (let k = 0; k < 100; k++) checksumState(state, ctx, SIM_VERSION);
  const checksumMs = (performance.now() - t3) / 100;

  // Fog: the cost of a full restamp for one source, which is what a tick pays per moving unit.
  // Measured directly rather than inferred from the step loop, because `fog.ts` skips entirely when
  // nothing crossed a cell boundary — so a tick average would report almost zero and hide the real
  // per-move cost.
  const vision = createVisionField(size);
  const explored = createExploredMask(size);
  const centre = ctx.extent / 2;
  const t4 = performance.now();
  const RESTAMPS = 20;
  for (let k = 0; k < RESTAMPS; k++) {
    // Move the source each time so the change detector cannot short-circuit and so the clear path
    // is exercised too.
    recomputeVision(vision, explored, ctx.field, [
      { x: centre + k * CELL_SIZE, z: centre, radius: SETTLER_SIGHT },
    ]);
  }
  const visionMs = (performance.now() - t4) / RESTAMPS;
  // Cells seen WELL ENOUGH to count, not a sum of strengths — visibility is graded now, so a plain
  // reduce would report ~457 000 and mean nothing.
  const seenByte = VISIBLE_THRESHOLD * STRENGTH_MAX;
  let visibleCells = 0;
  for (const strength of vision.cells) if (strength >= seenByte) visibleCells++;
  const exploredRleBytes = JSON.stringify(toSnapshot(state).players[0]?.ex ?? []).length;

  const snapshotBytes = JSON.stringify(toSnapshot(state)).length;

  return {
    contextMs,
    nodes: grid.size * grid.size,
    regions: grid.regionSizes.length,
    retainedKiB,
    realistic,
    pathological,
    stepMsPer1000,
    checksumMs,
    snapshotBytes,
    visionMs,
    visibleCells,
    exploredRleBytes,
  };
}

describe("simulation budgets", () => {
  const sizes: MapSizeKey[] = ["small", "medium", "large"];

  for (const sizeKey of sizes) {
    describe(sizeKey, () => {
      const m = measure(sizeKey);
      const describePath = (p: PathMeasure) =>
        `${p.ms.toFixed(1)} ms, ${p.expansions}/${p.budget} expansions, ${p.waypoints} wp (${
          p.complete ? "complete" : "partial"
        })`;
      console.log(
        [
          `[${sizeKey}] context ${m.contextMs.toFixed(1)} ms`,
          `${m.nodes} nodes / ${m.regions} regions`,
          `retained ${m.retainedKiB.toFixed(0)} KiB`,
          `realistic path ${describePath(m.realistic)}`,
          `\n         worst path ${describePath(m.pathological)}`,
          `1000 ticks ${m.stepMsPer1000.toFixed(1)} ms`,
          `checksum ${m.checksumMs.toFixed(3)} ms`,
          `snapshot ${m.snapshotBytes} B`,
          `\n         vision ${m.visionMs.toFixed(2)} ms/restamp → ${m.visibleCells} cells`,
          `explored RLE ${m.exploredRleBytes} B`,
        ].join(" | "),
      );

      it("builds the search graph quickly enough to sit in a match start", () => {
        // It runs once, inside a loading screen that already costs ~100 ms for hydrology.
        expect(m.contextMs).toBeLessThan(2000);
      });

      it("completes a typical 2 km order with budget to spare", () => {
        // The number that matters for ordinary play. If this ever needs more than half the
        // per-query cap, normal orders are close to returning partial routes and the cap — or
        // the search — has to change.
        expect(m.realistic.complete).toBe(true);
        expect(m.realistic.waypoints).toBeGreaterThan(1);
        expect(m.realistic.expansions).toBeLessThan(m.realistic.budget / 2);
      });

      it("gives up on a pathological query instead of stalling the tick", () => {
        // A serpentine maze defeats the heuristic completely: the goal is diagonally
        // opposite but every wall forces a detour to the far edge. This is the worst case
        // the budget exists for, and giving up with a partial route is the CORRECT answer —
        // the unit walks as far as it can. What must not happen is spending a whole tick.
        expect(m.pathological.waypoints).toBeGreaterThan(2);
        expect(m.pathological.expansions).toBeLessThanOrEqual(m.pathological.budget + 1);
      });

      it("bounds the worst-case query by expansions, which is what costs the time", () => {
        // The DETERMINISTIC bound, and the real guard. Wall-clock time here depends on what
        // else the machine is doing — an earlier version of this test asserted `< 20 ms` and
        // flaked when the same query measured 10.2 ms once and 15.5 ms under suite load. The
        // printed table is where the timing belongs; an assertion on it is a coin flip.
        expect(m.pathological.expansions).toBeLessThanOrEqual(m.pathological.budget + 1);
        // Generous enough to be load-independent, tight enough to catch a tenfold
        // regression — which is the class of mistake this file exists for. The measured
        // figure is ~10 ms, and it was 48 ms before the per-query cap became a constant.
        expect(m.pathological.ms).toBeLessThan(200);
      });

      it("steps far faster than real time", () => {
        // 1000 ticks is 50 s of match. Anything close to that would mean a peer cannot
        // catch up after a stall, which is what makes rejoining feel broken.
        expect(m.stepMsPer1000).toBeLessThan(2000);
      });

      it("keeps the checksum cheap enough to run often", () => {
        // Every 100 ticks per peer. Once fog bitsets are folded in this is the number to
        // watch, which is why it is measured before they exist.
        expect(m.checksumMs).toBeLessThan(5);
      });

      it("keeps retained memory within a per-match budget", () => {
        // 50 concurrent large matches on one server is the shape to stay under.
        expect(m.retainedKiB).toBeLessThan(8 * 1024);
      });

      it("keeps a snapshot small enough to persist every ten seconds", () => {
        // The predecessor wrote 5.2 MB per match file, >99.9 % of it map data.
        expect(m.snapshotBytes).toBeLessThan(64 * 1024);
      });

      it("restamps vision fast enough for eight moving units per tick", () => {
        // A tick is 50 ms and eight players could all be moving, so one restamp has to be a small
        // fraction of that. This is the number that condemned the first implementation's successor
        // — a naive per-cell march with `sampleHeight` — and vindicated the integer-lookup version.
        expect(m.visionMs).toBeLessThan(6);
      });

      it("reveals a full disc rather than a sample of one", () => {
        // ~1 800 cells at a 384 m radius on a 16 m raster. A materially smaller number means the
        // coverage is incomplete, which is what the perimeter-ray version got wrong: it revealed
        // 141 cells and produced a speckled fog.
        expect(m.visibleCells).toBeGreaterThan(1500);
      });

      it("keeps the explored set cheap to persist", () => {
        // RLE over set-bit runs. Early in a match the explored region is a couple of discs, so this
        // is hundreds of bytes against 131 KB for the raw bitset on the largest map.
        expect(m.exploredRleBytes).toBeLessThan(8 * 1024);
      });
    });
  }
});
