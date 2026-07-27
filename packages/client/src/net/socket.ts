/**
 * The WebSocket, and the client's ONE validation point.
 *
 * Every inbound frame is parsed by `S2CSchema` here and nowhere else; nothing downstream re-parses and
 * nothing casts. That is the mirror image of `server/net/dispatch.ts`, and it is why the rest of the
 * client can treat `S2C` as a fact rather than a hope.
 *
 * ## Reconnect, and what it does NOT do
 *
 * A dropped socket reconnects with backoff and says `hello` again, but it does not rejoin anything by
 * itself. Rejoining needs a code and a token, which belong to whatever is on screen — the lobby or the
 * match — so this layer surfaces `open` and lets the owner decide. A socket that silently rejoined
 * would fight with a user who had already navigated away.
 */

import { S2CSchema, type C2S, type S2C } from "@blico/shared";
import { socketUrl } from "./config";

export type LinkState = "connecting" | "open" | "closed";

export interface SocketHooks {
  onMessage: (message: S2C) => void;
  onState: (state: LinkState) => void;
}

/** Backoff schedule in ms. Capped, and jittered so eight clients do not retry in lockstep. */
const BACKOFF = [250, 500, 1000, 2000, 4000, 8000];

export class Link {
  private socket: WebSocket | null = null;
  private attempt = 0;
  private retry: number | null = null;
  private closedByUs = false;
  /** Frames written before the socket opened. Dropped on a reconnect: they are all stale by then. */
  private queue: C2S[] = [];

  constructor(private readonly hooks: SocketHooks) {}

  get isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    this.closedByUs = false;
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;
    this.hooks.onState("connecting");

    const socket = new WebSocket(socketUrl());
    this.socket = socket;

    socket.onopen = () => {
      this.attempt = 0;
      // `onState` FIRST, then the queue. The owner sends `hello` from that callback, and the server
      // treats an ungreeted connection as unauthenticated — so draining a queued `listLobbies` before
      // the handshake gets the whole connection refused with "say hello first". Which is exactly what
      // happened the first time this ran against a real server.
      this.hooks.onState("open");
      const pending = this.queue;
      this.queue = [];
      for (const message of pending) socket.send(JSON.stringify(message));
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let json: unknown;
      try {
        json = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = S2CSchema.safeParse(json);
      if (!parsed.success) {
        // A frame this build cannot express. Dropping it is right: acting on a half-understood message
        // is how a version mismatch becomes a desync instead of a clean refusal.
        console.warn("net: unparseable frame", parsed.error.issues[0]?.message);
        return;
      }
      this.hooks.onMessage(parsed.data);
    };

    socket.onclose = () => {
      this.socket = null;
      this.hooks.onState("closed");
      if (!this.closedByUs) this.scheduleRetry();
    };

    socket.onerror = () => {
      // `onclose` always follows, so the retry is scheduled there — doing it in both would double the
      // rate and defeat the backoff.
    };
  }

  private scheduleRetry(): void {
    if (this.retry !== null) return;
    const base = BACKOFF[Math.min(this.attempt, BACKOFF.length - 1)]!;
    this.attempt++;
    const delay = base + Math.random() * base * 0.25;
    this.retry = window.setTimeout(() => {
      this.retry = null;
      this.connect();
    }, delay);
  }

  send(message: C2S): void {
    if (this.isOpen) {
      this.socket!.send(JSON.stringify(message));
      return;
    }
    // Bounded, because a long outage with a busy sender would otherwise grow without limit. Commands
    // are not queued here at all — the match layer re-sends those against the authoritative batch.
    if (this.queue.length < 32) this.queue.push(message);
  }

  close(): void {
    this.closedByUs = true;
    if (this.retry !== null) {
      window.clearTimeout(this.retry);
      this.retry = null;
    }
    this.socket?.close();
    this.socket = null;
  }
}
