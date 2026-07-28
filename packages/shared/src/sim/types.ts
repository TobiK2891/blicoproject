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
import type { BuildingKindId } from "./econ/buildings";
import type { GoodId, JobId } from "./econ/goods";
import type { ZoneKindId } from "./zones/types";
import type { CARRYING_NONE, StallId, WorkPhaseId } from "./jobs/types";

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
  /** The party of five families that founds a settlement, and is consumed doing it. */
  Settlers: 0,
  /**
   * One person, twice as fast, who reveals ground and can do nothing else.
   *
   * The kind is what withholds founding: `foundSettlement` asks for `Settlers` by name rather than
   * for "a unit", so an explorer cannot found and the refusal is a rule rather than an omission.
   */
  Explorer: 1,
} as const;

export type UnitKindId = (typeof UnitKind)[keyof typeof UnitKind];

export const UNIT_KIND_COUNT = 2;

/** Stable order for UI lists and i18n keys (`match.unit.<key>`). */
export const UNIT_KEYS = ["settlers", "explorer"] as const;

export type UnitKey = (typeof UNIT_KEYS)[number];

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
  /**
   * Ticks the WORLD has lived: incremented once per tick that was not paused.
   *
   * `tick` cannot serve, and the reason is structural. `step` increments it before the pause guard, because
   * tick numbers have to stay aligned across peers even while nothing is moving — that is what lets a
   * `resumeMatch` command reach everybody. So anything that measures "how long since" against `tick` keeps
   * running through a pause, and three things did: a sapling matured, a family got hungry, and (had this
   * been a countdown) a field would have ripened.
   *
   * Every elapsed-time comparison in the simulation therefore reads THIS — `Zone.ripeAt`, `plantedTick`,
   * `fedTick`. The one exception is `PlayerState.lastPauseTick`, which measures real elapsed time on
   * purpose: on a clock that stops while paused, a player could pause, wait out the cooldown, and pause
   * again for free.
   */
  grownTicks: number;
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
  /** Ascending by id. Every good in the match lives in one of these. */
  buildings: Building[];
  /** Ascending by id. */
  families: Family[];
  /** Ascending by id. Brushed work areas — see `Zone`. */
  zones: Zone[];
  /**
   * Zone cells holding a planted tree, ascending and unique.
   *
   * The one thing about individual trees that IS stored, and it has to be: where a forester has been is
   * path-dependent over the whole match, exactly like `explored`. What stays derived is every sapling's
   * position, rotation and size, which are pure functions of `(seed, cell)`.
   *
   * A cell rather than a zone id is what makes wood renewable: the trees belong to the LAND, so they
   * survive their nursery being erased and a felling zone painted over the same ground can take them.
   * See `zones/planting.ts` for the design this replaced and why it could not close that loop.
   */
  planted: number[];
  /**
   * The tick each planted tree went into the ground, index-aligned with `planted`.
   *
   * Two arrays rather than one array of pairs, because `planted` is a SORTED CELL LIST and everything
   * built on it depends on that — the RLE in the snapshot, the set memoisation, `plantedOn`. A pair list
   * would have had to keep the same order anyway and would have re-sorted on every read.
   *
   * The index alignment is the invariant, and `planting.ts` owns both arrays for exactly that reason:
   * `plantCell` and `unplantCell` write them together, so no caller can move one without the other. A
   * drift would not crash — it would age the wrong tree, and the symptom would be a sapling that could
   * be felled beside a grown tree that could not.
   *
   * A tick rather than a countdown: written once when the tree is planted and never touched again, where
   * a countdown would be a per-tick write over every tree in the match and would replace the array every
   * tick, defeating the array-identity caches that make the derived sets cheap.
   */
  plantedTick: number[];
  /**
   * Natural trees that have been cut down, as packed `(chunkKey, index)` keys, ascending and unique.
   *
   * The counterpart to `planted`: one is trees added to the world, the other trees taken out of it, and
   * both are sets of things rather than counters. A felling zone used to keep `count` and "the first n in
   * canonical order are gone" — which worked and had two prices. It made the FELLING ORDER load-bearing,
   * so choosing a sensible order (nearest the store) would have made building a store move existing
   * stumps; and extending a zone could resurrect trees, because new cells may hold trees earlier in the
   * order. Storing the trees themselves removes both.
   *
   * Not derivable — which tree a lumberjack took is path-dependent over the whole match, the same argument
   * `explored` and `planted` make.
   */
  felled: number[];
  nextUnitId: number;
  nextSettlementId: number;
  nextBuildingId: number;
  nextFamilyId: number;
  nextZoneId: number;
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
  /** Building id of its core — the Camp, and after the upgrade the Centre. */
  coreId: number;
}

/**
 * A placed structure.
 *
 * ## It never changes the terrain
 *
 * A settlement's own pad is still the only runtime elevation change (ADR 0010). A building takes
 * the ground as it finds it, and the foundation state's plinth is extended down to the footprint's
 * lowest corner to cover the gap. That is a deliberate trade: a settlement spans a 500 m radius,
 * every pad change relabels the whole coarse search graph, and one pad per building would put
 * dozens of them into `terrainHeightAt` — which is O(pads) and is sampled per scatter instance.
 *
 * ## Rotation cannot affect a rule
 *
 * `rot` is one of 24 fifteen-degree steps, and no rule reads it: every check uses the circle that
 * encloses the footprint (see `econ/buildings.ts`). So the simulation needs no trigonometry, which
 * invariant 4 forbids it anyway, and the renderer is the only thing that turns the number into an
 * angle. It is state purely so two peers draw the same street.
 */
export interface Building {
  id: number;
  owner: number;
  settlementId: number;
  kind: BuildingKindId;
  /** Quantized to `PAD_STEP`, so the checksum hashes exact integers as pads already do. */
  x: number;
  z: number;
  /** Orientation index, 0..23. Render-only by construction. */
  rot: number;
  /** 1 once construction has finished. A building does its job only when built. */
  built: 0 | 1;
  /**
   * Loads of wood still to be carried to the site.
   *
   * The wood itself was already taken out of storage when the site was placed, so this counts
   * TRIPS, not debt — it cannot be double-spent and it cannot evaporate when a lumberjack empties
   * the shed it came from. Progress does not begin until it reaches zero.
   */
  owed: number;
  /** Where the reserved wood was taken from, so the hauler has somewhere to walk from. */
  sourceId: number;
  /** Build ticks accrued once `owed` is zero. Reaches `BUILD_TICKS` at completion. */
  progress: number;
  /** One count per good id, length `GOOD_COUNT`. THE only place goods live. */
  stock: number[];
}

/**
 * A family: the unit of population, and the thing that does work.
 *
 * A family is NOT a `Unit`. An employed one is a record on its workplace with a phase timer, and
 * its figure is an animation the renderer walks along a route it re-derives — so families cast no
 * vision, cannot be clicked, and add no pathfinding to a tick. The only real unit in the game is
 * the settler party, which is fifteen figures and one `Unit`.
 *
 * In this scope a family lives somewhere and can be sent to haul wood to a building site. Jobs,
 * zones and upkeep arrive next, and will add fields here.
 */
export interface Family {
  id: number;
  owner: number;
  settlementId: number;
  /** Building id of its living quarters. The Camp counts as quarters until it is upgraded. */
  homeId: number;
  /** Construction site this family is hauling to and building, or 0 when it has nothing to do. */
  siteId: number;
  /** Where it is in the haul-and-build cycle. See `BuildPhase`. */
  phase: BuildPhaseId;
  /** Ticks remaining in the current phase. */
  phaseTicks: number;
  /**
   * The job it has been given, or `JobKind.None`.
   *
   * Mutually exclusive with `siteId`: a family either builds or works, and the command layer refuses
   * to give a job to a family standing at a site. Hauling is itself a job — `JobKind.Builder` — and
   * has its own phase machine because its cycle is genuinely a different shape (see `jobs/types.ts`).
   */
  job: JobId;
  /**
   * Zone it works, or 0 for the jobs that need no ground.
   *
   * Stored rather than derived from `(settlementId, job)`, because a settlement may hold several zones
   * of one kind and two lumberjacks may be working different woods. That is the whole reason zones
   * have ids.
   */
  zoneId: number;
  /**
   * Where the current load is going. Chosen per cycle, for every job that carries anything.
   *
   * It used to mean both this AND "the shed a transporter empties", which cannot work: the moment a
   * transporter's destination was written here, the next cycle read it as the shed to empty. So the fixed
   * half moved to `sourceId` and this is one thing again — the answer to "where is this family taking
   * what it is holding".
   */
  targetId: number;
  /**
   * The building this job is ABOUT, fixed at assignment. Zero when the player made no choice.
   *
   * Three meanings, one per job family, and they do not overlap because a family has exactly one job:
   *
   * - **Transporter** — the shed it empties. Its origin is a player's choice where every other job's
   *   origin is its zone, which is the reason this field exists at all.
   * - **Baker** — the bakery it works in.
   * - **A producing zone job** — the store its output should go to, or 0 for "the nearest that will take
   *   it", which is what every family starts with. A preference rather than a rule: if the chosen store
   *   fills up or is demolished, `storeForJob` falls through to the nearest with room rather than stalling
   *   a worker over a decision made ten minutes ago (ADR 0035).
   *
   * Distinct from `targetId`, which is rewritten every cycle. Sharing one field for both was a real defect
   * once: the moment a transporter's destination was written into it, the next cycle read it as the shed to
   * empty.
   */
  sourceId: number;
  /**
   * Good being carried right now, or `CARRYING_NONE`.
   *
   * The sentinel is -1 rather than 0, because `Good.Wood` IS 0 — see `CARRYING_NONE`.
   */
  carrying: GoodId | typeof CARRYING_NONE;
  /**
   * ZONE cell this family works, chosen once at assignment — 8 m, not the 16 m navigation cell.
   *
   * Spelled out because reading it on the nav grid puts the worker at a quarter of its true distance from
   * its store: a wrong number rather than a crash, so nothing reports it. `step/jobs/where.ts` exists for
   * that trap alone (invariant 15).
   */
  workCell: number;
  /**
   * Ticks one leg of the cycle takes.
   *
   * From ONE `findPath` at assignment — the only pathfinding this whole phase adds. Stored because
   * re-deriving it per tick would be a path query per family per tick, which is exactly what not
   * making families units was meant to avoid.
   */
  travelTicks: number;
  /** Where it is in the work cycle. See `WorkPhase`. */
  workPhase: WorkPhaseId;
  /** Ticks remaining in the current work phase. */
  workTicks: number;
  /** Why it is not working, or `Stall.None`. */
  stall: StallId;
  /**
   * Tick this family last ate.
   *
   * Upkeep is anchored per family rather than run for a whole settlement on one clock, so a family bought
   * at tick 40 000 is fed on its own schedule — twenty families then eat spread across ten minutes
   * instead of emptying the granary all at once, and the staggering costs nothing because it falls out of
   * when each family was created.
   *
   * Whether a family is HUNGRY is not stored: it is `tick - fedTick >= FOOD_INTERVAL_TICKS`, a pure
   * function of two integers already here (invariant 5).
   */
  fedTick: number;
}

/**
 * A brushed work area: where a job is allowed to work.
 *
 * ## Cells, not a shape
 *
 * A zone is a set of 8 m ZONE cell indices — half a navigation cell, see `zones/grid.ts` — ascending and
 * unique. Painting is free-form, so a wood can follow the shape of the wood. The snapshot run-length
 * encodes the set exactly as `explored` does, and for the same reason: a brushed area is long runs of
 * consecutive cells.
 *
 * A cell belongs to at most one LAND USE, and may additionally carry the planting layer — a nursery over a
 * wood is the arrangement that exists for (`mayShare`, ADR 0030). Both layers are enforced by the command
 * layer against a derived owner map (`zones/overlap.ts`) rather than stored.
 *
 * ## Which trees it has taken is not its business
 *
 * It used to be: a `count` per zone, with the trees gone being the first `count` in canonical order. That
 * made the ORDER load-bearing, so building a nearer store would have moved existing stumps and extending a
 * wood could resurrect a felled tree. Both are gone — `state.felled` and `state.planted` name the trees
 * themselves (ADR 0028) — and so is `count`.
 */
export interface Zone {
  /** Dense and ascending, never reused. Starts at 1, so 0 means "no zone" in the derived map. */
  id: number;
  owner: number;
  settlementId: number;
  kind: ZoneKindId;
  /** Zone cell indices, ascending and unique. */
  cells: readonly number[];
  /**
   * When each PARCEL of a field comes ripe, on the world clock; `0` is bare earth.
   *
   * Agriculture only — every other kind carries the shared frozen `NO_PARCELS`. Index-aligned with the
   * DERIVED parcel list: entry `p` covers `cells[p * PARCEL_CELLS …]`, the last one running to the end.
   * Only the array's CONTENT is state; its length is a function of `cells.length`, and `fitParcels` is what
   * re-establishes that whenever the cell count moves.
   *
   * Not derivable, and worth saying why given invariant 5: whether a parcel is sown depends on how many
   * times a farmer has been to it, which is a fact about the past rather than a function of the bake.
   *
   * A deadline rather than a countdown, for ADR 0033's reason: a countdown is a write per parcel per tick
   * and it replaces `state.zones` every tick, which is the array `zoneMapFor` compares by identity to
   * decide whether its owner map is stale. See `zones/parcels.ts` (ADR 0034).
   */
  ripeAt: readonly number[];
}

/**
 * A hauling family's cycle.
 *
 * `Building` is a phase rather than an absence of one, because a family is occupied for the whole
 * minute a building takes to go up — it is at the site playing its working clip, and it is not
 * available to be counted as idle.
 */
export const BuildPhase = {
  /** Nothing to do. */
  Idle: 0,
  /** Walking to the store the wood was reserved from. */
  ToSource: 1,
  /** Loading. */
  Loading: 2,
  /** Carrying a load to the site. */
  ToSite: 3,
  /** Unloading. */
  Unloading: 4,
  /** All the wood is there; putting the building up. */
  Building: 5,
} as const;

export type BuildPhaseId = (typeof BuildPhase)[keyof typeof BuildPhase];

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
