/**
 * A running match: seats, the relay, the authority, and the away rules.
 *
 * This is where the three pieces meet, and where the away behaviour lives — which is a match-level
 * concern rather than a relay one, because it changes both who must submit AND the simulation state
 * (through a system command).
 */

import {
  CHECKSUM_EVERY,
  PERSIST_EVERY_TICKS,
  type MatchConfig,
  type MatchPlayer,
  type PlayerColor,
  type SimTerrain,
  type Snapshot,
  type WireCommand,
} from "@blico/shared";
import { log } from "../log";
import { Authority } from "./authority";
import { Relay, type SubmitResult, type TickBatch } from "./relay";
import { createSeat, restoreSeat, storeSeat, type Seat, type StoredSeat } from "./seats";
import { PERSIST_FORMAT_VERSION, type StoredMatch } from "../persist/schema";

export interface MatchEvents {
  /** Send to one seat's live connection, if it has one. */
  toSeat: (seat: Seat, message: unknown) => void;
  /** Send to every present seat. */
  broadcast: (message: unknown) => void;
  /**
   * Time to write this match to disk.
   *
   * Fired from the tick loop rather than a wall clock, so a paused or empty match does not churn the
   * filesystem — and so the cadence is expressed in the one unit the simulation actually has.
   */
  persist?: (match: Match) => void;
}

export interface NewMatchPlayer {
  connId: string;
  name: string;
  color: PlayerColor;
  spawnIndex: number;
  deviceId: string | null;
}

/** What a restored match brings back from disk: the state, and who is entitled to return to it. */
export interface MatchRestore {
  snapshot: Snapshot;
  seats: readonly StoredSeat[];
}

export class Match {
  readonly code: string;
  readonly config: MatchConfig;
  readonly seats: Seat[] = [];
  private readonly relay: Relay;
  private readonly authority: Authority;
  private readonly events: MatchEvents;
  /** Client checksums awaiting comparison, keyed by tick then slot. */
  private readonly reported = new Map<number, Map<number, string>>();
  private ended = false;

  constructor(
    code: string,
    config: MatchConfig,
    terrain: SimTerrain,
    players: readonly NewMatchPlayer[],
    events: MatchEvents,
    restore?: MatchRestore,
  ) {
    this.code = code;
    this.config = config;
    this.events = events;

    if (restore) {
      // Every seat comes back AWAY with a fresh `simReady: false`. That keeps the wake-up honest: the
      // returning player must download the bake and confirm its context hash before the relay counts
      // them, exactly as if they had reconnected to a live match.
      for (const stored of restore.seats) this.seats.push(restoreSeat(stored));
    } else {
      players.forEach((player, slot) => {
        this.seats.push(
          createSeat(
            slot,
            player.name,
            player.color,
            player.spawnIndex,
            player.connId,
            player.deviceId,
          ),
        );
      });
    }

    this.authority = new Authority(
      terrain,
      config.map.bakeHash,
      this.seats.map((seat) => ({ slot: seat.slot, spawnIndex: seat.spawnIndex })),
      restore?.snapshot,
    );

    this.relay = new Relay(
      {
        mustSubmit: () => this.mustSubmit(),
        onBatch: (batch) => this.onBatch(batch),
        onSilent: (slot) => this.markAway(slot, "silent"),
        now: () => Date.now(),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
      },
      // Resume the stream where the state is, not at 1.
      this.authority.tick + 1,
    );
  }

  get tick(): number {
    return this.authority.tick;
  }

  get contextHash(): string {
    return this.authority.contextHash;
  }

  get isEnded(): boolean {
    return this.ended;
  }

  seatOf(connId: string): Seat | undefined {
    return this.seats.find((seat) => seat.connId === connId);
  }

  seatBySlot(slot: number): Seat | undefined {
    return this.seats[slot];
  }

  matchPlayers(): MatchPlayer[] {
    return this.seats.map((seat) => ({
      slot: seat.slot,
      name: seat.name,
      color: seat.color,
      spawnIndex: seat.spawnIndex,
    }));
  }

  awaySlots(): number[] {
    return this.seats.filter((seat) => seat.state === "away").map((seat) => seat.slot);
  }

  /**
   * Slots a tick waits for: present AND confirmed.
   *
   * `simReady` is the important half. A rejoining peer downloads a bake and derives its context first,
   * and counting it before that would force the relay onto its deadline path once per tick for the
   * whole download.
   */
  private mustSubmit(): number[] {
    return this.seats
      .filter((seat) => seat.state === "present" && seat.simReady && seat.connId !== null)
      .map((seat) => seat.slot);
  }

  private onBatch(batch: TickBatch): void {
    const digest = this.authority.apply(batch);
    this.events.broadcast({
      t: "tickCommands",
      tick: batch.tick,
      system: batch.system,
      perPlayer: batch.perPlayer,
    });
    if (digest !== null) this.compare(batch.tick, digest);
    // Every PERSIST_EVERY_TICKS, so a crash costs at most ten seconds of play. The write itself is
    // fire-and-forget in the hub: a slow disk must never stall the relay.
    if (batch.tick > 0 && batch.tick % PERSIST_EVERY_TICKS === 0) this.events.persist?.(this);
  }

  submit(connId: string, forTick: number, commands: WireCommand[]): SubmitResult {
    const seat = this.seatOf(connId);
    if (!seat || seat.state !== "present") return "not-playing";
    // Forged owners die here. The relay knows which slot a connection is, and the client cannot
    // choose; the authority re-stamps the field again on the other side.
    const own = commands.filter((command) => command.owner === seat.slot);
    return this.relay.submit(seat.slot, forTick, own);
  }

  /** A seat confirms its derived terrain agrees. Returns false if it does not. */
  confirmReady(connId: string, contextHash: string): boolean {
    const seat = this.seatOf(connId);
    if (!seat) return false;
    if (contextHash !== this.authority.contextHash) return false;
    seat.simReady = true;
    this.relay.forget(seat.slot);
    this.relay.pump();
    return true;
  }

  /**
   * Record a client's checksum and compare once every present seat has reported.
   *
   * The server's own digest is the reference rather than a majority vote — which is the concrete
   * benefit of keeping an authoritative copy at all.
   */
  reportChecksum(connId: string, tick: number, hash: string): void {
    const seat = this.seatOf(connId);
    if (!seat) return;
    let byTick = this.reported.get(tick);
    if (!byTick) {
      byTick = new Map();
      this.reported.set(tick, byTick);
    }
    byTick.set(seat.slot, hash);
    const server = this.authority.digestAt(tick);
    if (server) this.compare(tick, server);
  }

  private compare(tick: number, server: string): void {
    const byTick = this.reported.get(tick);
    if (!byTick) return;
    const present = this.mustSubmit();
    if (!present.every((slot) => byTick.has(slot))) return;

    const mismatched = [...byTick.entries()].filter(([, hash]) => hash !== server);
    this.reported.delete(tick);
    // Forget older report buckets too: a client that never reported for a tick would otherwise keep
    // that tick alive forever.
    for (const older of this.reported.keys()) {
      if (older < tick - CHECKSUM_EVERY * 4) this.reported.delete(older);
    }
    if (mismatched.length === 0) return;

    log.warn(`desync at tick ${tick}`, { server, mismatched });
    this.events.broadcast({
      t: "desyncWarning",
      tick,
      server,
      hashes: [...byTick.entries()].map(([slot, hash]) => ({ slot, hash })),
    });
  }

  /**
   * Mark a seat away.
   *
   * Ticks keep flowing. The slot leaves the must-submit set IMMEDIATELY rather than after a timeout,
   * and a system command takes its units out of the player's hands at a tick every peer agrees on.
   * The predecessor paused the whole match instead, which is playable for two and a weapon among
   * eight.
   */
  markAway(slot: number, reason: "disconnect" | "silent"): void {
    const seat = this.seatBySlot(slot);
    if (!seat || seat.state === "away") return;
    seat.state = "away";
    seat.connId = null;
    seat.simReady = false;
    seat.awaySinceTick = this.authority.tick;
    this.relay.forget(slot);
    this.relay.injectSystem({ t: "setControl", slot, control: 1 });
    this.events.broadcast({ t: "playerAway", slot, sinceTick: seat.awaySinceTick, reason });
    log.info(`match ${this.code}: slot ${slot} away (${reason})`);
    // Whoever is left may now be a complete set.
    this.relay.pump();
  }

  /**
   * Rebind a seat to a new connection.
   *
   * Latest-wins: an older connection on the same seat is evicted, kept from the predecessor because
   * the alternative — refusing the new one — leaves a player locked out by their own dead socket.
   */
  rejoin(seat: Seat, connId: string, deviceId: string | null): Snapshot {
    const previous = seat.connId;
    if (previous && previous !== connId) {
      log.info(`match ${this.code}: slot ${seat.slot} replaced by a newer connection`);
    }
    seat.connId = connId;
    seat.state = "present";
    seat.simReady = false;
    if (deviceId) seat.deviceId = deviceId;
    this.relay.forget(seat.slot);
    this.relay.injectSystem({ t: "setControl", slot: seat.slot, control: 0 });
    this.events.broadcast({ t: "playerBack", slot: seat.slot, atTick: this.authority.tick });
    return this.authority.snapshot();
  }

  snapshot(): Snapshot {
    return this.authority.snapshot();
  }

  /**
   * Everything this match needs to come back after a restart.
   *
   * Notably NOT the map — only its hash, through `config.map`. That is the structural fix for the
   * predecessor's 5.2 MB match files, which were over 99.9 % inlined map data (ADR 0005).
   */
  store(): StoredMatch {
    return {
      v: PERSIST_FORMAT_VERSION,
      code: this.code,
      config: this.config,
      savedAtMs: Date.now(),
      seats: this.seats.map(storeSeat),
      snapshot: this.authority.snapshot(),
    };
  }

  get rasterSize(): number {
    return this.authority.rasterSize;
  }

  /** No live connections at all — the caller may put the match to sleep. */
  get isDormant(): boolean {
    return this.seats.every((seat) => seat.connId === null);
  }

  end(reason: "server-shutdown" | "replaced" | "sim-bump"): void {
    if (this.ended) return;
    this.ended = true;
    this.relay.dispose();
    this.events.broadcast({ t: "matchEnded", reason });
  }

  dispose(): void {
    this.relay.dispose();
  }
}
