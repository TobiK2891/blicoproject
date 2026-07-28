/**
 * Validation for the four building commands, split out of `validate.ts`.
 *
 * Same contract as everything else there: read-only, decides everything, and hands `apply` whatever
 * it worked out. Split by concern rather than by size — movement and pausing have nothing to say
 * about construction, and `validate.ts` was already most of the way to the four-hundred-line limit.
 *
 * Checks run cheapest-first, so a click outside a settlement's radius never reaches the wood search.
 */

import {
  BUILDING_CLASS,
  BuildingKind,
  COST_WOOD,
  HOUSING,
  PLACEABLE_KINDS,
  isCore,
  radiusOf,
  type BuildingKindId,
} from "../econ/buildings";
import { spendableWood } from "../econ/stock";
import {
  BuildPhase,
  Control,
  type Building,
  type GameState,
  type PlayerState,
  type Settlement,
} from "../types";
import {
  FAMILIES_PER_PARTY,
  MAX_BUILDINGS_PER_SETTLEMENT,
  MAX_SITES_PER_SETTLEMENT,
  ZONE_RADIUS,
} from "../config";
import { PAD_STEP, terrainHeightAt } from "../../terrain/pads";
import { fellTrees, treesWithinRadius } from "../zones/trees";
import { walkableAt } from "../path/los";
import type { SimRuntime } from "../runtime";
import type { Command, Plan, RejectReason } from "./types";

/**
 * How much the ground under a footprint may rise and fall, in metres.
 *
 * A building does not level the ground it stands on, so this is what stops one being placed across a
 * cliff. Its foundation plinth is extended down to the lowest corner to hide the slope, and past
 * about a metre and a half that plinth stops reading as a foundation and starts reading as a
 * building on stilts.
 */
export const MAX_SITE_SPREAD = 1.5;

/** Quantize to the pad grid, so a building's position hashes as an exact integer. */
function quantize(value: number): number {
  return Math.round(value / PAD_STEP) * PAD_STEP;
}

function settlementOf(state: GameState, id: number): Settlement | undefined {
  for (const settlement of state.settlements) if (settlement.id === id) return settlement;
  return undefined;
}

function buildingById(state: GameState, id: number): { building: Building; index: number } | null {
  for (let index = 0; index < state.buildings.length; index++) {
    const building = state.buildings[index]!;
    if (building.id === id) return { building, index };
  }
  return null;
}

/** A player who exists and is being driven by its human. */
function controlling(state: GameState, owner: number): PlayerState | null {
  for (const player of state.players) {
    if (player.slot !== owner) continue;
    return player.control === Control.Human ? player : null;
  }
  return null;
}

function reject(reason: RejectReason, command: Command): Plan {
  return { ok: false, reason, command };
}

/**
 * Can a building of `kind` stand at `(x, z)`?
 *
 * Exported because the client draws the placement preview with it — one predicate, so the ghost
 * turning green is a promise the simulation keeps. Rotation is deliberately not a parameter: every
 * test here uses the circle enclosing the footprint, so the answer cannot depend on the angle and
 * `shared/sim` needs no trigonometry (invariant 4).
 */
export function siteProblem(
  state: GameState,
  runtime: SimRuntime,
  settlement: Settlement,
  kind: BuildingKindId,
  x: number,
  z: number,
): RejectReason | null {
  const ctx = runtime.ctx;
  if (!Number.isFinite(x) || !Number.isFinite(z)) return "out-of-bounds";
  if (x < 0 || z < 0 || x > ctx.extent || z > ctx.extent) return "out-of-bounds";

  const radius = radiusOf(kind);

  // Inside the settlement's reach, measured to the core's pad centre.
  const dx = x - settlement.pad.x;
  const dz = z - settlement.pad.z;
  if (dx * dx + dz * dz > ZONE_RADIUS * ZONE_RADIUS) return "out-of-settlement-range";

  // Standable ground under the whole circle, sampled at its centre and four cardinal points. Not
  // the corners of the box: the circle is what the other rules use, so probing anything else would
  // let a building be refused for overlap on ground it was never allowed to occupy.
  const nav = { size: ctx.size, walkable: runtime.terrain.walkable };
  for (const [ox, oz] of [
    [0, 0],
    [-radius, 0],
    [radius, 0],
    [0, -radius],
    [0, radius],
  ] as const) {
    if (!walkableAt(nav, x + ox, z + oz)) return "unsuitable-ground";
  }

  // Flat enough. The plinth covers a slope; it cannot cover a cliff.
  let lowest = Infinity;
  let highest = -Infinity;
  for (const [ox, oz] of [
    [-radius, -radius],
    [radius, -radius],
    [-radius, radius],
    [radius, radius],
    [0, 0],
  ] as const) {
    const height = terrainHeight(runtime, x + ox, z + oz);
    if (height < lowest) lowest = height;
    if (height > highest) highest = height;
  }
  if (highest - lowest > MAX_SITE_SPREAD) return "ground-too-steep";

  // Clear of every other building, circle against circle. Cheap, rotation-independent, and slightly
  // conservative — which is the safe direction, since the alternative is two buildings that both
  // passed and still intersect on screen.
  for (const other of state.buildings) {
    const gap = radius + radiusOf(other.kind);
    const ox = other.x - x;
    const oz = other.z - z;
    if (ox * ox + oz * oz < gap * gap) return "overlaps-building";
  }
  return null;
}

/**
 * Effective ground height, pads included.
 *
 * `terrainHeightAt`, which is what `unitHeightAt` and the renderer's single ground sampler both go
 * through — so the height a placement rule reads is the height the building will be drawn at.
 */
function terrainHeight(runtime: SimRuntime, x: number, z: number): number {
  return terrainHeightAt(runtime.ctx.field, runtime.terrain.pads, x, z);
}

export function validatePlaceBuilding(
  state: GameState,
  command: Extract<Command, { type: "placeBuilding" }>,
  runtime: SimRuntime,
): Plan {
  if (!controlling(state, command.owner)) return reject("not-controlled", command);

  const settlement = settlementOf(state, command.settlementId);
  if (!settlement || settlement.owner !== command.owner) {
    return reject("no-such-settlement", command);
  }

  // A kind the menu does not offer. Checked against the placeable list rather than against the enum,
  // so a Camp or a Centre cannot be conjured out of nowhere by a hand-built command.
  let kind: BuildingKindId | null = null;
  for (const candidate of PLACEABLE_KINDS) if (candidate === command.kind) kind = candidate;
  if (kind === null) return reject("unknown-building-kind", command);
  if (!Number.isInteger(command.rot) || command.rot < 0 || command.rot > 23) {
    return reject("bad-rotation", command);
  }

  const x = quantize(command.x);
  const z = quantize(command.z);
  const problem = placeProblem(state, runtime, settlement, kind, x, z);
  if (problem) return reject(problem, command);

  return {
    ok: true,
    command,
    unitIndices: [],
    site: {
      x,
      z,
      cost: COST_WOOD[kind],
      familyIndex: idleFamilyIndex(state, settlement.id),
    },
    // The ground is cleared when the SITE is placed, not when the building finishes. A hut takes a
    // minute to raise and the builders are standing there the whole time; leaving the trees until the
    // roof goes on would put them inside the scaffolding.
    clearedTrees: fellTrees(
      state,
      treesWithinRadius(runtime.ctx, runtime.trees, x, z, radiusOf(kind)),
    ),
  };
}

/**
 * Everything that could stop this building going up here, or null.
 *
 * ONE predicate, TWO callers: `validatePlaceBuilding` above, and the build menu, which greys an
 * entry out and says why. That is not a convenience — a UI with its own copy of these rules is a
 * second set of rules, and the pair drift until the menu offers something the simulation refuses.
 * The predecessor's lobby did exactly that with its colour rule and left new players in a dead end.
 *
 * Reads state only, so it is safe to call per frame while a placement ghost follows the cursor.
 * Ordered cheapest-first for that reason.
 */
export function placeProblem(
  state: GameState,
  runtime: SimRuntime,
  settlement: Settlement,
  kind: BuildingKindId,
  x: number,
  z: number,
): RejectReason | null {
  let held = 0;
  let sites = 0;
  for (const building of state.buildings) {
    if (building.settlementId !== settlement.id) continue;
    held++;
    if (building.built !== 1) sites++;
  }
  if (held >= MAX_BUILDINGS_PER_SETTLEMENT) return "building-limit";
  if (sites >= MAX_SITES_PER_SETTLEMENT) return "too-many-sites";

  if (spendableWood(state.buildings, settlement.id) < COST_WOOD[kind]) return "not-enough-wood";
  // Somebody has to carry it. Refused up front rather than leaving a site nobody will ever build —
  // a silent stall is the worst of the three outcomes.
  if (idleFamilyIndex(state, settlement.id) < 0) return "no-idle-family";

  return siteProblem(state, runtime, settlement, kind, x, z);
}

/**
 * Why this kind cannot be placed ANYWHERE right now, or null.
 *
 * The build menu's own question, which is not the same as the ghost's: a menu entry is greyed out for
 * cost, population and caps, and only turns red under the cursor for ground. Splitting them is what
 * stops the menu flickering as the mouse moves across a hillside.
 */
export function affordProblem(
  state: GameState,
  settlement: Settlement,
  kind: BuildingKindId,
): RejectReason | null {
  let held = 0;
  let sites = 0;
  for (const building of state.buildings) {
    if (building.settlementId !== settlement.id) continue;
    held++;
    if (building.built !== 1) sites++;
  }
  if (held >= MAX_BUILDINGS_PER_SETTLEMENT) return "building-limit";
  if (sites >= MAX_SITES_PER_SETTLEMENT) return "too-many-sites";
  if (spendableWood(state.buildings, settlement.id) < COST_WOOD[kind]) return "not-enough-wood";
  if (idleFamilyIndex(state, settlement.id) < 0) return "no-idle-family";
  return null;
}

/**
 * The idle family that should take a job in this settlement, or -1.
 *
 * Lowest id wins. Not "nearest": a family's figure is drawn walking between fixed points, so there
 * is no meaningful position to be near — and lowest-id is stable across peers without a tiebreak.
 */
export function idleFamilyIndex(state: GameState, settlementId: number): number {
  for (let index = 0; index < state.families.length; index++) {
    const family = state.families[index]!;
    if (family.settlementId !== settlementId) continue;
    if (family.phase === BuildPhase.Idle && family.siteId === 0) return index;
  }
  return -1;
}

export function validateCancelBuilding(
  state: GameState,
  command: Extract<Command, { type: "cancelBuilding" }>,
): Plan {
  if (!controlling(state, command.owner)) return reject("not-controlled", command);
  const found = buildingById(state, command.buildingId);
  if (!found || found.building.owner !== command.owner) {
    return reject("no-such-building", command);
  }
  // Cancelling is for a site. A finished building is demolished, which is a different command
  // because it refunds nothing.
  if (found.building.built === 1) return reject("already-built", command);
  return { ok: true, command, unitIndices: [] };
}

export function validateDemolishBuilding(
  state: GameState,
  command: Extract<Command, { type: "demolishBuilding" }>,
): Plan {
  if (!controlling(state, command.owner)) return reject("not-controlled", command);
  const found = buildingById(state, command.buildingId);
  if (!found || found.building.owner !== command.owner) {
    return reject("no-such-building", command);
  }
  // The core is the settlement. Pulling it down would leave buildings and families belonging to
  // something that no longer exists, and there is no rule yet for what that means.
  if (isCore(found.building.kind)) return reject("core-not-upgradable", command);
  return { ok: true, command, unitIndices: [] };
}

export function validateUpgradeCentre(
  state: GameState,
  command: Extract<Command, { type: "upgradeCentre" }>,
): Plan {
  if (!controlling(state, command.owner)) return reject("not-controlled", command);
  const settlement = settlementOf(state, command.settlementId);
  if (!settlement || settlement.owner !== command.owner) {
    return reject("no-such-settlement", command);
  }
  const problem = upgradeProblem(state, settlement);
  if (problem) return reject(problem, command);
  return { ok: true, command, unitIndices: [] };
}

/**
 * Why this settlement's Camp cannot become a Centre yet, or null.
 *
 * Shared with the settlement panel, which disables its button and shows the reason — same argument
 * as `placeProblem`: the panel must not be able to offer an upgrade the simulation will refuse.
 */
export function upgradeProblem(state: GameState, settlement: Settlement): RejectReason | null {
  const found = buildingById(state, settlement.coreId);
  if (!found) return "no-such-building";
  if (found.building.kind !== BuildingKind.Camp) return "core-not-upgradable";
  if (found.building.built !== 1) return "core-not-upgradable";

  // The condition that gives the upgrade its meaning: a Centre has no housing, so everyone living in
  // the Camp has to have somewhere else to go FIRST. Counted as "huts enough for everyone", not "the
  // Camp is empty", because families are not re-homed one at a time by the player.
  let hutRoom = 0;
  let families = 0;
  for (const building of state.buildings) {
    if (building.settlementId !== settlement.id || building.built !== 1) continue;
    if (building.id === settlement.coreId) continue;
    hutRoom += HOUSING[building.kind];
  }
  for (const family of state.families) if (family.settlementId === settlement.id) families++;
  if (hutRoom < families || hutRoom < FAMILIES_PER_PARTY) return "families-not-housed";

  if (spendableWood(state.buildings, settlement.id) < COST_WOOD[BuildingKind.Centre]) {
    return "not-enough-wood";
  }
  return null;
}

/** Exported for the UI: the class a kind belongs to, without importing the whole table. */
export function classOf(kind: BuildingKindId) {
  return BUILDING_CLASS[kind];
}

/** The settlement a building belongs to, or undefined. Exported for the panels. */
export function settlementFor(state: GameState, building: Building): Settlement | undefined {
  return settlementOf(state, building.settlementId);
}
