/**
 * The on-disk shape of a saved match.
 *
 * A file the server wrote last week is a trust boundary just like a socket frame: the process that
 * wrote it had a different version, and the bytes may have been edited. So it is Zod-validated on the
 * way in, and the snapshot reuses `SnapshotSchema` — the very same schema the wire uses — rather than
 * a second, drifting copy.
 *
 * `PERSIST_FORMAT_VERSION` is separate from `SIM_VERSION` on purpose (ADR 0012). This number changes
 * when the FILE's envelope changes; `simVersion` inside `config` records which rules produced the
 * snapshot, and a mismatch there retires the match rather than the file format.
 */

import {
  LobbyCodeSchema,
  MatchConfigSchema,
  PlayerColorSchema,
  SnapshotSchema,
  LOBBY_LIMITS,
} from "@blico/shared";
import { z } from "zod";

export const PERSIST_FORMAT_VERSION = 1;

/** Tokens are 24 random bytes in base64url — 32 characters, no padding. */
const TokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{32}$/, "token: expected 32 base64url characters");

export const StoredSeatSchema = z.object({
  slot: z
    .number()
    .int()
    .min(0)
    .max(LOBBY_LIMITS.maxPlayers - 1),
  name: z.string().min(1).max(LOBBY_LIMITS.nameMaxLen),
  color: PlayerColorSchema,
  spawnIndex: z
    .number()
    .int()
    .min(0)
    .max(LOBBY_LIMITS.maxPlayers - 1),
  token: TokenSchema,
  deviceId: z.string().max(64).nullable(),
  awaySinceTick: z.number().int().min(0),
});

export const StoredMatchSchema = z.object({
  v: z.literal(PERSIST_FORMAT_VERSION),
  code: LobbyCodeSchema,
  config: MatchConfigSchema,
  /** Wall clock, only ever used by the retention sweep — never by the simulation. */
  savedAtMs: z.number().int().min(0),
  seats: z.array(StoredSeatSchema).min(1).max(LOBBY_LIMITS.maxPlayers),
  snapshot: SnapshotSchema,
});

export type StoredMatch = z.infer<typeof StoredMatchSchema>;
