/**
 * Simulation core: the coarse graph, the pathfinder, and one tick.
 *
 * Built on hand-made walkability masks rather than generator output, on purpose. A
 * fixture whose every cell is chosen makes it possible to assert the things that actually
 * matter — a one-cell isthmus is refused, a diagonal cannot slip through a corner, a
 * partial path stops at the shore — and none of that depends on the generator producing
 * the same map twice.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { createHeightfield, CELL_SIZE } from "../terrain/field";
import { buildSimContext, contextFingerprint, type SimTerrain } from "./context";
import { runtimeFor } from "./runtime";
import { DEFAULT_GAME_CONFIG, PATH_EXPANSIONS_PER_TICK, PATH_MIN_QUERY_CHARGE } from "./config";
import {
  buildPathGrid,
  nodeAt,
  nodeCenterX,
  nodeCenterZ,
  NO_REGION,
  snapToWalkable,
} from "./path/grid";
import { createPathScratchFor, findPath, pathBudgetFor } from "./path/astar";
import { lineClear, stringPull, walkableAt } from "./path/los";
import { validateCommand, type TickBudget } from "./commands/validate";
import { applyCommand } from "./commands/apply";
import { createInitialState } from "./step/init";
import { step, type SimEvent } from "./step/step";
import { Control, EMPTY_PATH, UnitKind, type GameState } from "./types";

/** Fine raster size: 2ⁿ+1, so the coarse grid is 16×16 nodes. */
const SIZE = 33;

/**
 * Build a fine walkability mask from an ASCII picture, one character per fine cell.
 *
 * `#` blocked, `.` walkable. Row 0 is the top of the picture and j = 0, so a test reads
 * the same way the array is indexed.
 */
function maskFrom(rows: readonly string[]): Uint8Array {
  expect(rows.length).toBe(SIZE);
  const mask = new Uint8Array(SIZE * SIZE);
  for (let j = 0; j < SIZE; j++) {
    const row = rows[j]!;
    expect(row.length).toBe(SIZE);
    for (let i = 0; i < SIZE; i++) mask[j * SIZE + i] = row[i] === "." ? 1 : 0;
  }
  return mask;
}

const OPEN = Array.from({ length: SIZE }, () => ".".repeat(SIZE));

/** Everything walkable except a full-height wall with a gap of `gapCells` at the middle. */
function wallWithGap(gapCells: number): string[] {
  const wallI = 16;
  const centre = 16;
  const from = centre - Math.floor(gapCells / 2);
  const to = from + gapCells - 1;
  return Array.from({ length: SIZE }, (_, j) => {
    const row = ".".repeat(SIZE).split("");
    if (j < from || j > to) row[wallI] = "#";
    return row.join("");
  });
}

function contextFor(mask: Uint8Array, spawns: { x: number; z: number }[] = []) {
  const field = createHeightfield(SIZE, CELL_SIZE);
  // A flat 100 m plateau: this suite tests movement, not elevation.
  field.data.fill(100);
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 1234,
    field,
    walkable: mask,
    // No water anywhere: the blocked cells in these fixtures stand for terrain too steep to
    // walk, not for sea. That distinction only matters for build pads, which may level steep
    // ground but must never level water.
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns,
  };
  return buildSimContext(terrain, "a".repeat(64));
}

describe("the coarse search graph", () => {
  it("aggregates 2x2 and drops the final vertex row", () => {
    const grid = buildPathGrid(maskFrom(OPEN), SIZE);
    expect(grid.size).toBe(16);
    expect(grid.cell).toBe(32);
    expect(grid.walkable.every((v) => v === 1)).toBe(true);
    expect(grid.regionSizes).toEqual([256]);
  });

  it("blocks a node when ANY of its four fine cells is blocked", () => {
    // The whole point of AND. One blocked fine cell must take the node with it.
    const rows = OPEN.slice();
    rows[3] = "." + "#" + ".".repeat(SIZE - 2); // fine (1,3)
    const grid = buildPathGrid(maskFrom(rows), SIZE);
    // Fine (1,3) lives in coarse (0,1).
    expect(grid.walkable[1 * 16 + 0]).toBe(0);
    // Its neighbours are untouched.
    expect(grid.walkable[1 * 16 + 1]).toBe(1);
    expect(grid.walkable[0 * 16 + 0]).toBe(1);
  });

  it("labels two areas separated by a full wall as different regions", () => {
    const grid = buildPathGrid(maskFrom(wallWithGap(0)), SIZE);
    expect(grid.regionSizes.length).toBe(2);
    const left = grid.region[8 * 16 + 2]!;
    const right = grid.region[8 * 16 + 13]!;
    expect(left).not.toBe(NO_REGION);
    expect(right).not.toBe(NO_REGION);
    expect(left).not.toBe(right);
  });

  it("computes node centres without storing them", () => {
    // 4 MB of anchor tables per match in the predecessor, for two multiplications.
    expect(nodeCenterX(0)).toBe(8);
    expect(nodeCenterZ(0)).toBe(8);
    expect(nodeCenterX(1)).toBe(40);
    expect(nodeAt(buildPathGrid(maskFrom(OPEN), SIZE), 40, 8)).toBe(1);
  });

  it("snaps to the NEAREST node in a ring, not the lowest-indexed one", () => {
    // A ring corner is farther than its edge midpoint; taking the lowest index would
    // snap a unit diagonally past a perfectly good neighbour.
    const rows = OPEN.map((row, j) => (j >= 4 && j <= 7 ? "#".repeat(SIZE) : row));
    const grid = buildPathGrid(maskFrom(rows), SIZE);
    // Coarse rows 2 and 3 are blocked. Ask from the middle of row 3.
    const from = 3 * 16 + 8;
    expect(grid.walkable[from]).toBe(0);
    const snapped = snapToWalkable(grid, nodeCenterX(8), nodeCenterZ(3), 3);
    // Directly above (row 2 is also blocked) → row 1 or row 4, same column.
    const si = snapped % 16;
    expect(si).toBe(8);
  });

  it("returns -1 when nothing walkable is within reach", () => {
    const grid = buildPathGrid(maskFrom(OPEN.map(() => "#".repeat(SIZE))), SIZE);
    expect(snapToWalkable(grid, 100, 100, 3)).toBe(-1);
  });
});

describe("line of walk", () => {
  const nav = { size: SIZE, walkable: maskFrom(wallWithGap(0)) };

  it("requires all four vertices of the containing quad", () => {
    expect(walkableAt(nav, 8, 8)).toBe(true);
    // Straddling the wall at fine i = 16 → x = 256.
    expect(walkableAt(nav, 256, 100)).toBe(false);
  });

  it("rejects a line that crosses a wall", () => {
    expect(lineClear(nav, 40, 200, 400, 200)).toBe(false);
  });

  it("accepts a line that stays on one side", () => {
    expect(lineClear(nav, 40, 200, 200, 300)).toBe(true);
  });

  it("keeps the first and last point when smoothing", () => {
    const open = { size: SIZE, walkable: maskFrom(OPEN) };
    const zigzag = [
      { x: 40, z: 40 },
      { x: 72, z: 40 },
      { x: 72, z: 72 },
      { x: 104, z: 72 },
      { x: 104, z: 104 },
    ];
    const pulled = stringPull(open, zigzag);
    expect(pulled[0]).toEqual({ x: 40, z: 40 });
    expect(pulled.at(-1)).toEqual({ x: 104, z: 104 });
    // On open ground the whole staircase collapses to one straight run.
    expect(pulled.length).toBe(2);
  });
});

describe("findPath", () => {
  const scratch = createPathScratchFor(SIZE);

  it("returns the same polyline twice, byte for byte", () => {
    // The lockstep property. Two peers each call this once.
    const ctx = contextFor(maskFrom(wallWithGap(4)));
    const nav = { size: SIZE, walkable: ctx.walkable };
    const from = nodeAt(ctx.pathGrid, 40, 40);
    const to = nodeAt(ctx.pathGrid, 460, 460);
    const opts = { budget: pathBudgetFor(ctx.pathGrid) };
    const a = findPath(ctx.pathGrid, nav, scratch, from, to, 40, 40, opts);
    const b = findPath(ctx.pathGrid, nav, scratch, from, to, 40, 40, opts);
    expect(a).not.toBeNull();
    expect(a!.points).toEqual(b!.points);
    expect(a!.length).toBe(b!.length);
  });

  it("gives the same answer from a grid built twice", () => {
    const mask = maskFrom(wallWithGap(4));
    const a = contextFor(mask);
    const b = contextFor(mask);
    expect(a.pathGrid.walkable).toEqual(b.pathGrid.walkable);
    expect(a.pathGrid.region).toEqual(b.pathGrid.region);
    expect(contextFingerprint(a)).toBe(contextFingerprint(b));
  });

  it("every sample along the returned route is walkable", () => {
    // THE property the predecessor lacked. Its five-probe OR test let ships path through
    // gaps that did not exist, and no test would have caught it — this one does.
    const ctx = contextFor(maskFrom(wallWithGap(4)));
    const nav = { size: SIZE, walkable: ctx.walkable };
    const from = nodeAt(ctx.pathGrid, 40, 40);
    const to = nodeAt(ctx.pathGrid, 460, 460);
    const result = findPath(ctx.pathGrid, nav, scratch, from, to, 40, 40, {
      budget: pathBudgetFor(ctx.pathGrid),
    });
    expect(result).not.toBeNull();
    let px = 40;
    let pz = 40;
    for (const point of result!.points) {
      expect(lineClear(nav, px, pz, point.x, point.z)).toBe(true);
      px = point.x;
      pz = point.z;
    }
  });

  it("takes the straight line when there is nothing in the way", () => {
    const ctx = contextFor(maskFrom(OPEN));
    const nav = { size: SIZE, walkable: ctx.walkable };
    const result = findPath(
      ctx.pathGrid,
      nav,
      scratch,
      nodeAt(ctx.pathGrid, 40, 40),
      nodeAt(ctx.pathGrid, 400, 400),
      40,
      40,
      { budget: pathBudgetFor(ctx.pathGrid) },
    );
    // One waypoint: the early-out fired and no search ran at all.
    expect(result!.points.length).toBe(1);
    expect(result!.complete).toBe(true);
  });

  it("refuses a corridor one fine cell wide, rather than sending a unit through it", () => {
    // Pins the conservative AND choice as an ASSERTION. A future switch to OR semantics —
    // the predecessor's mistake — fails here instead of shipping units that swim.
    const ctx = contextFor(maskFrom(wallWithGap(1)));
    // The gap is one fine cell, so no 2x2 block spanning the wall is fully walkable.
    for (let cj = 0; cj < ctx.pathGrid.size; cj++) {
      expect(ctx.pathGrid.walkable[cj * ctx.pathGrid.size + 8]).toBe(0);
    }
    expect(ctx.pathGrid.regionSizes.length).toBe(2);
  });

  it("returns a partial route toward an unreachable goal instead of nothing", () => {
    // Ordering into unexplored terrain must not be refused: refusing leaks knowledge the
    // player does not have. The unit walks as far as it can and stops.
    const ctx = contextFor(maskFrom(wallWithGap(0)));
    const nav = { size: SIZE, walkable: ctx.walkable };
    const from = nodeAt(ctx.pathGrid, 40, 240);
    const to = nodeAt(ctx.pathGrid, 460, 240);
    const result = findPath(ctx.pathGrid, nav, scratch, from, to, 40, 240, {
      budget: pathBudgetFor(ctx.pathGrid),
    });
    expect(result).not.toBeNull();
    expect(result!.complete).toBe(false);
    // It moved toward the wall rather than away from it.
    expect(result!.points.at(-1)!.x).toBeGreaterThan(40);
    expect(result!.points.at(-1)!.x).toBeLessThan(256);
  });

  it("never cuts a diagonal between two blocked cells touching at a corner", () => {
    // Fine cells arranged so coarse (5,5) and (6,6) are open while (6,5) and (5,6) are
    // blocked: a naive diagonal would slip through the corner.
    const rows = OPEN.map((row) => row.split(""));
    for (const [ci, cj] of [
      [6, 5],
      [5, 6],
    ] as const) {
      for (let dj = 0; dj < 2; dj++) {
        for (let di = 0; di < 2; di++) rows[cj * 2 + dj]![ci * 2 + di] = "#";
      }
    }
    const ctx = contextFor(maskFrom(rows.map((r) => r.join(""))));
    const nav = { size: SIZE, walkable: ctx.walkable };
    const result = findPath(
      ctx.pathGrid,
      nav,
      scratch,
      5 * 16 + 5,
      6 * 16 + 6,
      nodeCenterX(5),
      nodeCenterZ(5),
      { budget: pathBudgetFor(ctx.pathGrid) },
    );
    expect(result).not.toBeNull();
    // Whatever route it took, every step of it must be walkable.
    let px = nodeCenterX(5);
    let pz = nodeCenterZ(5);
    for (const point of result!.points) {
      expect(lineClear(nav, px, pz, point.x, point.z)).toBe(true);
      px = point.x;
      pz = point.z;
    }
  });
});

describe("commands and one tick", () => {
  const config = DEFAULT_GAME_CONFIG;

  function fresh(mask = maskFrom(OPEN)) {
    const ctx = contextFor(mask, [
      { x: 40, z: 40 },
      { x: 460, z: 460 },
    ]);
    const runtime = runtimeFor(ctx);
    const state = createInitialState(ctx, [
      { slot: 0, spawnIndex: 0 },
      { slot: 1, spawnIndex: 1 },
    ]);
    return { ctx, runtime, state };
  }

  it("places one settler group per player, on the search graph", () => {
    const { runtime, state } = fresh();
    expect(state.units.length).toBe(2);
    expect(state.units.map((u) => u.owner)).toEqual([0, 1]);
    expect(state.units.map((u) => u.id)).toEqual([1, 2]);
    for (const unit of state.units) {
      expect(unit.kind).toBe(UnitKind.Settlers);
      // A unit the pathfinder considers blocked could never be given an order.
      expect(snapToWalkable(runtime.terrain.pathGrid, unit.x, unit.z, 0)).toBeGreaterThanOrEqual(0);
    }
  });

  it("moves a unit toward its order and stops on arrival", () => {
    const { runtime, state } = fresh();
    let current: GameState = state;
    const command = {
      type: "moveUnits" as const,
      owner: 0,
      unitIds: [1],
      x: 200,
      z: 40,
      queue: false,
    };
    current = step(current, [command], config, runtime);
    expect(current.units[0]!.path.length).toBeGreaterThan(0);

    // 4 m/s at 20 Hz is 0.2 m per tick; 160 m therefore needs ~800 ticks.
    for (let k = 0; k < 1200; k++) current = step(current, [], config, runtime);
    expect(current.units[0]!.path).toBe(EMPTY_PATH);
    expect(current.units[0]!.x).toBeCloseTo(200, 0);
    expect(current.units[0]!.z).toBeCloseTo(40, 0);
  });

  it("ends the route where the order was aimed, not at a node centre", () => {
    // The coarse search graph is 32 m, and every waypoint used to be a NODE CENTRE — including the
    // last. So a unit ordered to a spot stopped at the middle of the node containing it, up to ~23 m
    // away in an arbitrary direction, which reads as the click having been ignored.
    //
    // Asserted on a point deliberately OFF both grids: 137 and 91 are neither multiples of 32 nor of
    // 16, so a route that still ended on a node centre could not pass by coincidence.
    const { runtime, state } = fresh();
    const targetX = 137;
    const targetZ = 91;
    const ordered = step(
      state,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: targetX, z: targetZ, queue: false }],
      config,
      runtime,
    );
    const path = ordered.units[0]!.path;
    expect(path.length).toBeGreaterThan(0);
    const last = path[path.length - 1]!;
    expect(last.x).toBe(targetX);
    expect(last.z).toBe(targetZ);

    // And the unit actually arrives there, so the waypoint is not merely stored.
    let current: GameState = ordered;
    for (let k = 0; k < 2000 && current.units[0]!.path !== EMPTY_PATH; k++) {
      current = step(current, [], config, runtime);
    }
    expect(current.units[0]!.x).toBeCloseTo(targetX, 0);
    expect(current.units[0]!.z).toBeCloseTo(targetZ, 0);
  });

  it("starts moving in the same tick the order is applied", () => {
    // Commands run before movement inside one tick, so an order does not cost the player
    // an idle tick before anything happens. Also pins the step distance: the predecessor
    // consumed at most one waypoint per tick, which silently capped speed whenever
    // smoothing left short segments behind.
    const { runtime, state } = fresh();
    const perTick = config.stats[UnitKind.Settlers].speed / config.tickRate;

    const afterOrder = step(
      state,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: 400, z: 40, queue: false }],
      config,
      runtime,
    );
    expect(afterOrder.units[0]!.x - 40).toBeCloseTo(perTick, 6);

    const afterIdle = step(afterOrder, [], config, runtime);
    expect(afterIdle.units[0]!.x - 40).toBeCloseTo(perTick * 2, 6);
  });

  it("refuses an order for a unit the sender does not own", () => {
    const { runtime, state } = fresh();
    const events: SimEvent[] = [];
    const after = step(
      state,
      [{ type: "moveUnits", owner: 0, unitIds: [2], x: 200, z: 200, queue: false }],
      config,
      runtime,
      events,
    );
    expect(after.units[1]!.path).toBe(EMPTY_PATH);
    expect(events[0]).toMatchObject({ type: "commandRejected", reason: "not-owner" });
  });

  it("refuses an order from an away slot", () => {
    const { runtime, state } = fresh();
    const away: GameState = {
      ...state,
      players: state.players.map((p) => (p.slot === 0 ? { ...p, control: Control.Away } : p)),
    };
    const events: SimEvent[] = [];
    step(
      away,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: 200, z: 200, queue: false }],
      config,
      runtime,
      events,
    );
    expect(events[0]).toMatchObject({ reason: "not-controlled" });
  });

  it("refuses a target outside the map", () => {
    const { runtime, state } = fresh();
    const events: SimEvent[] = [];
    step(
      state,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: -50, z: 40, queue: false }],
      config,
      runtime,
      events,
    );
    expect(events[0]).toMatchObject({ reason: "out-of-bounds" });
  });

  it("stops a unit where it stands, without rewinding it", () => {
    const { runtime, state } = fresh();
    let current = step(
      state,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: 400, z: 40, queue: false }],
      config,
      runtime,
    );
    for (let k = 0; k < 50; k++) current = step(current, [], config, runtime);
    const walked = current.units[0]!.x;
    expect(walked).toBeGreaterThan(45);
    current = step(current, [{ type: "stopUnits", owner: 0, unitIds: [1] }], config, runtime);
    expect(current.units[0]!.path).toBe(EMPTY_PATH);
    expect(current.units[0]!.x).toBe(walked);
  });

  it("appends to the route when the order is queued", () => {
    const { runtime, state } = fresh();
    let current = step(
      state,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: 200, z: 40, queue: false }],
      config,
      runtime,
    );
    const first = current.units[0]!.path.length;
    current = step(
      current,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: 200, z: 300, queue: true }],
      config,
      runtime,
    );
    expect(current.units[0]!.path.length).toBeGreaterThan(first);
    expect(current.units[0]!.path.at(-1)).toMatchObject({ z: expect.any(Number) });
  });

  it("bounds pathfinding per TICK, not per query", () => {
    const { runtime, state } = fresh();
    // Far more orders than the tick can pay for. Each costs at least the minimum charge, so
    // the number that get through is bounded even when every one of them is cheap.
    const affordable = Math.floor(PATH_EXPANSIONS_PER_TICK / PATH_MIN_QUERY_CHARGE);
    const many = Array.from({ length: affordable + 12 }, () => ({
      type: "moveUnits" as const,
      owner: 0,
      unitIds: [1],
      x: 200,
      z: 300,
      queue: false,
    }));
    const events: SimEvent[] = [];
    step(state, many, config, runtime, events);
    const rejected = events.filter(
      (e) => e.type === "commandRejected" && e.reason === "path-budget",
    ).length;
    // A query answered by the straight-line early-out reports zero expansions but is not
    // free — `lineClear` samples every 8 m — so it is still charged the floor. Without that
    // charge an unbounded batch of cheap orders would be unbounded work.
    expect(rejected).toBeGreaterThanOrEqual(1);
    expect(many.length - rejected).toBeLessThanOrEqual(affordable);
  });

  it("never mutates the state it was given", () => {
    const { runtime, state } = fresh();
    const before = JSON.stringify(state);
    step(
      state,
      [{ type: "moveUnits", owner: 0, unitIds: [1], x: 300, z: 300, queue: false }],
      config,
      runtime,
    );
    expect(JSON.stringify(state)).toBe(before);
  });

  it("produces identical state with and without an event collector", () => {
    // Events must be write-only: a client gathering them for the UI and a server ignoring
    // them have to reach the same state, or the collector itself becomes a desync source.
    const a = fresh();
    const b = fresh();
    const command = {
      type: "moveUnits" as const,
      owner: 0,
      unitIds: [1],
      x: 300,
      z: 300,
      queue: false,
    };
    const withEvents = step(a.state, [command], config, a.runtime, []);
    const without = step(b.state, [command], config, b.runtime);
    expect(JSON.stringify(withEvents)).toBe(JSON.stringify(without));
  });

  it("pushes coincident units apart deterministically", () => {
    const { runtime, state } = fresh();
    const stacked: GameState = {
      ...state,
      units: state.units.map((u) => ({ ...u, x: 200, z: 200 })),
    };
    const a = step(stacked, [], config, runtime);
    const b = step(stacked, [], config, runtime);
    const dx = a.units[0]!.x - a.units[1]!.x;
    const dz = a.units[0]!.z - a.units[1]!.z;
    const gap = Math.sqrt(dx * dx + dz * dz);
    expect(gap).toBeGreaterThan(config.stats[UnitKind.Settlers].radius);
    expect(JSON.stringify(a.units)).toBe(JSON.stringify(b.units));
  });

  it("gives a group different arrival points so they do not pile up", () => {
    const { runtime, state } = fresh();
    // Give slot 0 a second unit so the formation offset has something to do.
    const twoUnits: GameState = {
      ...state,
      units: [state.units[0]!, { ...state.units[1]!, owner: 0 }],
    };
    const budget: TickBudget = { expansions: PATH_EXPANSIONS_PER_TICK, settlements: 1 };
    const plan = validateCommand(
      twoUnits,
      { type: "moveUnits", owner: 0, unitIds: [1, 2], x: 300, z: 300, queue: false },
      runtime,
      budget,
    );
    expect(plan.ok).toBe(true);
    const next = { ...twoUnits, units: twoUnits.units.slice() };
    applyCommand(next, plan as Extract<typeof plan, { ok: true }>, { radius: 6 });
    const endA = next.units[0]!.path.at(-1)!;
    const endB = next.units[1]!.path.at(-1)!;
    expect(endA.x === endB.x && endA.z === endB.z).toBe(false);
  });
});
