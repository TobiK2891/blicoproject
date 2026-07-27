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

export interface HudModel {
  tick: Accessor<number>;
  setTick: Setter<number>;
  /** Ticks received but not applied. Non-zero means this client is behind. */
  behind: Accessor<number>;
  setBehind: Setter<number>;
  selectedCount: Accessor<number>;
  setSelectedCount: Setter<number>;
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
}

export function createHudModel(): HudModel {
  const [tick, setTick] = createSignal(0);
  const [behind, setBehind] = createSignal(0);
  const [selectedCount, setSelectedCount] = createSignal(0);
  const [order, setOrder] = createSignal<OrderState>("idle");
  const [notice, setNotice] = createSignal<string | null>(null);
  const [pause, setPause] = createSignal<PauseView | null>(null);
  const [players, setPlayers] = createSignal<HudPlayer[]>([]);
  const [desync, setDesync] = createSignal<{ tick: number; server: string } | null>(null);
  const [ended, setEnded] = createSignal<string | null>(null);
  const [resends, setResends] = createSignal(0);
  const [pauseCooldown, setPauseCooldown] = createSignal(0);

  return {
    tick,
    setTick,
    behind,
    setBehind,
    selectedCount,
    setSelectedCount,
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
}
