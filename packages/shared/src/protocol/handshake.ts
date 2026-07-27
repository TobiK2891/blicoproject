/**
 * The handshake, and the three-depth version gate.
 *
 * This is the whole point of ADR 0012's split. The predecessor had one `PROTOCOL_VERSION` covering
 * wire format, simulation rules and map format together; it reached 20, and because almost every
 * bump was a gameplay tweak, 27 saved matches ended up unreadable. One number can only do one
 * thing: refuse everything.
 *
 * Three numbers can refuse at three depths:
 *
 * - **transport** mismatch closes the socket. There is nothing else to do — the frames are not
 *   mutually parseable, so no useful message could be exchanged anyway.
 * - **sim** mismatch leaves the socket OPEN and gates only the actions that would start or resume a
 *   simulation. So an out-of-date client still lists its saved games and renders a real "update
 *   required" screen, instead of a dead connection with no explanation.
 * - **mapFormat** mismatch gates the bake routes alone. A client that can still play existing
 *   matches is not locked out because it cannot read a NEW map format.
 */

import { z } from "zod";
import { LOBBY_LIMITS } from "./ids";
import {
  MAX_BAKE_BYTES,
  MAX_COMMANDS_PER_TICK,
  MAX_SELECTION,
  TICK_HZ,
} from "./limits";

export const HelloSchema = z.object({
  t: z.literal("hello"),
  transport: z.number().int().nonnegative(),
  sim: z.number().int().nonnegative(),
  mapFormat: z.number().int().nonnegative(),
  name: z.string().min(1).max(LOBBY_LIMITS.nameMaxLen),
  /** Scopes the "my games" listing only. It never authorises anything — the resume token does. */
  deviceId: z.string().uuid().optional(),
});

export const LimitsSchema = z.object({
  maxCommandsPerTick: z.literal(MAX_COMMANDS_PER_TICK),
  maxSelection: z.literal(MAX_SELECTION),
  maxBakeBytes: z.literal(MAX_BAKE_BYTES),
});

export const WelcomeSchema = z.object({
  t: z.literal("welcome"),
  connId: z.string(),
  transport: z.number().int(),
  sim: z.number().int(),
  mapFormat: z.number().int(),
  tickHz: z.literal(TICK_HZ),
  /**
   * The client reads its caps from here rather than hardcoding them, so raising a server-side limit
   * needs no client deploy.
   */
  limits: LimitsSchema,
});

/** Which version disagreed. Only `transport` closes the socket. */
export type VersionField = "transport" | "sim" | "mapFormat";

export interface VersionSet {
  transport: number;
  sim: number;
  mapFormat: number;
}

export interface Incompatibility {
  field: VersionField;
  server: VersionSet;
  client: VersionSet;
}

/**
 * Compare version sets. Returns the FIRST disagreement in severity order, or null.
 *
 * Ordered deliberately: transport first, because if that differs the other two cannot be trusted to
 * mean the same thing.
 */
export function checkVersions(server: VersionSet, client: VersionSet): Incompatibility | null {
  for (const field of ["transport", "sim", "mapFormat"] as const) {
    if (server[field] !== client[field]) return { field, server, client };
  }
  return null;
}
