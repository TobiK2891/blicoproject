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
import type { BrushMode } from "../zoneBrush";
import type {
  AimChoiceView,
  AimView,
  BuildOption,
  BuildingPanelView,
  FamilyRowView,
  OrderState,
  PauseView,
  HudPlayer,
  SettlementView,
  ZoneRowView,
} from "./views";

// Re-exported so the many components that import their view types from `model` keep working: this file is
// still the one door into the HUD's state, and the split is about file length rather than about layering.
export type {
  AimChoiceView,
  AimView,
  BuildOption,
  BuildingPanelView,
  FamilyRowView,
  OrderState,
  PauseView,
  HudPlayer,
  ResidentRowView,
  SettlementView,
  ZoneRowView,
} from "./views";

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
  /**
   * What the next world click will decide, or null.
   *
   * One family and one question, set by a resident row's button. The panel shows a hint line and the cursor
   * changes; the click itself is resolved by `match/aim.ts`.
   */
  aim: Accessor<AimView | null>;
  setAim: Setter<AimView | null>;
  /**
   * The two-zone chooser, or null.
   *
   * A managed wood is a nursery over a felling zone and BOTH are legal, so a click there asks rather than
   * guessing — see `aim.ts` for why this is not a modifier key.
   */
  aimChoice: Accessor<AimChoiceView | null>;
  setAimChoice: Setter<AimChoiceView | null>;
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
  const [aim, setAim] = createSignal<AimView | null>(null);
  const [aimChoice, setAimChoice] = createSignal<AimChoiceView | null>(null);
  const [brushKind, setBrushKind] = createSignal<number | null>(null);
  // Two cells across to start: wide enough that a stroke is not pixel work, narrow enough to trace a
  // shoreline.
  const [brushRadius, setBrushRadius] = createSignal(2);
  const [eraseTool, setEraseTool] = createSignal(false);
  const [erasing, setErasing] = createSignal(false);
  // Rectangle by default: "this patch of wood" is the common case, and a freehand brush needs a dozen
  // careful passes to express it.
  const [brushMode, setBrushMode] = createSignal<BrushMode>("rect");

  return {
    zones,
    setZones,
    families,
    setFamilies,
    aim,
    setAim,
    aimChoice,
    setAimChoice,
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
  /**
   * Arm the next world click for one family: work, store or home.
   *
   * `kind` is an `AimKind`. Asking twice for the same thing disarms, so the row's button toggles.
   */
  armAim: (familyId: number, kind: number) => void;
  /** Resolve the layered-zone chooser with one of its options. */
  chooseAim: (zoneId: number, job: number) => void;
  /** Select a family's housing and centre the camera on it, so the world click that follows can happen. */
  showFamilyHome: (familyId: number) => void;
  /** Rub out a whole zone, by erasing every cell it holds. */
  clearZone: (id: number) => void;
  /** Raise a family: food, wool and a free roof. */
  buyFamily: () => void;
  /** Send out a settler party: five idle families and the supplies they carry. */
  buySettlers: () => void;
  buyExplorer: () => void;
}
