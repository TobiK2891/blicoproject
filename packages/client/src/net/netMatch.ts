/**
 * The lockstep client: an inbox of authoritative batches, and a simulation that only ever steps one of
 * them.
 *
 * ## It never steps from local input
 *
 * A command the player issues goes into `outbox` for tick `now + inputDelay` and is sent. It affects
 * this tab only when it comes BACK inside `tickCommands`. That single rule is what makes dropping a
 * late command deterministic: every peer steps the same ordered batch for tick T, and no peer ever
 * steps anything else. The alternative — apply locally, hope the server agrees — is the design that
 * needs rollback, and rollback is what a deterministic RTS exists to avoid.
 *
 * ## What happens when a command is dropped
 *
 * The relay discards submissions that arrive after the deadline. So this compares the batch it gets
 * back against what it sent for that tick and re-queues the difference, which turns an invisible loss
 * into a visible "connection slow" notice. Purely local, no determinism surface at all: a re-sent
 * command is just a new command for a later tick.
 *
 * ## Adaptive input delay is safe
 *
 * `inputDelay` never enters `step()`. It decides only which future tick a client plans for, and the
 * relay never rejects an EARLY submission — so raising it (a bad connection) and lowering it again are
 * both safe, and neither can make two peers step different rules.
 */

import {
  createInitialState,
  DEFAULT_GAME_CONFIG,
  fromSnapshot,
  isChecksumTick,
  checksumState,
  MAX_INPUT_DELAY,
  runtimeFor,
  step,
  syncTerrain,
  SIM_VERSION,
  SYSTEM_SLOT,
  type Command,
  type GameConfig,
  type GameState,
  type MatchPlayerSetup,
  type S2C,
  type SimContext,
  type SimEvent,
  type SimRuntime,
  type Snapshot,
  type WireCommand,
} from "@blico/shared";
import type { MatchDriver } from "../match/driver";

/** A batch as it arrives. Kept in the shape the wire uses, so nothing is reformatted twice. */
type Batch = Extract<S2C, { t: "tickCommands" }>;

export interface NetMatchHooks {
  /** Send a submission. Wired to the link by the caller. */
  send: (forTick: number, commands: WireCommand[]) => void;
  /** Report a checksum on the ticks peers compare. */
  reportChecksum: (tick: number, hash: string) => void;
  /** A submission was dropped and re-queued, so the HUD can say so once. */
  onResend?: (count: number) => void;
  /** A tick is missing and later ones have arrived: ask the server for a fresh snapshot. */
  requestResync?: () => void;
}

export interface NetMatchInit {
  ctx: SimContext;
  players: readonly MatchPlayerSetup[];
  localSlot: number;
  inputDelay: number;
  /** Rejoining: start from this state instead of a fresh one. */
  restore?: Snapshot;
  hooks: NetMatchHooks;
}

/**
 * How far behind the newest received tick this client may fall before it stops interpolating and
 * catches up as fast as it can.
 *
 * Below this it applies one tick per pump, so motion stays smooth. Above it — after a tab was
 * backgrounded, or a burst arrived at once — it drains, because a client twenty seconds behind is not
 * playing, it is catching up.
 */
const CATCHUP_THRESHOLD = 5;

/**
 * Pumps to tolerate a hole in the tick stream before asking for a resync.
 *
 * A hole is not the same as being behind. Behind means later ticks are still coming; a hole means the
 * NEXT tick will never arrive, and no amount of waiting fixes it — the client would sit forever with a
 * filling inbox it can never apply. One second is long enough that ordinary jitter never trips it and
 * short enough that a player does not notice the recovery.
 */
const GAP_PUMPS_BEFORE_RESYNC = 20;

export class NetMatch implements MatchDriver {
  readonly config: GameConfig = DEFAULT_GAME_CONFIG;
  readonly events: SimEvent[] = [];
  readonly runtime: SimRuntime;
  readonly localSlot: number;

  private current: GameState;
  private previous: GameState;
  private terrainRevision = 0;
  /** Total events produced, including trimmed ones. See `MatchDriver.eventSerial`. */
  private serial = 0;
  private readonly hooks: NetMatchHooks;

  /** Batches received but not yet stepped, keyed by tick. */
  private readonly inbox = new Map<number, Batch>();
  /** What was sent for a tick, so a dropped submission can be recognised and re-queued. */
  private readonly sent = new Map<number, WireCommand[]>();
  /** Commands waiting for their planned tick. */
  private outbox: WireCommand[] = [];
  private plannedTick = -1;
  private inputDelay: number;
  private highestSeen = 0;
  /** Consecutive pumps that applied nothing while later ticks waited. */
  private gapPumps = 0;

  constructor(init: NetMatchInit) {
    this.localSlot = init.localSlot;
    this.hooks = init.hooks;
    this.inputDelay = Math.min(Math.max(init.inputDelay, 1), MAX_INPUT_DELAY);
    this.runtime = runtimeFor(init.ctx);
    this.current = init.restore
      ? fromSnapshot(init.restore, init.ctx.size)
      : createInitialState(init.ctx, init.players);
    this.previous = this.current;
    // A restored state may already carry settlements, so the derived terrain has to be brought in line
    // with `pads` before the first step rather than after the first one that notices.
    syncTerrain(this.runtime, this.current);
    this.highestSeen = this.current.tick;
  }

  get state(): GameState {
    return this.current;
  }

  get prevState(): GameState {
    return this.previous;
  }

  get context(): SimContext {
    return this.runtime.ctx;
  }

  get terrainVersion(): number {
    return this.terrainRevision;
  }

  get eventSerial(): number {
    return this.serial;
  }

  /** Ticks received but not yet applied. The HUD shows this as the stall indicator. */
  get behind(): number {
    return Math.max(0, this.highestSeen - this.current.tick);
  }

  /**
   * Queue a command for a future tick.
   *
   * Owner is stamped from `localSlot` and never from the caller. The relay filters forged owners and
   * the authority re-stamps them again — three cheap checks against one class of cheat, and this is
   * the one that keeps an honest client from accidentally sending a wrong slot.
   */
  submit(command: Command): void {
    if (command.type === "setControl") return; // System-only. Unreachable from the UI by design.
    this.outbox.push({ ...command, owner: this.localSlot } as WireCommand);
  }

  /** A batch has arrived. */
  receive(batch: Batch): void {
    if (batch.tick <= this.current.tick) return; // Already stepped; a duplicate after a resync.
    this.inbox.set(batch.tick, batch);
    if (batch.tick > this.highestSeen) this.highestSeen = batch.tick;
    this.reconcile(batch);
  }

  /**
   * Compare what came back for this tick against what was sent, and re-queue the difference.
   *
   * Only the count is compared, not the contents. Commands within one slot's batch are not reordered
   * by anything, so a length shortfall is the whole signal — and a deep comparison would need a
   * canonical form for a structure the relay is free to pass through verbatim.
   */
  private reconcile(batch: Batch): void {
    const mine = this.sent.get(batch.tick);
    if (!mine) return;
    this.sent.delete(batch.tick);
    // Forget anything older too: a tick whose batch never arrived would otherwise pin memory forever.
    for (const tick of this.sent.keys()) {
      if (tick < batch.tick) this.sent.delete(tick);
    }
    if (mine.length === 0) return;

    const returned =
      batch.perPlayer.find((entry) => entry.slot === this.localSlot)?.commands.length ?? 0;
    if (returned >= mine.length) return;

    // Dropped. Re-queue at the front, so a move the player already saw acknowledged on screen is not
    // overtaken by one they issued afterwards.
    const lost = mine.slice(returned);
    this.outbox = [...lost, ...this.outbox];
    this.hooks.onResend?.(lost.length);
  }

  /** The server asked us to restart from its state. */
  resync(snapshot: Snapshot): void {
    this.current = fromSnapshot(snapshot, this.runtime.ctx.size);
    this.previous = this.current;
    syncTerrain(this.runtime, this.current);
    this.terrainRevision++;
    this.inbox.clear();
    this.sent.clear();
    this.outbox = [];
    this.plannedTick = -1;
    this.highestSeen = this.current.tick;
    this.gapPumps = 0;
  }

  setInputDelay(ticks: number): void {
    this.inputDelay = Math.min(Math.max(ticks, 1), MAX_INPUT_DELAY);
  }

  /**
   * Step whatever has arrived, then plan the next submission.
   *
   * Submission happens EVERY pump, including with an empty array. A silent client is what forces the
   * relay onto its deadline path once per tick, so an empty submit is not waste — it is the thing that
   * keeps ticks flowing at 20 Hz for everybody.
   */
  pump(): void {
    const budget = this.behind > CATCHUP_THRESHOLD ? this.behind : 1;
    let applied = 0;
    for (; applied < budget; applied++) {
      const next = this.inbox.get(this.current.tick + 1);
      if (!next) break;
      this.inbox.delete(next.tick);
      this.apply(next);
    }
    this.checkForGap(applied);
    this.plan();
  }

  /**
   * Notice a hole in the stream and ask for a snapshot.
   *
   * The condition is precise: nothing was applied, yet the inbox holds LATER ticks. That can only mean
   * the next tick was broadcast and missed, which no amount of waiting repairs. Being merely behind does
   * not qualify — later ticks with the next one present is normal.
   */
  private checkForGap(applied: number): void {
    if (applied > 0 || this.inbox.size === 0) {
      this.gapPumps = 0;
      return;
    }
    this.gapPumps++;
    if (this.gapPumps < GAP_PUMPS_BEFORE_RESYNC) return;
    this.gapPumps = 0;
    this.hooks.requestResync?.();
  }

  private apply(batch: Batch): void {
    const commands: Command[] = [];
    // System first, then slots ascending — the order the relay produced, and the order the server's own
    // copy steps. `step` does not re-sort, and a test pins the relay's ordering instead, so a relay bug
    // fails loudly rather than being masked here.
    for (const system of batch.system) {
      commands.push({
        type: "setControl",
        owner: SYSTEM_SLOT,
        slot: system.slot,
        control: system.control,
      });
    }
    for (const entry of batch.perPlayer) {
      for (const command of entry.commands) {
        commands.push({ ...command, owner: entry.slot } as Command);
      }
    }

    this.previous = this.current;
    const padsBefore = this.runtime.terrain.padCount;
    const held = this.events.length;
    this.current = step(this.current, commands, this.config, this.runtime, this.events);
    if (this.runtime.terrain.padCount !== padsBefore) this.terrainRevision++;
    // Counted before trimming — see `MatchDriver.eventSerial` for why the length cannot be watched.
    this.serial += this.events.length - held;
    if (this.events.length > 64) this.events.splice(0, this.events.length - 64);

    if (isChecksumTick(this.current.tick)) {
      this.hooks.reportChecksum(
        this.current.tick,
        checksumState(this.current, this.runtime.ctx, SIM_VERSION),
      );
    }
  }

  /**
   * Submit for every tick up to `current + inputDelay` that has not been submitted for yet.
   *
   * ## Why a range and not just one tick
   *
   * At the start — and after every resync — the newest tick submitted for is `current + delay`, which
   * leaves ticks `current + 1 … current + delay - 1` with no submission from ANY peer. The relay only
   * broadcasts a tick once at least one submission exists for it, and it only arms its deadline timer
   * for a tick that has one, so nothing would ever wake it: a hard deadlock, three ticks after the
   * match began. Priming the pipeline is the standard lockstep answer and it lives entirely here,
   * leaving the relay's first-arrival deadline rule intact.
   *
   * ## Why never twice for the same tick
   *
   * Last-write-wins at the relay. A pump that applied nothing and submitted for the same tick again
   * would silently replace the earlier batch — including commands the player had already issued.
   */
  private plan(): void {
    const target = this.current.tick + this.inputDelay;
    if (target <= this.plannedTick) return;

    // Everything below the target goes out empty; the queued commands ride on the target itself, which
    // is the earliest tick they can legally reach.
    for (
      let forTick = Math.max(this.plannedTick + 1, this.current.tick + 1);
      forTick <= target;
      forTick++
    ) {
      const commands = forTick === target ? this.outbox : [];
      if (forTick === target) this.outbox = [];
      this.sent.set(forTick, commands);
      this.hooks.send(forTick, commands);
    }
    this.plannedTick = target;
  }
}
