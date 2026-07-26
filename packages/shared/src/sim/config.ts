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

/** Maximum path queries per TICK, match-wide. */
export const PATH_QUERIES_PER_TICK = 16;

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
