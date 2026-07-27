/**
 * Seats: who a slot belongs to, and whether they are here.
 *
 * ## A seat is never given up
 *
 * `present` → `away`, and back again on a reconnect. There is no "abandoned" state, because without
 * a win condition a seat cannot be lost — a player is always entitled to come back. What removes a
 * match is the retention sweep, not a timeout.
 *
 * That also removes the predecessor's whole griefing surface. There, absence itself paused the match,
 * which is playable for two people and a weapon among eight. Here an away slot simply receives no
 * commands and its units hold position; the ticks keep flowing.
 *
 * ## The token, not the device id
 *
 * 192 bits from a CSPRNG, base64url. It is the ONLY thing that authorises a rejoin. `deviceId` scopes
 * the "my games" listing and nothing else — kept distinct because a listing key that also authorises
 * is a listing key that leaks a match.
 */

import { randomBytes } from "node:crypto";
import type { PlayerColor } from "@blico/shared";

export type SeatState = "present" | "away";

export interface Seat {
  slot: number;
  name: string;
  color: PlayerColor;
  spawnIndex: number;
  /** 192-bit resume token. Never logged, never sent to anyone but its owner. */
  token: string;
  state: SeatState;
  /** Live connection, or null while away. */
  connId: string | null;
  /** Device that last held this seat, for the "my games" listing only. */
  deviceId: string | null;
  /** Tick the seat went away, for the away notice. */
  awaySinceTick: number;
  /**
   * Whether this seat has confirmed its derived terrain agrees with the server's.
   *
   * Until it has, the seat is NOT in the must-submit set — which is the piece the predecessor never
   * needed because it inlined the map, and the piece a naive port would miss. Without it a
   * three-second bake download forces the relay onto its deadline path sixty times over.
   */
  simReady: boolean;
  /** Consecutive deadline-forced ticks blamed on this seat. */
  missedTicks: number;
}

export function newToken(): string {
  return randomBytes(24).toString("base64url");
}

export function createSeat(
  slot: number,
  name: string,
  color: PlayerColor,
  spawnIndex: number,
  connId: string,
  deviceId: string | null,
): Seat {
  return {
    slot,
    name,
    color,
    spawnIndex,
    token: newToken(),
    state: "present",
    connId,
    deviceId,
    awaySinceTick: 0,
    simReady: false,
    missedTicks: 0,
  };
}

/** The subset of a seat that survives a restart. */
export interface StoredSeat {
  slot: number;
  name: string;
  color: PlayerColor;
  spawnIndex: number;
  token: string;
  deviceId: string | null;
  awaySinceTick: number;
}

export function storeSeat(seat: Seat): StoredSeat {
  return {
    slot: seat.slot,
    name: seat.name,
    color: seat.color,
    spawnIndex: seat.spawnIndex,
    token: seat.token,
    deviceId: seat.deviceId,
    awaySinceTick: seat.awaySinceTick,
  };
}

/**
 * A seat as it comes back from disk: away, with no connection and nothing confirmed.
 *
 * The token is carried over verbatim — it is the whole point of persisting, since without it a saved
 * match would be unreachable by the people who were in it.
 */
export function restoreSeat(stored: StoredSeat): Seat {
  return {
    slot: stored.slot,
    name: stored.name,
    color: stored.color,
    spawnIndex: stored.spawnIndex,
    token: stored.token,
    state: "away",
    connId: null,
    deviceId: stored.deviceId,
    awaySinceTick: stored.awaySinceTick,
    simReady: false,
    missedTicks: 0,
  };
}
