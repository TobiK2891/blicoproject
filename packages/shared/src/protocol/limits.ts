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
