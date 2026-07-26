/**
 * Simulation constants.
 *
 * Everything here is a CODE constant. None of it travels in a lobby message, because a
 * value `step` reads and a host can set is a way for two peers to run different rules —
 * and the resulting desync looks like a bug in the simulation rather than in the config
 * path that caused it. The tick rate is included for that reason: it is why there is no
 * host-tunable game speed.
 */

import { UnitKind, type GameConfig } from "./types";

/** Simulation ticks per second (ADR 0004). */
export const TICK_RATE = 20;

/** Metres a settler group walks per second. */
export const SETTLER_SPEED = 4;

/**
 * Footprint radius in metres, used for separation.
 *
 * Matches the placeholder's ~6 m visual footprint rather than a realistic human one:
 * separation that disagrees with what is drawn makes units look like they are pushing
 * each other from a distance.
 */
export const SETTLER_RADIUS = 6;

/**
 * Sight radius in metres.
 *
 * 384 m is 24 cells — ~9 % of the small map's edge, ~2.4 % of the large one's. Chosen so
 * exploring is a real activity without being tedious, and so height-aware vision has
 * enough cells to shadow with (a ridge is often narrower than a coarser grid would see).
 */
export const SETTLER_SIGHT = 384;

/**
 * Node expansions one path query may spend.
 *
 * Chosen from measurement, not from the graph's size. `sim/budget.test.ts` measures ~2.7 M
 * expansions per second, so 32 000 is about 12 ms — a quarter of a tick for the worst
 * imaginable single query.
 *
 * The first attempt made this a fraction of the node count (`nodes / 2`), which read as
 * principled and was not: on a large map that is 131 072 expansions and a measured 48.5 ms,
 * so ONE pathological order consumed an entire tick. What bounds the cost is expansions, and
 * expansions have nothing to do with how big the map is.
 */
export const PATH_BUDGET_PER_QUERY = 32_000;

/**
 * Total expansions all path queries in one tick may spend, match-wide.
 *
 * A per-query cap alone is not enough: eight players issuing two hard orders each in the same
 * tick would multiply it by sixteen. Bounding the TICK is what makes the worst case finite
 * regardless of how many commands arrive.
 */
export const PATH_EXPANSIONS_PER_TICK = 48_000;

/**
 * Minimum charged against the tick budget per query, however cheap it turns out.
 *
 * A query answered by the straight-line early-out reports zero expansions, but it is not
 * free: `lineClear` samples every 8 m, so a 16 km diagonal is ~2 800 walkability tests.
 * Charging a floor keeps a batch of nothing-but-early-outs bounded too.
 */
export const PATH_MIN_QUERY_CHARGE = 600;

/* ------------------------------------------------------------------ settlements */

/** Half-extent of a settlement's levelled pad, in metres. Two coarse path nodes across. */
export const SETTLEMENT_HALF_EXTENT = 32;

/** Metres over which the pad ramps into the surrounding slope. */
export const SETTLEMENT_BLEND = 16;

/** Minimum distance between two settlement centres, in metres. */
export const SETTLEMENT_MIN_SEPARATION = 96;

/** Settlements one player may found. */
export const MAX_SETTLEMENTS_PER_PLAYER = 8;

/**
 * Settlements that may be founded in a single tick, match-wide.
 *
 * One, because each founding rebuilds the whole coarse search graph — 5–10 ms on the largest
 * map. Eight players founding simultaneously would be eight rebuilds in one tick, and the
 * per-player cap alone does not prevent that.
 */
export const SETTLEMENTS_PER_TICK = 1;

/** Sight radius of a settlement, in metres. */
export const SETTLEMENT_SIGHT = 256;

/**
 * Pause cooldown per player, in ticks (60 s).
 *
 * A pause blocks its OWN starter for a minute, so nobody can pause repeatedly. Combined
 * with the free-resume window below, that is what makes pausing a game feature rather than
 * a weapon: the predecessor paused the whole match whenever anyone disconnected, which is
 * playable for two people and a liability for eight.
 */
export const PAUSE_COOLDOWN_TICKS = 60 * TICK_RATE;

/**
 * After this many ticks (30 s), ANY player may resume — not just the one who paused.
 *
 * The important half. Because resuming does not depend on the pauser, someone who pauses
 * and then leaves cannot freeze the match: thirty seconds later anybody lifts it. That is
 * the structural difference from "absence itself is the pause".
 */
export const PAUSE_FREE_RESUME_TICKS = 30 * TICK_RATE;

/**
 * Why this is per tick and not per command: the predecessor capped its A* budget per
 * QUERY only, so one tick could schedule unbounded search work. Even with a 16-command
 * cap, eight players × 16 commands is 128 searches in a single tick — each up to its own
 * full expansion budget. Bounding the tick is what makes the worst case finite.
 */

export const DEFAULT_GAME_CONFIG: GameConfig = {
  tickRate: TICK_RATE,
  stats: {
    [UnitKind.Settlers]: {
      speed: SETTLER_SPEED,
      radius: SETTLER_RADIUS,
      sight: SETTLER_SIGHT,
    },
  },
};
