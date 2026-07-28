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
import { Biome } from "../terrain/biome";
import {
  CELL_SIZE,
  CHUNK_CELLS,
  createHeightfield,
  MAP_SIZES,
  type MapSizeKey,
} from "../terrain/field";
import {
  createExploredMask,
  createVisionField,
  recomputeVision,
  STRENGTH_MAX,
  VISIBLE_THRESHOLD,
} from "../terrain/visibility";
import { SIM_VERSION } from "../version";
import { checksumState } from "./checksum";
import { DEFAULT_GAME_CONFIG, RIPEN_TICKS, SETTLER_SIGHT } from "./config";
import { buildSimContext, type SimContext } from "./context";
import { runtimeFor } from "./runtime";
import { createTreeIndex, deriveChunk, treeWithin } from "./zones/trees";
import { plantedByChunk } from "./zones/planting";
import { zoneSizeOf } from "./zones/grid";
import { GOOD_COUNT, JobKind } from "./econ/goods";
import { BuildingKind } from "./econ/buildings";
import { storeForJob } from "./jobs/assign";
import { CARRYING_NONE, WorkPhase } from "./jobs/types";
import { consumeFood } from "./step/upkeep";
import { buildZoneMap } from "./zones/overlap";
import { ZoneKind } from "./zones/types";
import { NO_PARCELS, parcelCells, parcelCount, stageOf } from "./zones/parcels";
import {
  MAX_BUILDINGS_PER_SETTLEMENT,
  MAX_SETTLEMENTS_PER_MATCH,
  MAX_ZONE_CELLS,
} from "../protocol/limits";
import { createPathScratchFor, findPath, pathBudgetFor } from "./path/astar";
import { snapToWalkable } from "./path/grid";
import { toSnapshot } from "./snapshot";
import { createInitialState } from "./step/init";
import { step } from "./step/step";
import type { Command } from "./commands/types";
import type { GameState, Zone } from "./types";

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
  const ground = groundFor(walkable, size);
  return buildSimContext(
    {
      size,
      cellSize: CELL_SIZE,
      seed: 7,
      field,
      walkable,
      isWater: new Uint8Array(size * size),
      biome: ground.biome,
      treeDensity: ground.density,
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
  const ground = groundFor(walkable, size);
  return buildSimContext(
    {
      size,
      cellSize: CELL_SIZE,
      seed: 7,
      field,
      walkable,
      isWater: new Uint8Array(size * size),
      biome: ground.biome,
      treeDensity: ground.density,
      spawns,
    },
    "c".repeat(64),
  );
}

/**
 * A plausible biome and tree density for a fixture that only states its walkability.
 *
 * Deliberately not filled flat. These fixtures MEASURE, and the two things the new fields are read
 * for — deriving canonical trees, and testing zone validity — both cost in proportion to how much
 * forest there is. A uniform grass field with no trees would report a canonical-tree derivation of
 * nearly zero and call it the budget.
 *
 * Unwalkable stands for the lakes and outcrops these fixtures build, so it reads as water; the rest
 * alternates broad forest bands with open ground, which is roughly the mix `terrain/budget.test.ts`
 * measures on real maps (~17 % forest, ~6 % grass of a whole map, so a majority of the LAND).
 */
function groundFor(walkable: Uint8Array, size: number): { biome: Uint8Array; density: Uint8Array } {
  const biome = new Uint8Array(size * size);
  const density = new Uint8Array(size * size);
  for (let j = 0; j < size; j++) {
    // 24-cell bands, ~384 m — a forest at the scale hydrology actually produces one.
    const wooded = Math.floor(j / 24) % 2 === 0;
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      if (walkable[k] !== 1) {
        biome[k] = Biome.Water;
        continue;
      }
      biome[k] = wooded ? Biome.Forest : Biome.Grass;
      density[k] = wooded ? 210 : 30;
    }
  }
  return { biome, density };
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
  /** Cold derivation of one 512 m chunk's canonical trees. */
  treeChunkMs: number;
  /** One "is there a tree within reach" query, warm. The per-cell cost of a brush stroke. */
  treeReachMs: number;
  /** A whole zone's worth of those queries — what one `paintZone` really costs. */
  zoneStrokeMs: number;
  /** One rebuild of the derived cell-owner map. */
  zoneMapMs: number;
  /** Deriving every parcel of a full-size field: the answer a farmer, the panel and the crop layer ask. */
  parcelsMs: number;
  /** One `storeForJob` over a full board, with the preferred store placed last so the scan is worst-case. */
  storeScanMs: number;
  /** One `consumeFood` over 320 families, all recently fed, which is the common case. */
  upkeepMs: number;
  /** Deriving 500 planted saplings, which the renderer does once per forester work cycle. */
  plantedMs: number;
  /** One tree-in-reach query that has a planted set to consult. */
  plantedReachMs: number;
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
      // The two fields zones added. Counted because they are RETAINED for the life of the match, and
      // leaving them out of this number is how a per-match budget quietly stops being true — they are
      // ~2 MB of the large map's total on their own.
      ctx.biome.byteLength +
      ctx.treeDensity.byteLength +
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

  // Zones and trees. Measured because two claims in `zones/trees.ts` and `zones/overlap.ts` are about
  // exactly these numbers — that bucketing trees by cell turns a ~15 ms stroke into a cheap one, and
  // that a 4 MB owner-map rebuild is affordable once per stroke. An unmeasured claim in a comment is
  // a guess with better handwriting.
  const trees = createTreeIndex(ctx);
  const centreCell = Math.floor(ctx.size / 2);
  const chunkX = Math.floor((centreCell * CELL_SIZE) / (CHUNK_CELLS * CELL_SIZE));
  const t5 = performance.now();
  deriveChunk(ctx, trees, chunkX, chunkX);
  const treeChunkMs = performance.now() - t5;

  // Warm queries inside the chunk just derived, so this is the marginal per-cell cost rather than a
  // first-touch derivation charged to one unlucky cell.
  //
  // The stride is CHUNK_CELLS and not 400, and that is the whole point. Walking 400 cells of 16 m is
  // 6 400 m: it leaves the derived chunk after thirty-two of them and pays a COLD derivation for every
  // chunk it wanders into, which is the exact opposite of what this line says it measures. The derived
  // `zoneStrokeMs` was therefore mostly chunk derivation sampled at whatever the machine was doing —
  // 5.5 ms standalone, 61 ms with a dev server running, 97 ms when the suite scheduled this map size
  // first. Three readings of one unchanged code path, which is a broken measurement rather than a
  // flaky one, and raising the bound would only have made it quieter.
  const REACH_QUERIES = 2000;
  const base = chunkX * CHUNK_CELLS * CELL_SIZE;
  // Clamped, because the chunk holding the centre of a small map can run off its edge.
  const reachSpan = Math.min(CHUNK_CELLS, ctx.size - chunkX * CHUNK_CELLS);
  const t6 = performance.now();
  for (let k = 0; k < REACH_QUERIES; k++) {
    const cx = k % reachSpan;
    const cz = ((k / reachSpan) | 0) % reachSpan;
    treeWithin(ctx, trees, base + cx * CELL_SIZE, base + cz * CELL_SIZE, 20);
  }
  const treeReachMs = (performance.now() - t6) / REACH_QUERIES;
  // A full 250 m-radius zone at 8 m cells is ~3 070 of them, and every one is asked the question. Four
  // times the old figure, because subdividing the zone grid quadrupled the cells over the same ground.
  const zoneStrokeMs = treeReachMs * 3070;

  // One owner-map rebuild, which is what a paint or an erase pays.
  const zoneState: GameState = {
    ...state,
    zones: [
      {
        id: 1,
        owner: 0,
        settlementId: 1,
        kind: ZoneKind.Deforestation,
        cells: Array.from({ length: 770 }, (_, k) => centreCell * ctx.size + k),
        ripeAt: NO_PARCELS,
      },
    ],
  };
  const MAPS = 20;
  const t7 = performance.now();
  for (let k = 0; k < MAPS; k++) buildZoneMap(ctx, zoneState.zones);
  const zoneMapMs = (performance.now() - t7) / MAPS;

  // The economy's per-tick passes, at the scale the rules themselves permit: eight players × two
  // settlements × twenty families is 320 records, and twelve zones per settlement is 192 fields.
  //
  // Measured on the passes directly rather than inferred from a `step` average, for the reason the fog
  // measurement gives: both skip early when nothing changed, so a tick average would report almost
  // nothing and hide what a busy settlement actually costs.
  const CROWD = 320;
  const FIELDS = 192;
  const crowded: GameState = {
    ...state,
    families: Array.from({ length: CROWD }, (_, k) => ({
      id: k + 1,
      owner: k % 8,
      settlementId: (k % 16) + 1,
      homeId: 1,
      siteId: 0,
      phase: 0 as const,
      phaseTicks: 0,
      job: JobKind.Shepherd,
      zoneId: (k % FIELDS) + 1,
      targetId: 1,
      sourceId: 0,
      carrying: CARRYING_NONE,
      workCell: 0,
      travelTicks: 400,
      workPhase: WorkPhase.ToWork,
      workTicks: 200,
      stall: 0 as const,
      // Everyone fed recently, which is the COMMON case: at one meal per ten minutes, 319 of 320
      // families are a comparison and nothing else on any given tick.
      fedTick: state.tick,
    })),
    zones: Array.from({ length: FIELDS }, (_, k) => ({
      id: k + 1,
      owner: k % 8,
      settlementId: (k % 16) + 1,
      kind: ZoneKind.Agriculture,
      cells: [centreCell * ctx.size + k],
      ripeAt: [RIPEN_TICKS],
    })),
  };
  const PASSES = 500;
  // There is no ripening pass to measure any more — a parcel stores the tick it comes ripe on, so nothing
  // advances it. What replaced it is a DERIVATION, asked once per farmer cycle and once per crop push: the
  // stage of every parcel of the largest field the rules allow.
  const bigField: Zone = {
    id: 1,
    owner: 0,
    settlementId: 1,
    kind: ZoneKind.Agriculture,
    cells: Array.from({ length: MAX_ZONE_CELLS }, (_, k) => k),
    ripeAt: Array.from({ length: parcelCount(MAX_ZONE_CELLS) }, (_, k) => k * 100),
  };
  const t8 = performance.now();
  for (let k = 0; k < PASSES; k++) {
    for (let p = 0; p < parcelCount(bigField.cells.length); p++) {
      stageOf(bigField, p, 400_000);
      parcelCells(bigField.cells, p);
    }
  }
  const parcelsMs = (performance.now() - t8) / PASSES;

  // Choosing where a load goes, on a full board. `storeForJob` scans EVERY building in the match —
  // 40 per settlement × 128 settlements is 5 120 — because a settlement's buildings are not indexed by
  // settlement, and the preference the player may set is one more comparison inside that same scan.
  // Asked once per work cycle, so roughly once a minute per family; measured anyway, because a
  // whole-match scan on a per-family path is exactly the shape that stops being free when the board
  // fills up.
  const FULL_BOARD = MAX_BUILDINGS_PER_SETTLEMENT * MAX_SETTLEMENTS_PER_MATCH;
  const boardState: GameState = {
    ...state,
    buildings: Array.from({ length: FULL_BOARD }, (_, k) => ({
      id: k + 1,
      owner: k % 8,
      settlementId: (k % MAX_SETTLEMENTS_PER_MATCH) + 1,
      kind: BuildingKind.LogStorage,
      x: (k % 64) * 16,
      z: ((k / 64) | 0) * 16,
      rot: 0,
      built: 1 as const,
      owed: 0,
      sourceId: 0,
      progress: 0,
      stock: Array.from({ length: GOOD_COUNT }, () => 0),
    })),
  };
  const SCANS = 200;
  const t12 = performance.now();
  for (let k = 0; k < SCANS; k++) {
    // The preferred store LAST in the array, so the preference costs its worst case rather than
    // returning on the first comparison.
    storeForJob(boardState, 1, JobKind.Lumberjack, 500, 500, FULL_BOARD);
  }
  const storeScanMs = (performance.now() - t12) / SCANS;

  const t9 = performance.now();
  for (let k = 0; k < PASSES; k++) consumeFood({ ...crowded });
  const upkeepMs = (performance.now() - t9) / PASSES;

  // A nursery's saplings, which the renderer re-derives whenever the count moves — once per work cycle
  // per forester, so roughly once a minute rather than per frame.
  const nurseryCells = Array.from({ length: 500 }, (_, k) => centreCell * zoneSizeOf(ctx.size) + k);
  const PLANTS = 20;
  const t10 = performance.now();
  const nurseryTicks = nurseryCells.map((_, k) => k * 600);
  for (let k = 0; k < PLANTS; k++) {
    plantedByChunk({ planted: nurseryCells, plantedTick: nurseryTicks, grownTicks: 400_000 }, ctx);
  }
  const plantedMs = (performance.now() - t10) / PLANTS;

  // And the question a brush stroke asks of the planted set: is there a tree in reach. Measured because
  // it is now on the paint path for two of the six zone rules, and because a linear scan of the planted
  // list per cell is exactly the shape that would make a stroke unaffordable.
  const plantedSet = new Set(nurseryCells);
  const REACH = 2000;
  const t11 = performance.now();
  for (let k = 0; k < REACH; k++) {
    treeWithin(ctx, trees, base + (k % 400) * CELL_SIZE, base, 20, plantedSet);
  }
  const plantedReachMs = (performance.now() - t11) / REACH;

  return {
    parcelsMs,
    storeScanMs,
    upkeepMs,
    plantedMs,
    plantedReachMs,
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
    treeChunkMs,
    treeReachMs,
    zoneStrokeMs,
    zoneMapMs,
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
          `\n         trees ${m.treeChunkMs.toFixed(1)} ms/chunk, ${m.treeReachMs.toFixed(4)} ms/reach`,
          `zone stroke ${m.zoneStrokeMs.toFixed(1)} ms`,
          `zone map ${m.zoneMapMs.toFixed(2)} ms`,
          `\n         parcels ${m.parcelsMs.toFixed(3)} ms/field`,
          `store scan ${m.storeScanMs.toFixed(3)} ms/board`,
          `upkeep ${m.upkeepMs.toFixed(3)} ms/tick`,
          `saplings ${m.plantedMs.toFixed(2)} ms/500`,
          `planted reach ${m.plantedReachMs.toFixed(4)} ms`,
        ].join(" | "),
      );

      it("runs the economy's per-tick passes in a rounding error of a tick", () => {
        // 320 families and 192 sown fields — the ceiling the rules themselves impose — against a 50 ms
        // tick. Both are integer arithmetic over flat arrays with lazy clones, so the number to watch is
        // not the absolute value but whether it ever stops being negligible: that would mean somebody has
        // put a search, an allocation or a per-cell scan inside one of them.
        // The ripening pass is gone entirely, so what is left to watch is the derivation that replaced it.
        expect(m.parcelsMs).toBeLessThan(2);
        expect(m.upkeepMs).toBeLessThan(2);
      });

      it("chooses a store on a full board without noticing", () => {
        // 5 120 buildings scanned, with the preferred one last so nothing returns early. This is asked
        // once per work cycle rather than per tick, so the bound is loose on purpose — what it guards is
        // the scan staying a scan. Anything that turned it into a per-building path query or an
        // allocation would land here first, and would land in `commands/jobs.ts` too, where the same
        // choice is made for the panel while the player is still holding the mouse.
        expect(m.storeScanMs).toBeLessThan(5);
      });

      it("derives a nursery's saplings cheaply enough for the renderer to ask on change", () => {
        // 500 saplings is a forester's output over about eight hours. Asked once per work cycle rather
        // than per frame, so this has a whole second of headroom — the guard is against somebody making
        // it per-frame, which the number would then make obvious.
        expect(m.plantedMs).toBeLessThan(20);
      });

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
        // 50 concurrent large matches on one server is the shape to stay under, so 8 MiB each.
        //
        // WATCH THIS ONE. Zones added `biome` and `treeDensity` — one byte per vertex each, ~2 MiB
        // together on the largest map — and that took the large figure from ~5.8 to ~7.9 MiB. There is
        // now about 240 KiB of headroom, so the next full-raster field the simulation needs will not
        // fit and the decision cannot be postponed past it.
        //
        // Two named ways out when that happens, neither requiring the budget to be raised:
        // `grid.region` is 1 MiB and is derivable from `grid.walkable` by a flood fill, and the
        // heightfield is the biggest single item at ~4 MiB.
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

      it("derives a chunk's canonical trees inside one tick", () => {
        // Paid once per chunk for the whole match, but paid INSIDE a tick — the first zone brushed
        // near a chunk derives it — so it has to fit in one. A settlement spans about four chunks.
        expect(m.treeChunkMs).toBeLessThan(50);
      });

      it("answers a tree-in-reach query cheaply enough to ask it per cell", () => {
        // The number the cell buckets exist for. A stroke asks this once per cell it covers, and a full
        // zone is ~3 070 cells at 8 m, so anything above a few microseconds per query puts a brush
        // stroke into tick-blowing territory. Scanning a chunk's ~1 500 trees per query — the obvious
        // implementation — would be about a hundred times this.
        expect(m.treeReachMs).toBeLessThan(0.05);
      });

      it("validates a whole brush stroke inside one tick", () => {
        // A tick is 50 ms and a stroke arrives with up to fifteen other commands, so this is the
        // figure that actually has to fit. Measured at 3.9–6.5 ms idle across the three map sizes —
        // about an eighth of a tick, and 4× what it was before zone cells were subdivided to 8 m,
        // which makes a brush stroke the most expensive single command in the game.
        //
        // The bound is generous on purpose, in the same spirit as the pathological-path one above: it
        // is a guard against a TENFOLD regression, not a latency budget.
        //
        // It also used to fail intermittently, and the cause was NOT the runner: `treeReachMs` was
        // walking out of the chunk it had just derived, so this number was part chunk derivation and
        // read 97 ms at one size and 9 at the next in the same run. With that fixed the three sizes
        // agree to a couple of milliseconds and the worst seen under full-suite load is 15.4 — so 60
        // is four times the noise and still catches the regression it is here for.
        expect(m.zoneStrokeMs).toBeLessThan(60);
      });

      it("rebuilds the zone-owner map cheaply enough to do it per stroke", () => {
        // A `size²` Int32Array clear — 4 MB on the largest map. Once per paint or erase, so roughly
        // once a second while a player is actively brushing and never otherwise. If this ever grows,
        // the fix named in `zones/overlap.ts` is an incremental write plus a revision counter.
        expect(m.zoneMapMs).toBeLessThan(20);
      });

      it("keeps the explored set cheap to persist", () => {
        // RLE over set-bit runs. Early in a match the explored region is a couple of discs, so this
        // is hundreds of bytes against 131 KB for the raw bitset on the largest map.
        expect(m.exploredRleBytes).toBeLessThan(8 * 1024);
      });
    });
  }
});
