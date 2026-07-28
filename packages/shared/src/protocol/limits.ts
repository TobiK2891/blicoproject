/**
 * Every protocol limit, in ONE place.
 *
 * This file exists because of a recorded defect. The predecessor had a per-tick command cap in its
 * schema and never wired it to the protocol or the server, so `submitCommands.commands` was
 * effectively unbounded — one client could schedule arbitrary work for everyone. The cap existing
 * somewhere was not the same as the cap being enforced.
 *
 * So the Zod schemas, the server's belt-and-braces checks and the client's own guards all import
 * from here. A limit that lives in two places is a limit that will disagree with itself.
 */

/** Simulation ticks per second (ADR 0004). */
export const TICK_HZ = 20;

/** Ticks of input delay a match starts with. */
export const DEFAULT_INPUT_DELAY = 3;

/** Largest input delay the adaptive scheme will climb to. */
export const MAX_INPUT_DELAY = 10;

/**
 * How far ahead of the next unbroadcast tick a client may submit.
 *
 * Without this the server's pending map grows without bound from a client submitting for tick 10⁹ —
 * which the predecessor's relay had no guard against at all.
 */
export const MAX_LEAD_TICKS = MAX_INPUT_DELAY + 2;

/** Commands one client may submit for one tick. */
export const MAX_COMMANDS_PER_TICK = 16;

/** Units one command may address. */
export const MAX_SELECTION = 64;

/* ------------------------------------------------------------------ settlement bounds
 *
 * These bound the SNAPSHOT, which is the one message that carries a whole game state — so every one
 * of them stands between a corrupt payload and an unbounded allocation on a rejoining client.
 *
 * They live here rather than in `sim/config.ts` for the reason this file exists: a bound that lives
 * in two places will eventually disagree with itself. `sim/config.ts` imports the ones that are also
 * game rules, exactly as `commands/validate.ts` already imports `MAX_SELECTION`.
 */

/** Buildings one settlement may hold. */
export const MAX_BUILDINGS_PER_SETTLEMENT = 40;

/** Settlements one match may hold, across every player. */
export const MAX_SETTLEMENTS_PER_MATCH = 128;

/** Families one match may hold. */
export const MAX_FAMILIES_PER_MATCH = 1024;

/**
 * Slots a building's stock array may have on the wire.
 *
 * Deliberately looser than the number of goods that exist. A wire bound only has to stop an
 * unbounded allocation, and decoupling it means adding a fifth good is a gameplay change rather than
 * a protocol change. `protocol.test.ts` asserts it still covers `GOOD_COUNT`.
 */
export const GOOD_SLOTS = 8;

/** Units of one good a single building may hold on the wire. */
export const MAX_STOCK_PER_BUILDING = 4096;

/* ------------------------------------------------------------------ zone bounds */

/**
 * Cells one zone may hold.
 *
 * A zone cannot leave its settlement's `ZONE_RADIUS`, and at 8 m zone cells that disc is ~3 070 cells —
 * so this is the geometric ceiling with headroom, not a policy. Stated as its own number anyway,
 * because the schema has to bound the array before anything has told it what a settlement's radius is.
 *
 * Quadrupled when zone cells were subdivided from the 16 m nav grid to 8 m: the same ground, four
 * times the cells. If the subdivision ever changes again, this is the number that has to move with it.
 */
export const MAX_ZONE_CELLS = 4096;

/**
 * Cells in the whole match that may hold a planted tree.
 *
 * One per cell, and a forester plants one per work cycle — about forty an hour — so this is not a limit a
 * player can reach by playing: sixteen settlements with a forester each would need days. It is here because
 * `state.planted` crosses a trust boundary and drives an allocation on the way in, which is the same reason
 * every other array on the wire is bounded.
 *
 * Sized as the cells of one full zone times the zone cap, which is the most ground that could ever be
 * planted at once.
 */
export const MAX_PLANTED_CELLS = MAX_ZONE_CELLS * 16;

/**
 * Trees the match may have felled, and the highest packed tree key.
 *
 * A lumberjack takes one per work cycle — about forty an hour — so sixteen of them going for a full day is
 * ~15 000. The bound is generous against that and, like every other array on the wire, exists because the
 * value drives an allocation before the simulation has seen it.
 *
 * The key bound follows `TREE_SLOTS` in `sim/zones/trees.ts` and the largest chunk grid the bake format
 * allows: 1 024 chunks × 4 096 slots. Stated as arithmetic rather than a literal so the two cannot drift
 * without this line becoming visibly wrong.
 */
export const MAX_FELLED_TREES = 65_536;
export const MAX_TREE_KEY = 1024 * 4096;

/**
 * Cells one farmer works, and therefore the size of a field's PARCEL.
 *
 * A game rule and a wire bound at once, which is why it lives here rather than in `sim/config.ts`: the
 * length of a field's `ripeAt` array is a function of it, and a divisor that disagreed with the bound it
 * derives would be exactly the split this file exists to prevent.
 *
 * The parcel count is `max(1, floor(cells / this))` and the LAST parcel absorbs the remainder — see
 * `sim/zones/parcels.ts` for why a floor rather than a ceiling, which is the whole of the design.
 */
export const PARCEL_CELLS = 50;

/**
 * Parcels one field may hold.
 *
 * `floor(MAX_ZONE_CELLS / PARCEL_CELLS)` is 81, so this is that with headroom. Stated as arithmetic so
 * it cannot drift from either input, and generous because a hostile payload's array length is bounded
 * here and reconciled against the cell count afterwards — `fromSnapshot` runs it through `fitParcels`
 * rather than trusting it, which is what stops 96 parcels being claimed for a 3-cell zone.
 */
export const MAX_PARCELS_PER_ZONE = 96;

/** Zones one settlement may hold, across every kind. */
export const MAX_ZONES_PER_SETTLEMENT = 12;

/** Zones one match may hold, for the snapshot's bound. */
export const MAX_ZONES_PER_MATCH = MAX_ZONES_PER_SETTLEMENT * 16;

/**
 * Rectangles one `paintZone` may carry.
 *
 * A brush stroke is coalesced into rectangles and sent as ONE command on pointer-up, so this bounds a
 * stroke rather than a click. A full-radius disc at 8 m cells is ~62 rows, and a ragged freehand stroke
 * can be worse, so 160 leaves real headroom — the client splits into several commands rather than
 * truncating if it ever exceeds this, which is what keeps the bound from being a surprise refusal.
 */
export const MAX_ZONE_RECTS_PER_COMMAND = 160;

/**
 * Cells along one edge of a single painted rectangle.
 *
 * Bounds the WORK a rect can ask for before the cells are even enumerated: without it, one rect
 * claiming a 100 000-cell edge would be rejected only after the validator had tried to expand it.
 */
export const MAX_ZONE_RECT_EDGE = 128;

/**
 * Ticks any single timer in the snapshot may carry.
 *
 * Covers a build clock and a work cycle with room to spare, and it is what keeps a hostile
 * `phaseTicks` from parking a family for a simulated century.
 */
export const MAX_TIMER_TICKS = 20_000;

/**
 * Milliseconds after the FIRST submission for a tick before it is broadcast regardless.
 *
 * Five ticks. The deadline anchors on the first arrival rather than an absolute schedule, so a
 * uniformly slow match never trips it — only a peer that is slow relative to its peers does.
 */
export const SUBMIT_GRACE_MS = 250;

/** Consecutive deadline-forced ticks after which a silent peer is marked away. */
export const SILENT_TICKS_TO_AWAY = TICK_HZ * 5;

/** Ticks between checksum exchanges. */
export const CHECKSUM_EVERY = 100;

/** Largest bake the server will accept, in bytes. A 1025² map is ~2 MB uncompressed. */
export const MAX_BAKE_BYTES = 4 * 1024 * 1024;

/**
 * Inbound WebSocket payload cap.
 *
 * 64 KiB, down from the predecessor's 64 MB — because no inbound frame carries bulk data any more.
 * Maps travel over HTTP by content hash, so the largest thing a client can send is a command batch.
 */
export const MAX_WS_PAYLOAD = 64 * 1024;

/** Submissions per second per connection before the excess is dropped. */
export const MAX_SUBMITS_PER_SECOND = TICK_HZ * 2;

/** Chat messages per ten seconds per connection. */
export const MAX_CHATS_PER_10S = 8;

/** Longest chat message. */
export const MAX_CHAT_LEN = 240;

/** Milliseconds of silence before the server pings a connection. */
export const HEARTBEAT_MS = 15_000;

/** Milliseconds without a pong before the socket is closed. */
export const HEARTBEAT_TIMEOUT_MS = 40_000;

/** Ticks between persisted snapshots. */
export const PERSIST_EVERY_TICKS = 200;

/**
 * How long an ended or abandoned match stays on disk.
 *
 * Seats are never given up — a player can always come back — so the only thing that removes a match
 * is this retention sweep. Bakes are reference-counted against live lobbies and stored matches and
 * collected on the same schedule.
 */
export const MATCH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
