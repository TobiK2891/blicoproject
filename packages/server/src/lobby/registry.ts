/**
 * Lobby code allocation and lookup.
 *
 * Codes come from `crypto.randomInt`, not `Math.random`. The predecessor used the latter, and a
 * lobby code is the only thing standing between a stranger and your game — a predictable sequence
 * means a code can be guessed from a previous one. The alphabet already excludes `0 O 1 I L`, so a
 * code read aloud or copied by hand cannot be mistyped into someone else's lobby.
 */

import { randomInt } from "node:crypto";
import { LOBBY_CODE_ALPHABET } from "@blico/shared";
import { Lobby } from "./lobby";

const CODE_LEN = 5;

/** Give up after this many collisions rather than looping forever. */
const MAX_ATTEMPTS = 64;

export class LobbyRegistry {
  private readonly byCode = new Map<string, Lobby>();
  /** Codes reserved by running or stored matches, so a lobby cannot shadow one. */
  private readonly claimed = new Set<string>();

  private randomCode(): string {
    let code = "";
    for (let k = 0; k < CODE_LEN; k++) {
      code += LOBBY_CODE_ALPHABET[randomInt(0, LOBBY_CODE_ALPHABET.length)];
    }
    return code;
  }

  /** Reserve a code without creating a lobby — used when restoring matches at boot. */
  claim(code: string): void {
    this.claimed.add(code);
  }

  release(code: string): void {
    this.claimed.delete(code);
  }

  create(name: string, maxPlayers: number, hostConnId: string): Lobby | null {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const code = this.randomCode();
      if (this.byCode.has(code) || this.claimed.has(code)) continue;
      const lobby = new Lobby(code, name, maxPlayers, hostConnId);
      this.byCode.set(code, lobby);
      this.claimed.add(code);
      return lobby;
    }
    // 31^5 is ~28 million codes; reaching this means something is badly wrong, and returning null is
    // better than spinning.
    return null;
  }

  get(code: string): Lobby | undefined {
    return this.byCode.get(code);
  }

  /** Remove the lobby but KEEP its code claimed — a started match still answers on it. */
  close(code: string, releaseCode: boolean): void {
    this.byCode.delete(code);
    if (releaseCode) this.claimed.delete(code);
  }

  /** Every open lobby, for the public list. */
  open(): Lobby[] {
    return [...this.byCode.values()];
  }

  /** The lobby a connection is in, if any. */
  findByConn(connId: string): Lobby | undefined {
    for (const lobby of this.byCode.values()) {
      if (lobby.members.has(connId)) return lobby;
    }
    return undefined;
  }
}
