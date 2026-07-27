/**
 * An open lobby: membership, colours, readiness, and the transition to a match.
 *
 * ## Membership is not connection
 *
 * Kept from the predecessor because it is load-bearing. Before the start a `Member` is keyed by
 * connection and vanishes when the socket does; after the start a `Seat` is keyed by slot and its
 * socket is nullable. Conflating the two is what makes a reconnect impossible to express.
 *
 * ## Two fixes to the predecessor's lobby, both small and both felt immediately
 *
 * A colour is assigned on JOIN. The predecessor left it null and then refused `setReady` until one
 * was chosen — a dead end every new player walked into with no indication of what was wrong.
 *
 * The host LEAVING migrates the role to the longest-standing remaining member. The predecessor
 * destroyed the lobby, so one person misclicking ejected everybody.
 */

import { randomInt } from "node:crypto";
import {
  COLOR_PALETTE,
  LOBBY_LIMITS,
  type LobbyPlayer,
  type LobbySnapshot,
  type MapRef,
  type PlayerColor,
} from "@blico/shared";

export interface Member {
  connId: string;
  joinOrder: number;
  name: string;
  color: PlayerColor;
  ready: boolean;
  /** Set once the client reports holding the map bytes. */
  mapReady: boolean;
}

export type StartRefusal =
  | "not-host"
  | "too-few-players"
  | "too-many-players"
  | "not-ready"
  | "no-map";

export class Lobby {
  readonly code: string;
  name: string;
  maxPlayers: number;
  map: MapRef | null = null;
  /** Start positions the map offers — the real ceiling on player count. */
  spawnCount = 0;
  hostConnId: string;
  readonly members = new Map<string, Member>();
  private nextJoinOrder = 0;

  constructor(code: string, name: string, maxPlayers: number, hostConnId: string) {
    this.code = code;
    this.name = name;
    this.maxPlayers = maxPlayers;
    this.hostConnId = hostConnId;
  }

  get size(): number {
    return this.members.size;
  }

  /** Longest-standing member first. The order that becomes simulation slots. */
  ordered(): Member[] {
    return [...this.members.values()].sort((a, b) => a.joinOrder - b.joinOrder);
  }

  /** First colour nobody holds. Never returns null while `size < maxPlayers`. */
  private freeColour(): PlayerColor {
    const taken = new Set([...this.members.values()].map((m) => m.color));
    for (const colour of COLOR_PALETTE) if (!taken.has(colour)) return colour;
    // Unreachable: the palette is exactly `maxPlayers` long and joining is capped.
    return COLOR_PALETTE[0];
  }

  add(connId: string, name: string): Member {
    const member: Member = {
      connId,
      joinOrder: this.nextJoinOrder++,
      name,
      // Assigned now, not left null — see the class header.
      color: this.freeColour(),
      ready: false,
      mapReady: false,
    };
    this.members.set(connId, member);
    return member;
  }

  /** Remove a member. Returns true if the lobby is now empty and should be closed. */
  remove(connId: string): boolean {
    this.members.delete(connId);
    if (this.members.size === 0) return true;
    if (this.hostConnId === connId) {
      // Migrate rather than destroy.
      this.hostConnId = this.ordered()[0]!.connId;
    }
    return false;
  }

  /**
   * Take a colour, swapping with whoever holds it.
   *
   * Swapping rather than refusing: two players fighting over blue resolve it themselves in one click
   * each, and there is never a moment where somebody has no colour.
   */
  setColour(connId: string, colour: PlayerColor): void {
    const member = this.members.get(connId);
    if (!member || member.color === colour) return;
    const holder = [...this.members.values()].find((m) => m.color === colour);
    if (holder) holder.color = member.color;
    member.color = colour;
  }

  setMap(map: MapRef, spawnCount: number): void {
    this.map = map;
    this.spawnCount = spawnCount;
    // A new map invalidates everyone's "I hold the bytes" — they hold the OLD bytes.
    for (const member of this.members.values()) {
      member.mapReady = false;
      member.ready = false;
    }
  }

  /**
   * Why the match cannot start, or null.
   *
   * `spawnCount` is read from the server's own copy of the bake header, so a four-spawn map provably
   * cannot host six players — the check does not depend on anything the host claims.
   */
  refuseStart(connId: string): StartRefusal | null {
    if (connId !== this.hostConnId) return "not-host";
    if (!this.map) return "no-map";
    if (this.members.size < LOBBY_LIMITS.minPlayers) return "too-few-players";
    if (this.members.size > this.maxPlayers) return "too-many-players";
    if (this.spawnCount > 0 && this.members.size > this.spawnCount) return "too-many-players";
    for (const member of this.members.values()) {
      if (!member.ready || !member.mapReady) return "not-ready";
    }
    return null;
  }

  /** A fresh seed for a match. CSPRNG, so a seed is not guessable from a previous one. */
  static newSeed(): number {
    return randomInt(0, 2 ** 31);
  }

  snapshotFor(connId: string): LobbySnapshot {
    const players: LobbyPlayer[] = this.ordered().map((member) => ({
      joinOrder: member.joinOrder,
      name: member.name,
      color: member.color,
      ready: member.ready,
      mapReady: member.mapReady,
      connected: true,
      isHost: member.connId === this.hostConnId,
    }));
    return {
      code: this.code,
      name: this.name,
      maxPlayers: this.maxPlayers,
      map: this.map,
      spawnCount: this.spawnCount,
      players,
      you: this.members.get(connId)?.joinOrder ?? 0,
    };
  }
}
