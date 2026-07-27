/**
 * Lobby and match-start payloads.
 *
 * A `MapRef` carries a content hash, never map bytes. The predecessor inlined the whole map into
 * every match file: 5.2 MB, of which >99.9 % was map data, written to disk every ten seconds and
 * shipped three times per match — which is what forced its 64 MB WebSocket payload cap. Here a
 * rematch on the same map transfers nothing at all.
 */

import { z } from "zod";
import { LobbyCodeSchema, MapRefSchema, PlayerColorSchema, LOBBY_LIMITS } from "./ids";
import { DEFAULT_INPUT_DELAY, TICK_HZ } from "./limits";

export const LobbyPlayerSchema = z.object({
  /** Stable within the lobby; becomes the simulation slot at start. */
  joinOrder: z.number().int().nonnegative(),
  name: z.string().min(1).max(LOBBY_LIMITS.nameMaxLen),
  /**
   * Never null once joined.
   *
   * The predecessor left it null and then blocked `setReady` on having a colour — a dead end every
   * new player walked into. The server assigns the first free colour on join instead.
   */
  color: PlayerColorSchema,
  ready: z.boolean(),
  /** Whether this player holds the map bytes. `startGame` blocks on all of them. */
  mapReady: z.boolean(),
  connected: z.boolean(),
  isHost: z.boolean(),
});

export type LobbyPlayer = z.infer<typeof LobbyPlayerSchema>;

export const LobbySnapshotSchema = z.object({
  code: LobbyCodeSchema,
  name: z.string().min(1).max(LOBBY_LIMITS.lobbyNameMaxLen),
  maxPlayers: z.number().int().min(LOBBY_LIMITS.minPlayers).max(LOBBY_LIMITS.maxPlayers),
  map: MapRefSchema.nullable(),
  /** How many start positions the map has — the real ceiling on player count. */
  spawnCount: z.number().int().nonnegative(),
  players: z.array(LobbyPlayerSchema).max(LOBBY_LIMITS.maxPlayers),
  /** Your own `joinOrder`, so a client need not match on name. */
  you: z.number().int().nonnegative(),
});

export type LobbySnapshot = z.infer<typeof LobbySnapshotSchema>;

export const LobbyListEntrySchema = z.object({
  code: LobbyCodeSchema,
  name: z.string(),
  players: z.number().int().nonnegative(),
  maxPlayers: z.number().int().positive(),
  mapName: z.string(),
});

export type LobbyListEntry = z.infer<typeof LobbyListEntrySchema>;

/**
 * Everything fixed for the life of a match.
 *
 * Nothing here reaches `step()`. Every value the simulation reads is a code constant, because a
 * rule a host can set is a way for two peers to run different rules — and the resulting desync
 * would look like a bug in the simulation rather than in the config path that caused it. `tickHz`
 * and `inputDelayTicks` are transport pacing, not rules.
 */
export const MatchConfigSchema = z.object({
  tickHz: z.literal(TICK_HZ),
  inputDelayTicks: z.number().int().min(1).max(32).default(DEFAULT_INPUT_DELAY),
  seed: z.number().int().min(0).max(0xffffffff),
  simVersion: z.number().int().positive(),
  map: MapRefSchema,
});

export type MatchConfig = z.infer<typeof MatchConfigSchema>;

export const MatchPlayerSchema = z.object({
  slot: z.number().int().nonnegative(),
  name: z.string(),
  color: PlayerColorSchema,
  /**
   * Index into the bake's spawn list.
   *
   * Decided once by the lobby and written here rather than derived in `createInitialState`, so the
   * assignment is auditable in the start message and two peers cannot disagree about who starts
   * where even if one mis-orders its player list.
   */
  spawnIndex: z.number().int().nonnegative(),
});

export type MatchPlayer = z.infer<typeof MatchPlayerSchema>;

export const MyGameEntrySchema = z.object({
  code: LobbyCodeSchema,
  mapName: z.string(),
  slot: z.number().int().nonnegative(),
  tick: z.number().int().nonnegative(),
  players: z.number().int().nonnegative(),
  ended: z.boolean(),
});

export type MyGameEntry = z.infer<typeof MyGameEntrySchema>;
