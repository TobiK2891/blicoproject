/**
 * The wire protocol: one Zod discriminated union in each direction.
 *
 * Validated at exactly TWO places — `server/net/dispatch.ts` for C2S and `client/net/socket.ts` for
 * S2C — and nothing downstream of those re-parses or casts. That is the rule CLAUDE.md convention 6
 * states, and having precisely two call sites is what makes it checkable rather than aspirational.
 *
 * One JSON text frame per message, discriminator `t`. Bulk data never travels here: maps go over
 * HTTP by content hash, which is why the inbound payload cap can be 64 KiB instead of the
 * predecessor's 64 MB.
 */

import { z } from "zod";
import { LobbyCodeSchema, MapRefSchema, PlayerColorSchema, LOBBY_LIMITS } from "./ids";
import { HelloSchema, WelcomeSchema } from "./handshake";
import { CommandSchema } from "./commands";
import {
  LobbyListEntrySchema,
  LobbySnapshotSchema,
  MatchConfigSchema,
  MatchPlayerSchema,
  MyGameEntrySchema,
} from "./lobby";
import { SnapshotSchema } from "./snapshot";
import { MAX_CHAT_LEN, MAX_COMMANDS_PER_TICK } from "./limits";

const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const Hex8 = z.string().regex(/^[0-9a-f]{8}$/);

/* ------------------------------------------------------------------ client → server */

export const C2SSchema = z.discriminatedUnion("t", [
  HelloSchema,

  z.object({
    t: z.literal("createLobby"),
    name: z.string().min(1).max(LOBBY_LIMITS.lobbyNameMaxLen),
    maxPlayers: z.number().int().min(LOBBY_LIMITS.minPlayers).max(LOBBY_LIMITS.maxPlayers),
    /** A reference, never bytes. The server refuses a hash it does not hold. */
    map: MapRefSchema,
  }),
  z.object({ t: z.literal("joinByCode"), code: LobbyCodeSchema }),
  z.object({ t: z.literal("listLobbies") }),
  z.object({ t: z.literal("leaveLobby") }),
  z.object({ t: z.literal("setColor"), color: PlayerColorSchema }),
  z.object({ t: z.literal("setReady"), ready: z.boolean() }),
  /** "I hold those bytes." Distinct from `ready`, which is intent. */
  z.object({ t: z.literal("mapReady"), bakeHash: Hex64 }),
  z.object({ t: z.literal("startGame") }),

  /**
   * "My SimContext is built and agrees with yours."
   *
   * Worth more than comparing bake hashes: that proves two peers hold the same BYTES, this proves
   * they derived the same walkability from them — the one assumption ADR 0004 states and nothing
   * else tests. And a seat is not added to the must-submit set until it arrives, so a three-second
   * map download cannot force the relay onto its deadline path sixty times over.
   */
  z.object({
    t: z.literal("simReady"),
    contextHash: Hex8,
    fromTick: z.number().int().nonnegative(),
  }),

  z.object({
    t: z.literal("submitCommands"),
    forTick: z.number().int().nonnegative(),
    commands: z.array(CommandSchema).max(MAX_COMMANDS_PER_TICK),
  }),
  z.object({ t: z.literal("checksum"), tick: z.number().int().nonnegative(), hash: Hex8 }),
  z.object({ t: z.literal("requestResync") }),
  z.object({ t: z.literal("leaveMatch") }),

  z.object({
    t: z.literal("rejoinByCode"),
    code: LobbyCodeSchema,
    token: z.string().min(1).max(128),
  }),
  z.object({ t: z.literal("listMyGames") }),

  /** Relayed outside the lockstep. Never a command, so it cannot affect the simulation. */
  z.object({ t: z.literal("chat"), text: z.string().trim().min(1).max(MAX_CHAT_LEN) }),
  z.object({ t: z.literal("ping"), ts: z.number() }),
]);

export type C2S = z.infer<typeof C2SSchema>;

/* ------------------------------------------------------------------ server → client */

export const ErrorCodeSchema = z.enum([
  "bad-message",
  "not-in-lobby",
  "not-host",
  "already-in-lobby",
  "unknown-bake",
  "sim-mismatch",
  "map-format-mismatch",
  "too-many-players",
  "not-ready",
  "no-map",
  "rate-limited",
  "internal",
]);

export const S2CSchema = z.discriminatedUnion("t", [
  WelcomeSchema,
  z.object({
    t: z.literal("incompatible"),
    field: z.literal("transport"),
    server: z.object({ transport: z.number(), sim: z.number(), mapFormat: z.number() }),
    client: z.object({ transport: z.number(), sim: z.number(), mapFormat: z.number() }),
  }),

  z.object({ t: z.literal("lobbyCreated"), code: LobbyCodeSchema, snapshot: LobbySnapshotSchema }),
  z.object({ t: z.literal("lobbyList"), lobbies: z.array(LobbyListEntrySchema) }),
  z.object({ t: z.literal("lobbyState"), snapshot: LobbySnapshotSchema }),
  z.object({
    t: z.literal("lobbyClosed"),
    code: LobbyCodeSchema,
    reason: z.enum(["empty", "server-shutdown", "started"]),
  }),
  z.object({
    t: z.literal("joinError"),
    reason: z.enum(["not-found", "full", "in-game", "already-in-lobby", "bad-code"]),
  }),

  z.object({
    t: z.literal("gameStarting"),
    /**
     * The match's code — the lobby's own, which it keeps.
     *
     * Carried explicitly rather than left for the client to remember. The client clears its lobby
     * state on this message, so inferring the code from what it used to hold would make correctness
     * depend on the order two handlers happen to run in.
     */
    code: LobbyCodeSchema,
    config: MatchConfigSchema,
    players: z.array(MatchPlayerSchema),
    firstTick: z.literal(0),
    /** 192 bits, base64url. The only thing that authorises a rejoin. */
    resumeToken: z.string(),
    contextHash: Hex8,
    mySlot: z.number().int().nonnegative(),
  }),

  /**
   * One tick's authoritative batch.
   *
   * `perPlayer` is SPARSE — only slots with a non-empty batch appear, and both sides reconstruct the
   * full slot-ascending list from the roster. An idle tick is ~60 bytes instead of ~300, which is
   * 1.2 KB/s down per client rather than 6.
   */
  z.object({
    t: z.literal("tickCommands"),
    tick: z.number().int().nonnegative(),
    system: z.array(
      z.object({
        t: z.literal("setControl"),
        slot: z.number().int().nonnegative(),
        control: z.union([z.literal(0), z.literal(1)]),
      }),
    ),
    perPlayer: z.array(
      z.object({
        slot: z.number().int().nonnegative(),
        commands: z.array(CommandSchema).max(MAX_COMMANDS_PER_TICK),
      }),
    ),
  }),

  z.object({
    t: z.literal("inputDelay"),
    fromTick: z.number().int().nonnegative(),
    ticks: z.number().int().positive(),
  }),

  z.object({
    t: z.literal("resumeState"),
    code: LobbyCodeSchema,
    config: MatchConfigSchema,
    players: z.array(MatchPlayerSchema),
    snapshot: SnapshotSchema,
    tick: z.number().int().nonnegative(),
    mySlot: z.number().int().nonnegative(),
    awaySlots: z.array(z.number().int().nonnegative()),
    contextHash: Hex8,
  }),
  z.object({
    t: z.literal("rejoinError"),
    reason: z.enum(["not-found", "bad-token", "sim-mismatch", "context-mismatch"]),
  }),
  z.object({ t: z.literal("myGames"), games: z.array(MyGameEntrySchema) }),

  z.object({
    t: z.literal("playerAway"),
    slot: z.number().int().nonnegative(),
    sinceTick: z.number().int().nonnegative(),
    reason: z.enum(["disconnect", "silent"]),
  }),
  z.object({
    t: z.literal("playerBack"),
    slot: z.number().int().nonnegative(),
    atTick: z.number().int().nonnegative(),
  }),

  z.object({
    t: z.literal("desyncWarning"),
    tick: z.number().int().nonnegative(),
    server: Hex8,
    hashes: z.array(z.object({ slot: z.number().int().nonnegative(), hash: Hex8 })),
  }),
  z.object({
    t: z.literal("matchEnded"),
    reason: z.enum(["server-shutdown", "replaced", "sim-bump"]),
  }),

  z.object({
    t: z.literal("chat"),
    slot: z.number().int(),
    name: z.string(),
    text: z.string().max(MAX_CHAT_LEN),
  }),
  z.object({ t: z.literal("pong"), ts: z.number() }),
  z.object({ t: z.literal("error"), code: ErrorCodeSchema, message: z.string() }),
]);

export type S2C = z.infer<typeof S2CSchema>;

/** Narrow a message by its discriminator, for exhaustive handling without casts. */
export type C2SOf<T extends C2S["t"]> = Extract<C2S, { t: T }>;
export type S2COf<T extends S2C["t"]> = Extract<S2C, { t: T }>;
