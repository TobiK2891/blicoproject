/**
 * One WebSocket connection: identity, versions, and rate windows.
 *
 * Versions live here rather than being checked once and forgotten, because two of the three gates are
 * per-ACTION rather than per-connection: a client with a stale `sim` keeps a working socket and is
 * refused only when it tries to start or resume a simulation.
 */

import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import {
  MAX_CHATS_PER_10S,
  MAX_SUBMITS_PER_SECOND,
  type S2C,
  type VersionSet,
} from "@blico/shared";

/** Sliding-window counter. One per rate-limited action. */
class Window {
  private readonly stamps: number[] = [];

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** True if this event is within the limit. Records it when so. */
  allow(now: number): boolean {
    const cutoff = now - this.windowMs;
    while (this.stamps.length > 0 && this.stamps[0]! < cutoff) this.stamps.shift();
    if (this.stamps.length >= this.limit) return false;
    this.stamps.push(now);
    return true;
  }
}

export class Connection {
  readonly id = randomUUID();
  readonly socket: WebSocket;
  name = "player";
  deviceId: string | null = null;
  versions: VersionSet | null = null;
  /** Set once `hello` has been accepted. Nothing else is answered before it. */
  greeted = false;
  /** Last time a pong or any frame arrived, for the heartbeat. */
  lastSeen = Date.now();
  alive = true;

  private readonly submits = new Window(MAX_SUBMITS_PER_SECOND, 1000);
  private readonly chats = new Window(MAX_CHATS_PER_10S, 10_000);

  constructor(socket: WebSocket) {
    this.socket = socket;
  }

  send(message: S2C): void {
    if (this.socket.readyState !== 1) return;
    this.socket.send(JSON.stringify(message));
  }

  /** Convenience for the common failure reply. */
  fail(code: Extract<S2C, { t: "error" }>["code"], message: string): void {
    this.send({ t: "error", code, message });
  }

  allowSubmit(now = Date.now()): boolean {
    return this.submits.allow(now);
  }

  allowChat(now = Date.now()): boolean {
    return this.chats.allow(now);
  }
}
