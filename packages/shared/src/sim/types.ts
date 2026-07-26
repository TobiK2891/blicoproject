/**
 * The simulation's state, and nothing else.
 *
 * ## The rule this file encodes
 *
 * Nothing derivable is stored (CLAUDE.md invariant 5), and everything stored feeds the
 * checksum. Those two together are what makes lockstep debuggable: if two peers
 * disagree, the disagreement is in here, and the checksum names the tick it started.
 *
 * So the interesting content is what is deliberately ABSENT:
 *
 * - **No `y`.** Elevation comes from `terrainHeightAt(field, pads, x, z)` — the
 *   heightfield plus build pads, and nothing else (invariant 2). A stored `y` would be
 *   a second source of truth and buildings would eventually float.
 * - **No facing.** Derivable from successive positions, and no rule reads it; it is a
 *   renderer smoothing concern. The moment a combat rule needs it, it becomes state —
 *   and then it must enter the checksum in the same commit.
 * - **No current vision.** A pure function of the positions already checksummed.
 *   Keeping it out buys a real property: the vision algorithm can be replaced with a
 *   `SIM_VERSION` bump and no save migration.
 * - **No goal position.** It is `path[path.length - 1]`.
 * - **No PRNG state.** Streams derive from `(seed, salt, index)` (ADR 0004).
 *
 * `path` IS stored, and that is a considered exception: it is the memoised result of a
 * pathfinding run at command time. Re-deriving it mid-journey would produce a
 * *different* path, because the start has moved — so it is not derivable in the sense
 * the invariant means. The price is that it enters both checksum and snapshot.
 */

import type { BuildPad } from "../terrain/pads";
import type { ExploredMask } from "../terrain/visibility";

/** A waypoint in world metres. */
export interface PathPoint {
  x: number;
  z: number;
}

/**
 * Shared empty path.
 *
 * One frozen instance rather than a fresh `[]` per idle unit: `step` shallow-clones the
 * unit array every tick, and an idle match should allocate nothing at all.
 */
export const EMPTY_PATH: readonly PathPoint[] = Object.freeze([]);

/** Unit kinds, as small integers so the checksum needs no string hashing. */
export const UnitKind = {
  Settlers: 0,
} as const;

export type UnitKindId = (typeof UnitKind)[keyof typeof UnitKind];

export interface Unit {
  /** Dense and ascending; never reused, so a stale reference cannot alias a new unit. */
  id: number;
  /** Player slot. */
  owner: number;
  kind: UnitKindId;
  /** Continuous world metres (ADR 0008) — the raster classifies terrain, not position. */
  x: number;
  z: number;
  /** Waypoints still AHEAD of the unit. `EMPTY_PATH` when idle. */
  path: readonly PathPoint[];
  /** Index into `path` of the waypoint currently being walked toward. */
  pathSeg: number;
}

/** Who is driving a slot. The hook an AI takeover would use, hence it is state. */
export const Control = {
  Human: 0,
  Away: 1,
} as const;

export type ControlId = (typeof Control)[keyof typeof Control];

export interface PlayerState {
  slot: number;
  control: ControlId;
  /** Settlements founded, capped so the command cannot be spammed into unbounded work. */
  padCount: number;
  /**
   * Everything this player has ever seen. Monotone, and the one part of fog that IS state.
   *
   * It has to be: path-dependent over the whole match, so a peer joining at tick 40 000 cannot
   * recompute it without replaying every tick. Current visibility, by contrast, is a pure function
   * of positions already in the checksum and is deliberately kept out (invariant 5).
   */
  explored: ExploredMask;
  /**
   * Tick at which this player last STARTED a pause, for the cooldown.
   *
   * Anchored on starting rather than on ending, so pausing blocks the pauser for a fixed
   * window regardless of how long the pause ran — otherwise a player could pause, resume
   * immediately, and pause again.
   *
   * Initialised to `-PAUSE_COOLDOWN_TICKS` so the first pause of a match is allowed at
   * tick 0. A sentinel like `-Infinity` would not survive the checksum's integer
   * quantization, and `0` would forbid pausing for the first minute.
   */
  lastPauseTick: number;
}

/**
 * An active pause.
 *
 * Ticks keep flowing while this is set — see `step`. That is the load-bearing decision:
 * the relay knows nothing about pausing and keeps broadcasting at 20 Hz, which is the
 * only reason a `resumeMatch` command can still reach every peer. Genuinely stopping the
 * tick stream would need an out-of-band resume channel and would bring back the
 * predecessor's anchor-shifting.
 */
export interface PauseState {
  /** Slot that started it. */
  by: number;
  /** Tick it started on, for the free-resume window. */
  sinceTick: number;
}

export const Phase = {
  Play: 0,
  Ended: 1,
} as const;

export type PhaseId = (typeof Phase)[keyof typeof Phase];

export interface GameState {
  tick: number;
  /** The only RNG root. No stream state is ever stored. */
  seed: number;
  phase: PhaseId;
  /** Null when running. */
  pause: PauseState | null;
  /** Ascending by slot. */
  players: PlayerState[];
  /** Ascending by id — the order commands and the checksum both rely on. */
  units: Unit[];
  /**
   * Settlements, in the order they were founded.
   *
   * The ONLY runtime change to terrain elevation (ADR 0010). Every field is quantized to
   * 0.25 m by `makeBuildPad` precisely so pads can live here and feed the checksum — this is
   * the first caller of a module written for exactly this purpose.
   */
  settlements: Settlement[];
  nextUnitId: number;
  nextSettlementId: number;
}

/**
 * A founded settlement: a levelled pad plus who owns it.
 *
 * The pad and the ownership are stored together rather than in parallel arrays, so a
 * settlement cannot end up with someone else's pad after a snapshot round trip.
 */
export interface Settlement {
  id: number;
  owner: number;
  pad: BuildPad;
}

/** Per-kind movement and vision stats. Code constants, never host-tunable. */
export interface UnitStats {
  /** Metres per second. */
  speed: number;
  /** Metres a unit's own footprint occupies, for separation. */
  radius: number;
  /** Sight radius in metres. */
  sight: number;
}

/**
 * Rules the simulation reads.
 *
 * Everything here is a CODE constant, deliberately not carried in a lobby message.
 * If a host could tune what `step` reads, two peers could step with different rules and
 * the desync would look like a bug in the sim rather than in the config path.
 */
export interface GameConfig {
  tickRate: number;
  stats: Record<UnitKindId, UnitStats>;
  /**
   * Ignore terrain when computing vision.
   *
   * The one exception to "nothing here is host-tunable", and it is safe for a specific reason:
   * current visibility is not state and never enters the checksum, so two peers computing it
   * differently cannot desync — they would merely SEE differently, which is a bug but not a
   * divergence. Kept as a config flag so a low-end machine could fall back without a
   * `SIM_VERSION` bump.
   */
  flatVision?: boolean;
}
