/**
 * What the HUD shows, as plain records.
 *
 * Split out of `model.ts`, which was over the no-god-files rule once the aim state and the resident rows
 * arrived. The line falls in a natural place: this file is the SHAPE of what a panel renders, `model.ts` is
 * the signals holding it and the actions that change it.
 *
 * Everything here is flat data with no simulation types in it. That is deliberate rather than incidental —
 * `sync.ts` fingerprints these with `JSON.stringify` to decide whether to write a signal at all, so a
 * `Map`, a class instance or an `Infinity` in one of them would make every tick look like a change. The
 * `-1`-for-`Infinity` in `ZoneRowView.workerCap` is that constraint showing through.
 */

import type { PlayerColor } from "@blico/shared";

/** A selection's current order, in the words the panel uses. */
export type OrderState = "idle" | "moving";

export interface HudPlayer {
  slot: number;
  name: string;
  color: PlayerColor;
  away: boolean;
}

export interface PauseView {
  by: number;
  /** Seconds until ANY player may lift it. 0 means now. */
  freeIn: number;
  mine: boolean;
}

/** What the goods bar and the settlement panel show about the settlement in focus. */
export interface SettlementView {
  id: number;
  /** True once the Camp has become a Centre. */
  upgraded: boolean;
  /** One count per good, in `GoodId` order. */
  stock: number[];
  /** Goods held against goods storable, across the settlement's built stores. */
  held: number;
  capacity: number;
  families: number;
  housing: number;
  /** Families with nothing to do — what a new building needs one of. */
  idle: number;
  sites: number;
  /** Why the Camp cannot be upgraded yet, as a reject-reason key, or null. */
  upgradeProblem: string | null;
  /** Why no family can be raised, or null. */
  familyProblem: string | null;
  /** Why no settler party can be sent out, or null. */
  settlersProblem: string | null;
  explorerProblem: string | null;
  /** Families overdue a meal. A warning and nothing else — nobody starves in this scope. */
  hungry: number;
}

/** One entry in the build menu. */
export interface BuildOption {
  kind: number;
  /** i18n key suffix, e.g. `hut`. */
  key: string;
  cost: number;
  /** Why it cannot be built at all right now — cost, population, caps. Not about ground. */
  problem: string | null;
}

/** The selected building, for the building panel. */
export interface BuildingPanelView {
  id: number;
  key: string;
  built: boolean;
  /** Loads of wood still to arrive. */
  owed: number;
  /** 0..1 once the wood is all there. */
  progress: number;
  stock: number[];
  capacity: number;
  housing: number;
  /** How many families live here. Kept beside the rows below, because "2 of 4 housed" is its own line. */
  residents: number;
  /**
   * One row per resident, for the housing kinds — the controls the whole click-the-house flow hangs on.
   *
   * EMPTY for a building the local player does not own. `summariseBuilding` filters on the slot, because
   * every building in the match is pickable (`input.ts` builds its targets from all of them) and a row
   * carrying an opponent's job, stall and hunger would be an intel leak with buttons on it (invariant 12).
   */
  residentRows: ResidentRowView[];
  /**
   * False for a settlement's core.
   *
   * The simulation refuses to demolish one — pulling it down would leave buildings and families
   * belonging to a settlement that no longer exists — so the button must not be offered. A control
   * that can only ever fail is worse than no control.
   */
  canDemolish: boolean;
}

/** What the next world click is for. `kind` is an `AimKind`, kept as a number so the model stays flat. */
export interface AimView {
  familyId: number;
  kind: number;
}

/** The layered-zone chooser: where it opened, and the two jobs on offer. */
export interface AimChoiceView {
  at: { x: number; y: number };
  options: { zoneId: number; job: number; zoneKey: string }[];
}

/**
 * One family living in the selected building.
 *
 * The row a player clicks to send somebody to work, and it carries only what the row DISPLAYS — the
 * decisions themselves are the simulation's, asked through `jobProblem` and friends when the world click
 * lands.
 */
export interface ResidentRowView {
  id: number;
  job: number;
  /** i18n key suffix, e.g. `lumberjack`. */
  jobKey: string;
  /** True while it is occupied on a construction site, which no job may override. */
  building: boolean;
  /** i18n key suffix under `match.stall`, `none` when it is fine. */
  stallKey: string;
  hungry: boolean;
  /** i18n key suffix of the store its output was told to go to, or null for "the nearest". */
  storeKey: string | null;
  /**
   * False when the chosen store is full, so the row can say the choice is being bypassed.
   *
   * The preference is a preference: a full store falls through to the nearest with room rather than stalling
   * the worker. Without this the panel would keep naming a store the goods are no longer going to, which is
   * a rule the player cannot see — and the one thing `jobs/types.ts` says this design must not do.
   */
  storeHasRoom: boolean;
  /** Whether a store may be chosen at all: only a job that produces something has an output. */
  canStore: boolean;
}

/** One of the settlement's zones, for the zone panel. */
export interface ZoneRowView {
  id: number;
  kind: number;
  /** i18n key suffix, e.g. `deforestation`. */
  key: string;
  cells: number;
  /** Trees felled, or planted. */
  count: number;
  /** Trees still standing, for a felling zone only — null for every other kind. */
  treesLeft: number | null;
  /**
   * How many of a field's parcels are bare, growing and ripe. Null for every other kind.
   *
   * A tally rather than one stage, because a field runs a separate crop per 50-cell parcel and the whole
   * thing has not had a single state since. The three numbers are the three things a player can act on.
   */
  crop: { bare: number; growing: number; ripe: number } | null;
  /** Families assigned to it. */
  workers: number;
  /**
   * Families it can hold, or -1 for no limit.
   *
   * Foraging and fishing are capped by AREA (`CELLS_PER_WORKER`); the other four kinds are not. -1 rather
   * than `Infinity` because the sync fingerprints these rows with `JSON.stringify`, which turns `Infinity`
   * into `null` and would make every tick look like a change.
   */
  workerCap: number;
}

/** One family's row: what it does and why it is stuck. */
export interface FamilyRowView {
  id: number;
  job: number;
  /** i18n key suffix, e.g. `lumberjack`. */
  jobKey: string;
  zoneId: number;
  /** True while it is occupied on a construction site, which no job may override. */
  building: boolean;
  /** i18n key suffix under `match.stall`, `none` when it is fine. */
  stallKey: string;
  /** The building it lives in, or 0. Zero is the one case the click-the-house flow cannot serve. */
  homeId: number;
  /** i18n key suffix of the building it lives in, or null. */
  homeKey: string | null;
  /** Overdue a meal. */
  hungry: boolean;
}
