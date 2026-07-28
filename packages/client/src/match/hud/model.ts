/**
 * The HUD's data, as signals the render loop writes and the components read.
 *
 * One object rather than signals scattered through `MatchCanvas`, for two reasons. The loop runs at up
 * to 144 Hz and the tick pump at 20 Hz, so every write here is on a hot path and it has to be obvious
 * which ones exist; and the HUD is rebuilt by Solid whenever a signal changes, so it must not close
 * over objects that only exist after the async setup has finished.
 *
 * Solid drops a write that does not change the value, so writing the same tick number twice costs
 * nothing — which is why the pump can set everything unconditionally instead of diffing first.
 */

import { createSignal, type Accessor, type Setter } from "solid-js";
import type { PlayerColor } from "@blico/shared";
import type { BrushMode } from "../zoneBrush";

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
  residents: number;
  /**
   * False for a settlement's core.
   *
   * The simulation refuses to demolish one — pulling it down would leave buildings and families
   * belonging to a settlement that no longer exists — so the button must not be offered. A control
   * that can only ever fail is worse than no control.
   */
  canDemolish: boolean;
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

/**
 * A building a family can work AT, for the two jobs that need one instead of a zone.
 *
 * Offered next to the zones in one list, because the question is the same — where should this family work
 * — and the job follows from the answer rather than being chosen first.
 */
export interface WorkplaceView {
  id: number;
  /** i18n key suffix of the building kind, e.g. `bakery`. */
  key: string;
  /** The job working here implies: Transporter for a store, Baker for a bakery. */
  job: number;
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
  /** i18n key suffix of the building it lives in, or null. */
  homeKey: string | null;
  /** Overdue a meal. */
  hungry: boolean;
}

export interface HudModel {
  tick: Accessor<number>;
  setTick: Setter<number>;
  /** Ticks received but not applied. Non-zero means this client is behind. */
  behind: Accessor<number>;
  setBehind: Setter<number>;
  selectedCount: Accessor<number>;
  /** How many of the selection are settler parties, and how many are explorers. */
  selectedParties: Accessor<number>;
  selectedExplorers: Accessor<number>;
  setSelectedCount: Setter<number>;
  setSelectedParties: Setter<number>;
  setSelectedExplorers: Setter<number>;
  order: Accessor<OrderState>;
  setOrder: Setter<OrderState>;
  /** Transient message key, cleared on a timer. */
  notice: Accessor<string | null>;
  setNotice: Setter<string | null>;
  pause: Accessor<PauseView | null>;
  setPause: Setter<PauseView | null>;
  players: Accessor<HudPlayer[]>;
  setPlayers: Setter<HudPlayer[]>;
  /** Desync report from the server, never dismissable. */
  desync: Accessor<{ tick: number; server: string } | null>;
  setDesync: Setter<{ tick: number; server: string } | null>;
  /** Why the match ended, or null. */
  ended: Accessor<string | null>;
  setEnded: Setter<string | null>;
  /** Commands the relay dropped and this client re-sent. Cumulative. */
  resends: Accessor<number>;
  setResends: Setter<number>;
  /** Seconds until this player may pause again. 0 means now. */
  pauseCooldown: Accessor<number>;
  setPauseCooldown: Setter<number>;

  /** The settlement in focus, or null before the first founding. */
  settlement: Accessor<SettlementView | null>;
  setSettlement: Setter<SettlementView | null>;
  /** The build menu's entries, recomputed as stock and population change. */
  buildOptions: Accessor<BuildOption[]>;
  setBuildOptions: Setter<BuildOption[]>;
  /** Which kind is armed for placement, or null. */
  armed: Accessor<number | null>;
  setArmed: Setter<number | null>;
  /** Orientation of the armed building, 0..23. */
  armedRot: Accessor<number>;
  setArmedRot: Setter<number>;
  /** Why the armed building cannot go where the cursor is, as a reject-reason key, or null. */
  placeProblem: Accessor<string | null>;
  setPlaceProblem: Setter<string | null>;
  /** The selected building, or null. */
  building: Accessor<BuildingPanelView | null>;
  setBuilding: Setter<BuildingPanelView | null>;

  /** The settlement's zones. */
  zones: Accessor<ZoneRowView[]>;
  setZones: Setter<ZoneRowView[]>;
  /** Its families, one row each. */
  families: Accessor<FamilyRowView[]>;
  setFamilies: Setter<FamilyRowView[]>;
  /** Buildings a family can be sent to work at — stores to empty, and bakeries. */
  workplaces: Accessor<WorkplaceView[]>;
  setWorkplaces: Setter<WorkplaceView[]>;
  /** Which zone kind the brush is armed with, or null. */
  brushKind: Accessor<number | null>;
  setBrushKind: Setter<number | null>;
  /** Brush radius in CELLS — the grid the player is painting on. */
  brushRadius: Accessor<number>;
  setBrushRadius: Setter<number>;
  /**
   * The rubber, latched on.
   *
   * Separate from `erasing` because the two answer different questions: this is the TOOL the player
   * picked, `erasing` is what the next stroke will do — and shift inverts the one to get the other. A
   * single flag would make the panel's highlight flicker with the shift key.
   */
  eraseTool: Accessor<boolean>;
  setEraseTool: Setter<boolean>;
  /** What the next stroke will actually do: `eraseTool` inverted by shift. */
  erasing: Accessor<boolean>;
  setErasing: Setter<boolean>;
  /** How a stroke turns into cells. */
  brushMode: Accessor<BrushMode>;
  setBrushMode: Setter<BrushMode>;
  /** Which family's job picker is open, or null. */
  pickingFor: Accessor<number | null>;
  setPickingFor: Setter<number | null>;
}

export function createHudModel(): HudModel {
  const [tick, setTick] = createSignal(0);
  const [behind, setBehind] = createSignal(0);
  const [selectedCount, setSelectedCount] = createSignal(0);
  const [selectedParties, setSelectedParties] = createSignal(0);
  const [selectedExplorers, setSelectedExplorers] = createSignal(0);
  const [order, setOrder] = createSignal<OrderState>("idle");
  const [notice, setNotice] = createSignal<string | null>(null);
  const [pause, setPause] = createSignal<PauseView | null>(null);
  const [players, setPlayers] = createSignal<HudPlayer[]>([]);
  const [desync, setDesync] = createSignal<{ tick: number; server: string } | null>(null);
  const [ended, setEnded] = createSignal<string | null>(null);
  const [resends, setResends] = createSignal(0);
  const [pauseCooldown, setPauseCooldown] = createSignal(0);
  const [settlement, setSettlement] = createSignal<SettlementView | null>(null);
  const [buildOptions, setBuildOptions] = createSignal<BuildOption[]>([]);
  const [armed, setArmed] = createSignal<number | null>(null);
  const [armedRot, setArmedRot] = createSignal(0);
  const [placeProblem, setPlaceProblem] = createSignal<string | null>(null);
  const [building, setBuilding] = createSignal<BuildingPanelView | null>(null);
  const [zones, setZones] = createSignal<ZoneRowView[]>([]);
  const [families, setFamilies] = createSignal<FamilyRowView[]>([]);
  const [workplaces, setWorkplaces] = createSignal<WorkplaceView[]>([]);
  const [brushKind, setBrushKind] = createSignal<number | null>(null);
  // Two cells across to start: wide enough that a stroke is not pixel work, narrow enough to trace a
  // shoreline.
  const [brushRadius, setBrushRadius] = createSignal(2);
  const [eraseTool, setEraseTool] = createSignal(false);
  const [erasing, setErasing] = createSignal(false);
  // Rectangle by default: "this patch of wood" is the common case, and a freehand brush needs a dozen
  // careful passes to express it.
  const [brushMode, setBrushMode] = createSignal<BrushMode>("rect");
  const [pickingFor, setPickingFor] = createSignal<number | null>(null);

  return {
    zones,
    setZones,
    families,
    setFamilies,
    workplaces,
    setWorkplaces,
    brushKind,
    setBrushKind,
    brushRadius,
    setBrushRadius,
    eraseTool,
    setEraseTool,
    erasing,
    setErasing,
    brushMode,
    setBrushMode,
    pickingFor,
    setPickingFor,
    settlement,
    setSettlement,
    buildOptions,
    setBuildOptions,
    armed,
    setArmed,
    armedRot,
    setArmedRot,
    placeProblem,
    setPlaceProblem,
    building,
    setBuilding,
    tick,
    setTick,
    behind,
    setBehind,
    selectedCount,
    selectedParties,
    selectedExplorers,
    setSelectedCount,
    setSelectedParties,
    setSelectedExplorers,
    order,
    setOrder,
    notice,
    setNotice,
    pause,
    setPause,
    players,
    setPlayers,
    desync,
    setDesync,
    ended,
    setEnded,
    resends,
    setResends,
    pauseCooldown,
    setPauseCooldown,
  };
}

/** Actions the HUD can take. Wired once the driver exists, so the markup never reaches into it. */
export interface HudActions {
  foundSettlement: () => void;
  centreCamera: () => void;
  pause: () => void;
  resume: () => void;
  leave: () => void;
  /** Arm a kind for placement, or disarm by passing the one already armed. */
  arm: (kind: number) => void;
  upgradeCentre: () => void;
  cancelBuilding: (id: number) => void;
  demolishBuilding: (id: number) => void;
  /** Arm a zone kind for painting, or disarm by passing the one already armed. */
  armZone: (kind: number) => void;
  /** Freehand disc, or press-and-drag rectangle. */
  setBrushMode: (mode: BrushMode) => void;
  /**
   * Latch the rubber on or off.
   *
   * A tool of its own rather than only the shift modifier, because taking a bite out of a zone is a
   * thing a player DOES, and a feature reachable only by holding a key while dragging is a feature
   * nobody finds. Shift still inverts whichever way the latch is set.
   */
  toggleErase: () => void;
  /** Step the brush radius by `delta` cells. */
  brushBy: (delta: number) => void;
  /** Give a family a job. `zoneId` for the jobs that need ground, `targetId` for a transporter. */
  setJob: (familyId: number, job: number, zoneId: number, targetId: number) => void;
  /** Rub out a whole zone, by erasing every cell it holds. */
  clearZone: (id: number) => void;
  /** Raise a family: food, wool and a free roof. */
  buyFamily: () => void;
  /** Send out a settler party: five idle families and the supplies they carry. */
  buySettlers: () => void;
  buyExplorer: () => void;
}
