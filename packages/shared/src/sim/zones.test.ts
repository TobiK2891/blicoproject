/**
 * Brushed work zones: what ground each kind accepts, and how a stroke lands.
 *
 * The six ground rules are the substance here. Each is asserted in both directions — accepts its
 * documented case, refuses its documented counter-case — because a predicate that only ever says yes
 * is indistinguishable from one with the test inverted, and both would let a player brush a fishing
 * zone onto a mountain.
 */

import { describe, expect, it } from "vitest";
import { Biome } from "../terrain/biome";
import { CELL_SIZE, createHeightfield } from "../terrain/field";
import { MAX_ZONE_CELLS, MAX_ZONE_RECTS_PER_COMMAND } from "../protocol/limits";
import { buildSimContext, type SimContext, type SimTerrain } from "./context";
import { DEFAULT_GAME_CONFIG, FIELD_CLEARANCE, TREE_REACH, ZONE_RADIUS } from "./config";
import { runtimeFor } from "./runtime";
import { fromSnapshot, toSnapshot } from "./snapshot";
import { checksumState } from "./checksum";
import { SIM_VERSION } from "../version";
import { createInitialState } from "./step/init";
import { step, type SimEvent } from "./step/step";
import { NO_ZONE, zoneMapFor } from "./zones/overlap";
import { ZoneKind } from "./zones/types";
import { ZONE_SUBDIV, zoneSizeOf } from "./zones/grid";
import { createTreeIndex, treeWithin } from "./zones/trees";
import type { Command, RejectReason, ZoneRect } from "./commands/types";
import { BuildingKind } from "./econ/buildings";
import type { GameState } from "./types";

const SIZE = 129;

interface Ground {
  /** Biome per cell. Defaults to grass. */
  biomeAt?: (i: number, j: number) => number;
  /** Tree density 0..255 per cell. Defaults to none. */
  densityAt?: (i: number, j: number) => number;
  /** Marks sea, lake or river channel. Defaults to none. */
  waterAt?: (i: number, j: number) => boolean;
}

/**
 * A flat plateau whose ground can be dictated cell by cell.
 *
 * Walkability follows the water rather than the biome, because that is what `buildNavField` does —
 * rock and desert are walkable ground, they simply grow nothing.
 */
function fixture(ground: Ground = {}): SimContext {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(60);
  const biome = new Uint8Array(SIZE * SIZE);
  const treeDensity = new Uint8Array(SIZE * SIZE);
  const isWater = new Uint8Array(SIZE * SIZE);
  const walkable = new Uint8Array(SIZE * SIZE);
  for (let j = 0; j < SIZE; j++) {
    for (let i = 0; i < SIZE; i++) {
      const k = j * SIZE + i;
      const wet = ground.waterAt?.(i, j) ?? false;
      isWater[k] = wet ? 1 : 0;
      walkable[k] = wet ? 0 : 1;
      biome[k] = wet ? Biome.Water : (ground.biomeAt?.(i, j) ?? Biome.Grass);
      treeDensity[k] = ground.densityAt?.(i, j) ?? 0;
    }
  }
  const terrain: SimTerrain = {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 31,
    field,
    walkable,
    isWater,
    biome,
    treeDensity,
    spawns: [{ x: 64 * CELL_SIZE, z: 64 * CELL_SIZE }],
  };
  return buildSimContext(terrain, "z".repeat(64));
}

/** A founded settlement, so zones have a core to be in range of. */
function settled(ctx: SimContext) {
  const runtime = runtimeFor(ctx);
  let state = createInitialState(ctx, [{ slot: 0, spawnIndex: 0 }]);
  state = step(
    state,
    [{ type: "foundSettlement", owner: 0, unitId: 1 }],
    DEFAULT_GAME_CONFIG,
    runtime,
  );
  return { runtime, state };
}

/**
 * The Camp's ZONE cell, which every rect below is positioned relative to.
 *
 * Zone cells are 8 m — half a nav cell — so every offset and extent in this file is in those units.
 * Reading nav cells here would place each rect at half its intended distance from the core.
 */
function coreCell(state: GameState): { i: number; j: number } {
  const core = state.buildings.find((b) => b.kind === BuildingKind.Camp)!;
  const step = CELL_SIZE / ZONE_SUBDIV;
  return { i: Math.round(core.x / step), j: Math.round(core.z / step) };
}

const paint = (kind: number, rects: ZoneRect[]): Command => ({
  type: "paintZone",
  owner: 0,
  settlementId: 1,
  kind,
  rects,
});

const erase = (rects: ZoneRect[]): Command => ({
  type: "eraseZone",
  owner: 0,
  settlementId: 1,
  rects,
});

/** Step one tick with `commands` and report the first rejection, if any. */
function attempt(
  state: GameState,
  runtime: ReturnType<typeof runtimeFor>,
  commands: Command[],
): { state: GameState; reason: RejectReason | null } {
  const events: SimEvent[] = [];
  const next = step(state, commands, DEFAULT_GAME_CONFIG, runtime, events);
  const rejected = events.find((e) => e.type === "commandRejected");
  return {
    state: next,
    reason:
      rejected && rejected.type === "commandRejected" ? (rejected.reason as RejectReason) : null,
  };
}

/** Brush one kind onto a 4×4 zone-cell patch (32 m) just east of the core, and say what happened. */
function tryKind(ctx: SimContext, kind: number): RejectReason | null {
  const { runtime, state } = settled(ctx);
  const core = coreCell(state);
  return attempt(state, runtime, [paint(kind, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }])]).reason;
}

describe("what ground each zone kind accepts", () => {
  it("takes a deforestation zone on fertile ground and refuses it on rock", () => {
    expect(tryKind(fixture({ biomeAt: () => Biome.Forest }), ZoneKind.Deforestation)).toBeNull();
    expect(tryKind(fixture({ biomeAt: () => Biome.Rock }), ZoneKind.Deforestation)).toBe(
      "no-zonable-cells",
    );
  });

  it("counts grass, forest and marsh as fertile, and nothing else", () => {
    const fertile = [Biome.Grass, Biome.Forest, Biome.Marsh];
    const barren = [Biome.Beach, Biome.Rock, Biome.Snow, Biome.Desert];
    for (const biome of fertile) {
      expect(
        tryKind(fixture({ biomeAt: () => biome }), ZoneKind.Reforestation),
        `biome ${biome}`,
      ).toBeNull();
    }
    for (const biome of barren) {
      expect(
        tryKind(fixture({ biomeAt: () => biome }), ZoneKind.Reforestation),
        `biome ${biome}`,
      ).toBe("no-zonable-cells");
    }
  });

  it("needs a tree in reach for foraging, and refuses a clearing", () => {
    const wooded = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    expect(tryKind(wooded, ZoneKind.Foraging)).toBeNull();
    // Same fertile ground, no trees on it. The rule is about the trees, not the biome.
    const bald = fixture({ biomeAt: () => Biome.Forest });
    expect(tryKind(bald, ZoneKind.Foraging)).toBe("no-zonable-cells");
  });

  it("needs NO tree in reach for a field — the opposite sign of foraging", () => {
    // On identical ground, one kind takes it and the other must not.
    const wooded = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    expect(tryKind(wooded, ZoneKind.Foraging)).toBeNull();
    expect(tryKind(wooded, ZoneKind.Agriculture)).toBe("no-zonable-cells");

    const cleared = fixture({ biomeAt: () => Biome.Grass });
    expect(tryKind(cleared, ZoneKind.Agriculture)).toBeNull();
    expect(tryKind(cleared, ZoneKind.Foraging)).toBe("no-zonable-cells");
  });

  it("gives a field ground that foraging's reach would still have refused", () => {
    // The content of the change, asserted as a difference rather than as a number. Somewhere along a
    // treeline there is a band of cells with the nearest trunk between 16 m and 20 m away: under one
    // constant that ground is ploughable and under the other it is not, and 20 m was too strict to build a
    // farm with — a player who had felled everything in sight still could not sow, because a trunk two
    // cells beyond the clearing refused the whole strip.
    const ctx = fixture({ densityAt: (i) => (i >= 70 ? 255 : 0) });
    const trees = createTreeIndex(ctx);
    const step = CELL_SIZE / ZONE_SUBDIV;
    const nothingPlanted = new Set<number>();
    let band = 0;
    for (let zi = 128; zi < 144; zi++) {
      const x = zi * step;
      const z = 100 * step;
      const ploughable = !treeWithin(ctx, trees, x, z, FIELD_CLEARANCE, nothingPlanted);
      const wooded = treeWithin(ctx, trees, x, z, TREE_REACH, nothingPlanted);
      if (ploughable && wooded) band++;
    }
    expect(
      band,
      "some ground is ploughable at 16 m that foraging still counts as wooded",
    ).toBeGreaterThan(0);
  });

  it("keeps a field's clearance no larger than foraging's reach", () => {
    // The two reaches are allowed to differ, and only in this direction. Ground with a trunk BETWEEN them
    // counts as wooded and as ploughable, which is a choice offered to the player; the other way round
    // would leave a band of ground that is neither, refusing everything for a reason nothing states. The
    // comment in `config.ts` promises a test asserts it, so here it is.
    expect(FIELD_CLEARANCE).toBeLessThanOrEqual(TREE_REACH);
  });

  it("puts a fishing zone on water with a bank, and refuses dry ground", () => {
    // A channel two cells wide, six cells east of the spawn. Not closer: a settlement's pad is 32 m
    // half-extent plus a 16 m blend, and a blend skirt reaching over water would raise it above sea
    // level — so `foundSettlement` refuses a pad near water, and a river at two cells would make this
    // fixture fail to found rather than fail to fish.
    const river = fixture({ waterAt: (i) => i >= 70 && i <= 71 });
    const { runtime, state } = settled(river);
    const core = coreCell(state);
    expect(core.i).toBeLessThan(140);
    const onWater = attempt(state, runtime, [
      paint(ZoneKind.Fishing, [{ i: 140, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(onWater.reason).toBeNull();
    expect(onWater.state.zones[0]!.kind).toBe(ZoneKind.Fishing);

    // Dry ground is not fishable, however fertile.
    expect(tryKind(fixture(), ZoneKind.Fishing)).toBe("no-zonable-cells");
  });

  it("refuses fishing water with no land within reach", () => {
    // Everything except a small island under the settlement is ocean, so a patch far out has no
    // bank inside 50 m. Painting it must fail even though it is water.
    const island = (i: number, j: number) => !(i >= 60 && i <= 68 && j >= 60 && j <= 68);
    const ctx = fixture({ waterAt: island });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    // Six cells out is 96 m from the island edge — well past the 50 m reach, still inside the
    // 250 m working radius, so the refusal can only be the land rule.
    const far = { i: core.i + 16, j: core.j, w: 4, h: 4 };
    expect(attempt(state, runtime, [paint(ZoneKind.Fishing, [far])]).reason).toBe(
      "no-zonable-cells",
    );
  });

  it("puts a meadow on steppe only", () => {
    expect(tryKind(fixture({ biomeAt: () => Biome.Grass }), ZoneKind.Meadow)).toBeNull();
    // Forest is fertile but is not pasture — the one place the two predicates differ.
    expect(tryKind(fixture({ biomeAt: () => Biome.Forest }), ZoneKind.Meadow)).toBe(
      "no-zonable-cells",
    );
  });

  it("refuses a kind that does not exist", () => {
    expect(tryKind(fixture(), 99)).toBe("unknown-zone-kind");
  });
});

describe("where a zone may reach", () => {
  it("refuses cells beyond the settlement's working radius", () => {
    const ctx = fixture();
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    // One cell past the radius, measured in cells so the arithmetic matches the rule's.
    const beyond = Math.ceil(ZONE_RADIUS / (CELL_SIZE / ZONE_SUBDIV)) + 1;
    const out = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + beyond, j: core.j, w: 1, h: 1 }]),
    ]);
    expect(out.reason).toBe("no-zonable-cells");
  });

  it("paints the part of a stroke that is in range and skips the rest", () => {
    // A stroke straddling the boundary must not be refused wholesale — a paint tool paints what it
    // can. This is the behaviour that makes the radius a soft edge rather than a trap.
    const ctx = fixture();
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const edge = Math.floor(ZONE_RADIUS / (CELL_SIZE / ZONE_SUBDIV));
    const after = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + edge - 4, j: core.j, w: 12, h: 1 }]),
    ]);
    expect(after.reason).toBeNull();
    const zone = after.state.zones[0]!;
    expect(zone.cells.length).toBeGreaterThan(0);
    expect(zone.cells.length).toBeLessThan(6);
  });
});

describe("how a stroke lands", () => {
  const wooded = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });

  it("extends a touching zone of the same kind instead of starting a second", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const first = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(first.state.zones).toHaveLength(1);
    const id = first.state.zones[0]!.id;

    // Immediately east, sharing an edge.
    const second = attempt(first.state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 8, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(second.state.zones).toHaveLength(1);
    expect(second.state.zones[0]!.id).toBe(id);
    expect(second.state.zones[0]!.cells).toHaveLength(32);
  });

  it("starts a new zone for a stroke that touches nothing", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const first = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    // A clear cell's gap between them, so they do not share an edge.
    const second = attempt(first.state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 12, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(second.state.zones).toHaveLength(2);
    expect(second.state.zones[1]!.id).not.toBe(second.state.zones[0]!.id);
  });

  it("does not merge zones of different kinds that touch", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const first = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    const second = attempt(first.state, runtime, [
      paint(ZoneKind.Foraging, [{ i: core.i + 8, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(second.state.zones).toHaveLength(2);
    expect(second.state.zones[0]!.kind).toBe(ZoneKind.Deforestation);
    expect(second.state.zones[1]!.kind).toBe(ZoneKind.Foraging);
  });

  it("skips cells another zone already owns rather than refusing the stroke", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const first = attempt(state, runtime, [
      paint(ZoneKind.Foraging, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    // A deforestation stroke overlapping half of it. The overlapping cells stay with the forager.
    const second = attempt(first.state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 6, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(second.reason).toBeNull();
    const forage = second.state.zones.find((z) => z.kind === ZoneKind.Foraging)!;
    const fell = second.state.zones.find((z) => z.kind === ZoneKind.Deforestation)!;
    expect(forage.cells).toHaveLength(16);
    expect(fell.cells).toHaveLength(8);
    // No cell is in both — the property the owner map exists to guarantee.
    for (const cell of fell.cells) expect(forage.cells).not.toContain(cell);
  });

  it("refuses a stroke where every cell is already zoned", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const rect = { i: core.i + 4, j: core.j, w: 4, h: 4 };
    const first = attempt(state, runtime, [paint(ZoneKind.Foraging, [rect])]);
    const again = attempt(first.state, runtime, [paint(ZoneKind.Deforestation, [rect])]);
    expect(again.reason).toBe("no-zonable-cells");
    expect(again.state.zones).toHaveLength(1);
  });

  it("erases cells and deletes a zone that runs out of them", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const rect = { i: core.i + 4, j: core.j, w: 4, h: 4 };
    const painted = attempt(state, runtime, [paint(ZoneKind.Deforestation, [rect])]);
    expect(painted.state.zones).toHaveLength(1);

    const trimmed = attempt(painted.state, runtime, [
      erase([{ i: core.i + 4, j: core.j, w: 2, h: 4 }]),
    ]);
    expect(trimmed.state.zones[0]!.cells).toHaveLength(8);

    // Erasing the remainder removes the zone rather than leaving an empty one, so a family assigned
    // to it stalls with "no zone" instead of finding a zone with nowhere to work.
    const gone = attempt(trimmed.state, runtime, [erase([rect])]);
    expect(gone.state.zones).toHaveLength(0);
  });

  it("refuses an erase that touches no zone of this settlement", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    expect(
      attempt(state, runtime, [erase([{ i: core.i + 4, j: core.j, w: 4, h: 4 }])]).reason,
    ).toBe("no-zonable-cells");
  });

  it("refuses a rect bigger than the protocol allows", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    expect(
      attempt(state, runtime, [
        paint(ZoneKind.Deforestation, [{ i: core.i, j: core.j, w: 999, h: 1 }]),
      ]).reason,
    ).toBe("rect-too-large");
  });

  it("refuses more rects than one stroke may carry", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const rects: ZoneRect[] = [];
    for (let k = 0; k <= MAX_ZONE_RECTS_PER_COMMAND; k++) {
      rects.push({ i: core.i, j: core.j + k, w: 1, h: 1 });
    }
    expect(attempt(state, runtime, [paint(ZoneKind.Deforestation, rects)]).reason).toBe(
      "too-many-rects",
    );
  });

  it("refuses a stroke from someone who does not own the settlement", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    const foreign: Command = {
      type: "paintZone",
      owner: 1,
      settlementId: 1,
      kind: ZoneKind.Deforestation,
      rects: [{ i: core.i + 4, j: core.j, w: 4, h: 4 }],
    };
    // Slot 1 is not in this match at all, so it cannot even be resolved as a player.
    expect(attempt(state, runtime, [foreign]).reason).toBe("no-such-unit");
  });

  it("keeps a zone's cells ascending and distinct however the rects arrive", () => {
    const { runtime, state } = settled(wooded);
    const core = coreCell(state);
    // Overlapping rects, given out of order.
    const after = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [
        { i: core.i + 6, j: core.j + 2, w: 4, h: 4 },
        { i: core.i + 4, j: core.j, w: 6, h: 6 },
      ]),
    ]);
    const cells = after.state.zones[0]!.cells;
    for (let k = 1; k < cells.length; k++) expect(cells[k]!).toBeGreaterThan(cells[k - 1]!);
  });
});

describe("a nursery layers over other ground", () => {
  /** Grass with trees, so every fertile kind is legal and the wood has something in it. */
  function wooded() {
    const ctx = fixture({ biomeAt: () => Biome.Grass, densityAt: () => 255 });
    const { runtime, state } = settled(ctx);
    return { ctx, runtime, state, core: coreCell(state) };
  }

  const patch = (core: { i: number; j: number }) => ({ i: core.i + 4, j: core.j, w: 4, h: 4 });

  it("shares ground with a deforestation zone — the managed wood", () => {
    // THE case this exists for: a lumberjack fells and a forester replants the SAME cells, so the wood
    // sustains itself. Strict one-owner-per-cell made that impossible to express at all.
    const { ctx, runtime, state, core } = wooded();
    let current = attempt(state, runtime, [paint(ZoneKind.Deforestation, [patch(core)])]).state;
    expect(current.zones).toHaveLength(1);
    const wood = current.zones[0]!;

    current = attempt(current, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).state;
    expect(current.zones).toHaveLength(2);
    const nursery = current.zones.find((z) => z.kind === ZoneKind.Reforestation)!;
    // Both hold the same cells — not a subset, the same ones.
    expect(nursery.cells).toEqual(wood.cells);

    // And the map keeps them on separate layers, which is what lets both answers be true at once.
    const map = zoneMapFor(ctx, current, runtime);
    for (const cell of wood.cells) {
      expect(map.owner[cell]).toBe(wood.id);
      expect(map.nursery.get(cell)).toBe(nursery.id);
    }
  });

  it("shares ground the other way round too", () => {
    // Symmetric, so it does not matter which kind the player brushes first.
    const { runtime, state, core } = wooded();
    let current = attempt(state, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).state;
    current = attempt(current, runtime, [paint(ZoneKind.Deforestation, [patch(core)])]).state;
    expect(current.zones).toHaveLength(2);
    expect(current.zones[0]!.cells).toEqual(current.zones[1]!.cells);
  });

  it("shares with foraging and pasture", () => {
    const { runtime, state, core } = wooded();
    for (const other of [ZoneKind.Foraging, ZoneKind.Meadow]) {
      let current = attempt(state, runtime, [paint(other, [patch(core)])]).state;
      expect(current.zones, `${other} should paint`).toHaveLength(1);
      current = attempt(current, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).state;
      expect(current.zones, `a nursery should share with ${other}`).toHaveLength(2);
    }
  });

  it("refuses to share with a field, in both directions", () => {
    // A field's own rule is "no tree within 20 m", so a nursery on it would contradict itself. The
    // interesting direction is the second one: an EMPTY nursery has no trees yet, so the ground rule alone
    // would let a field be painted over it and a tree would appear in the field a minute later.
    const ctx = fixture({ biomeAt: () => Biome.Grass, densityAt: () => 0 });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);

    let current = attempt(state, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).state;
    expect(current.zones).toHaveLength(1);
    const blocked = attempt(current, runtime, [paint(ZoneKind.Agriculture, [patch(core)])]);
    expect(blocked.state.zones).toHaveLength(1);
    expect(blocked.reason).toBe("no-zonable-cells");

    current = attempt(state, runtime, [paint(ZoneKind.Agriculture, [patch(core)])]).state;
    expect(current.zones).toHaveLength(1);
    expect(attempt(current, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).reason).toBe(
      "no-zonable-cells",
    );
  });

  it("refuses to share with another nursery", () => {
    // One tree per cell is the density cap, so two nurseries on one cell would have nothing to mean.
    const { runtime, state, core } = wooded();
    const current = attempt(state, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).state;
    // A second stroke on the same cells EXTENDS the first rather than making a second zone — that is
    // merge-on-contact, and it is the correct outcome here.
    const again = attempt(current, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]);
    expect(again.state.zones).toHaveLength(1);
  });

  it("keeps two land uses apart, which was the rule all along", () => {
    const { runtime, state, core } = wooded();
    const current = attempt(state, runtime, [paint(ZoneKind.Deforestation, [patch(core)])]).state;
    expect(attempt(current, runtime, [paint(ZoneKind.Foraging, [patch(core)])]).reason).toBe(
      "no-zonable-cells",
    );
  });

  it("merges a nursery with a nursery, not with the wood underneath it", () => {
    // `touches` asks on the zone's OWN layer. Reading both would make a nursery brushed beside a wood
    // "touch" it and try to extend a zone of a different kind.
    const { runtime, state, core } = wooded();
    let current = attempt(state, runtime, [paint(ZoneKind.Deforestation, [patch(core)])]).state;
    current = attempt(current, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).state;
    // A nursery stroke adjacent to the first extends it — one nursery, not two.
    current = attempt(current, runtime, [
      paint(ZoneKind.Reforestation, [{ i: core.i + 8, j: core.j, w: 2, h: 4 }]),
    ]).state;
    expect(current.zones.filter((z) => z.kind === ZoneKind.Reforestation)).toHaveLength(1);
    expect(current.zones).toHaveLength(2);
  });

  it("rubs out both layers at once", () => {
    // The rubber has no kind of its own, so "clear this ground" is the only meaning a player can predict.
    const { runtime, state, core } = wooded();
    let current = attempt(state, runtime, [paint(ZoneKind.Deforestation, [patch(core)])]).state;
    current = attempt(current, runtime, [paint(ZoneKind.Reforestation, [patch(core)])]).state;
    expect(current.zones).toHaveLength(2);
    current = attempt(current, runtime, [
      { type: "eraseZone", owner: 0, settlementId: 1, rects: [patch(core)] },
    ]).state;
    expect(current.zones).toHaveLength(0);
  });
});

describe("the derived owner map", () => {
  it("is rebuilt when the zone array is replaced, not when its length changes", () => {
    // THE property the cache rests on. Extending a zone leaves the COUNT identical, so a
    // length-based staleness check would keep serving a map that no longer matches the state — and
    // the next stroke would be allowed to paint over cells that are already taken.
    const ctx = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const first = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    const mapA = zoneMapFor(ctx, first.state, runtime);
    const cell = first.state.zones[0]!.cells[0]!;
    expect(mapA.owner[cell]).not.toBe(NO_ZONE);

    const extended = attempt(first.state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 8, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(extended.state.zones).toHaveLength(first.state.zones.length);
    const mapB = zoneMapFor(ctx, extended.state, runtime);
    expect(mapB).not.toBe(mapA);
    // Every cell of the grown zone is owned by it.
    for (const c of extended.state.zones[0]!.cells) {
      expect(mapB.owner[c]).toBe(extended.state.zones[0]!.id);
    }
  });

  it("is reused when nothing changed", () => {
    const ctx = fixture();
    const { runtime, state } = settled(ctx);
    const a = zoneMapFor(ctx, state, runtime);
    const b = zoneMapFor(ctx, state, runtime);
    expect(b).toBe(a);
  });

  it("never replaces a zone in place, so the reference check can work at all", () => {
    const ctx = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const before = state.zones;
    const after = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    expect(after.state.zones).not.toBe(before);
    // And the old array is untouched, which is what makes a snapshot taken last tick still valid.
    expect(before).toHaveLength(0);
  });
});

describe("zones survive the wire", () => {
  it("round-trips through a snapshot, cells and all", () => {
    const ctx = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const painted = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [
        { i: core.i + 4, j: core.j, w: 8, h: 6 },
        // A detached patch, so the run-length encoding has more than one run to get right.
        { i: core.i + 16, j: core.j + 10, w: 4, h: 4 },
      ]),
    ]);
    expect(painted.state.zones).toHaveLength(1);

    const back = fromSnapshot(toSnapshot(painted.state), SIZE);
    expect(back.zones).toEqual(painted.state.zones);
    expect(back.nextZoneId).toBe(painted.state.nextZoneId);
    // The digest is what actually matters: identical zones that hashed differently would desync.
    expect(checksumState(back, ctx, SIM_VERSION)).toBe(
      checksumState(painted.state, ctx, SIM_VERSION),
    );
  });

  it("hashes a zone that swapped one cell for another differently", () => {
    // A checksum over cell COUNT alone would miss this, and the peers would then disagree about
    // where a job may work with nothing ever reporting it.
    const ctx = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const painted = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    const original = checksumState(painted.state, ctx, SIM_VERSION);

    const zone = painted.state.zones[0]!;
    const moved: GameState = {
      ...painted.state,
      zones: [{ ...zone, cells: [...zone.cells.slice(1), zone.cells[0]! + 1000] }],
    };
    expect(checksumState(moved, ctx, SIM_VERSION)).not.toBe(original);
  });

  it("hashes a changed felling count differently", () => {
    const ctx = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const painted = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    const original = checksumState(painted.state, ctx, SIM_VERSION);
    // Felling is a set of trees now, not a counter on the zone — so this mutates what actually records it.
    const felled: GameState = { ...painted.state, felled: [12345] };
    expect(checksumState(felled, ctx, SIM_VERSION)).not.toBe(original);
  });

  it("clamps a hostile run that reaches past the end of the map", () => {
    const ctx = fixture({ biomeAt: () => Biome.Forest, densityAt: () => 255 });
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const painted = attempt(state, runtime, [
      paint(ZoneKind.Deforestation, [{ i: core.i + 4, j: core.j, w: 4, h: 4 }]),
    ]);
    const snapshot = toSnapshot(painted.state);
    // A run claiming a length past the raster's end, which the schema's bounds alone would admit.
    // Slot 4, not 5: the zone tuple lost its `count` when felling became a set of trees.
    snapshot.zones[0]![4] = [zoneSizeOf(SIZE) * zoneSizeOf(SIZE) - 2, 500];
    const back = fromSnapshot(snapshot, SIZE);
    for (const cell of back.zones[0]!.cells) {
      expect(cell).toBeLessThan(zoneSizeOf(SIZE) * zoneSizeOf(SIZE));
      expect(cell).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps a full zone inside the cell cap the wire promises", () => {
    // The geometric ceiling and the protocol bound have to agree: a zone filling its settlement's
    // whole disc must still encode. If this ever fails, `MAX_ZONE_CELLS` is below what the radius
    // permits and a legally-painted zone would be refused by the schema on rejoin.
    const ctx = fixture();
    const { runtime, state } = settled(ctx);
    const core = coreCell(state);
    const reach = Math.floor(ZONE_RADIUS / (CELL_SIZE / ZONE_SUBDIV));
    let current = state;
    // Paint the whole bounding square in rows, letting the radius rule trim it to a disc.
    for (let dj = -reach; dj <= reach; dj += 1) {
      const rects: ZoneRect[] = [
        { i: Math.max(0, core.i - reach), j: core.j + dj, w: 2 * reach + 1, h: 1 },
      ];
      current = step(current, [paint(ZoneKind.Deforestation, rects)], DEFAULT_GAME_CONFIG, runtime);
    }
    const total = current.zones.reduce((sum, z) => sum + z.cells.length, 0);
    expect(total).toBeGreaterThan(500);
    expect(total).toBeLessThanOrEqual(MAX_ZONE_CELLS);
  });
});
