/**
 * Identifiers shared by client and server: lobby codes, player colours, limits.
 *
 * Ported from the predecessor unchanged — this part was already clean and
 * game-agnostic. The lobby alphabet excludes `0 O 1 I L` because players read
 * codes aloud and type them from memory.
 */

import { z } from "zod";

/** 31 unambiguous characters. Excludes 0/O and 1/I/L. */
export const LOBBY_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const LOBBY_CODE_LENGTH = 5;

export const LobbyCodeSchema = z.string().regex(/^[A-HJKMNP-Z2-9]{5}$/);

export const COLOR_PALETTE = [
  "blue",
  "red",
  "green",
  "gold",
  "purple",
  "cyan",
  "orange",
  "magenta",
] as const;

export type PlayerColor = (typeof COLOR_PALETTE)[number];

export const PlayerColorSchema = z.enum(COLOR_PALETTE);

export const LOBBY_LIMITS = {
  minPlayers: 2,
  /** Hard ceiling: one distinguishable colour per player. */
  maxPlayers: COLOR_PALETTE.length,
  nameMaxLen: 32,
  lobbyNameMaxLen: 48,
} as const;

/**
 * How a match refers to its map. The map itself is NEVER inlined: a match
 * carries the bake's content hash, and a peer that already holds those bytes
 * transfers nothing. This is the single structural fix for the predecessor's
 * 5.2 MB match files, which were >99.9 % inlined map data shipped three times
 * per match (ADR 0005).
 */
export const MapRefSchema = z.object({
  /** Lowercase hex SHA-256 of the bake's canonical bytes. */
  bakeHash: z.string().regex(/^[0-9a-f]{64}$/),
  name: z.string().min(1).max(64),
  /** Heightfield vertices per axis — lets a client size its cache entry upfront. */
  size: z.number().int().positive(),
});

export type MapRef = z.infer<typeof MapRefSchema>;
