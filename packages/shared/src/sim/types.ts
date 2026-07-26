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
  /** Ascending by slot. */
  players: PlayerState[];
  /** Ascending by id — the order commands and the checksum both rely on. */
  units: Unit[];
  nextUnitId: number;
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
}
