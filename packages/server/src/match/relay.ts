/**
 * The lockstep relay: collect one tick's commands, decide when to broadcast, emit an ordered batch.
 *
 * ## The submit deadline, and the defect it fixes
 *
 * The predecessor broadcast a tick only once EVERY connected client had submitted, with no deadline.
 * One slow client blocked everybody indefinitely, and the only escape was its socket closing — up to
 * sixty seconds later. The reason it could hang that long is structural and worth stating plainly:
 * **the server has no tick loop.** Nothing was scheduled that would ever notice.
 *
 * So the rule here is:
 *
 * > Tick `T` is broadcast the moment either
 * >   (1) every slot in `mustSubmit` has an entry in its bucket, or
 * >   (2) `now >= firstSubmitAt(T) + SUBMIT_GRACE_MS`.
 * > Slots with no entry contribute an EMPTY array.
 *
 * The deadline anchors on the FIRST ARRIVAL for that tick, not on an absolute schedule. A uniformly
 * slow match — everyone on a bad connection — therefore never trips it; only a peer that is slow
 * *relative to its peers* does. An absolute schedule would punish all eight players for one bad
 * network.
 *
 * Condition (2) needs a real timer, since nothing else would wake the server. One `setTimeout` is
 * kept armed for the earliest pending deadline and re-armed after each drain.
 *
 * ## Why dropping a late command stays deterministic
 *
 * Determinism requires "every peer steps the same ordered batch for tick T", not "every command a
 * player sent gets executed". No peer ever steps from local input — a client advances only when the
 * authoritative batch for its next tick has arrived — and the server steps the identical batch it
 * broadcast. So discarding a straggler is deterministic BY CONSTRUCTION.
 *
 * What it must not be is invisible: the client compares the returned batch against what it sent and
 * re-queues the difference, which turns a silent loss into a visible "connection slow" notice.
 */

import {
  MAX_COMMANDS_PER_TICK,
  MAX_LEAD_TICKS,
  SILENT_TICKS_TO_AWAY,
  SUBMIT_GRACE_MS,
  type WireCommand,
} from "@blico/shared";

/** A system command the relay injects. Unforgeable: no client schema can express it. */
export interface SystemCommand {
  t: "setControl";
  slot: number;
  control: 0 | 1;
}

export interface TickBatch {
  tick: number;
  system: SystemCommand[];
  /** Sparse: only slots with a non-empty batch. Both sides rebuild the full list from the roster. */
  perPlayer: { slot: number; commands: WireCommand[] }[];
}

export type SubmitResult =
  | "accepted"
  | "too-late"
  | "too-far-ahead"
  | "too-many"
  | "not-playing";

interface Pending {
  buckets: Map<number, WireCommand[]>;
  firstSubmitAt: number;
}

export interface RelayHooks {
  /** Slots that must submit before a tick can go out early. */
  mustSubmit: () => number[];
  /** Called with each finished batch, in tick order. */
  onBatch: (batch: TickBatch) => void;
  /** A seat has forced the deadline for too long; mark it away. */
  onSilent: (slot: number) => void;
  /** Wall clock, injectable so tests need no real timers. */
  now: () => number;
  /** Schedules the deadline check. Injectable for the same reason. */
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export class Relay {
  /** The next tick that has not yet been broadcast. */
  private next: number;
  private readonly pending = new Map<number, Pending>();
  private readonly queuedSystem: SystemCommand[] = [];
  private readonly missed = new Map<number, number>();
  private timer: unknown = null;

  /**
   * `firstTick` is where the broadcast stream resumes — 1 for a fresh match, `state.tick + 1` for a
   * restored one.
   *
   * It has to be a parameter rather than a constant. A woken match's authority is already at tick
   * 4 000; a relay that started at 1 would re-broadcast four thousand ticks the authority would step
   * a second time, so its state would run away from the snapshot it just handed the rejoining client
   * and every tick number on the wire would disagree with it.
   */
  constructor(
    private readonly hooks: RelayHooks,
    firstTick = 1,
  ) {
    this.next = firstTick;
  }

  get nextTick(): number {
    return this.next;
  }

  /**
   * Queue a system command for the next broadcast.
   *
   * Rides the normal tick stream — the predecessor's genuinely good idea, since client and server
   * then apply it at the same tick — but in a DEDICATED array rather than smuggled onto slot 0's
   * batch, which was structurally forgeable by whoever happened to be slot 0.
   */
  injectSystem(command: SystemCommand): void {
    this.queuedSystem.push(command);
    // A system command must not wait for a quiet match, so make sure a drain is scheduled.
    this.arm();
  }

  submit(slot: number, forTick: number, commands: WireCommand[]): SubmitResult {
    if (commands.length > MAX_COMMANDS_PER_TICK) return "too-many";
    // The drop. Everything at or before `next` has already gone out with whatever it had.
    if (forTick < this.next) return "too-late";
    // Without a lead cap the pending map grows without bound from a client submitting for tick 10⁹.
    if (forTick > this.next + MAX_LEAD_TICKS) return "too-far-ahead";

    let entry = this.pending.get(forTick);
    if (!entry) {
      entry = { buckets: new Map(), firstSubmitAt: this.hooks.now() };
      this.pending.set(forTick, entry);
    }
    // Last write wins for a slot within a tick, matching the predecessor. A client that submits twice
    // for one tick has changed its mind, and the later batch is the one it means.
    entry.buckets.set(slot, commands);

    this.pump();
    return "accepted";
  }

  /**
   * Broadcast every tick that is ready, then re-arm the deadline timer.
   *
   * Called on submission and when the timer fires. Draining in a loop matters: a burst of
   * submissions can complete several ticks at once, and a client that has buffered them applies them
   * back to back.
   */
  pump(): void {
    for (;;) {
      const entry = this.pending.get(this.next);
      const required = this.hooks.mustSubmit();

      let ready = false;
      if (entry) {
        const complete = required.every((slot) => entry.buckets.has(slot));
        const expired = this.hooks.now() - entry.firstSubmitAt >= SUBMIT_GRACE_MS;
        ready = complete || expired;
        if (ready && !complete) this.blameLateSlots(required, entry);
        else if (ready) this.clearBlame(required);
      } else if (required.length === 0 && this.queuedSystem.length > 0) {
        // Nobody is playing yet but a system command is waiting. Send it rather than hold it.
        ready = true;
      }

      if (!ready) break;

      const perPlayer: TickBatch["perPlayer"] = [];
      if (entry) {
        // Slots ASCENDING. This ordering is the canonical one every peer steps, and `step` does not
        // re-sort — a test asserts the order here instead, so a relay bug fails loudly rather than
        // being silently masked downstream.
        for (const slot of [...entry.buckets.keys()].sort((a, b) => a - b)) {
          const commands = entry.buckets.get(slot)!;
          if (commands.length > 0) perPlayer.push({ slot, commands });
        }
      }

      const system = this.queuedSystem.splice(0, this.queuedSystem.length);
      this.pending.delete(this.next);
      const batch: TickBatch = { tick: this.next, system, perPlayer };
      this.next++;
      this.hooks.onBatch(batch);
    }
    this.arm();
  }

  /**
   * Count a forced tick against every slot that failed to submit.
   *
   * Past the threshold the relay marks the seat away PROACTIVELY, without waiting for TCP or a
   * heartbeat — which is exactly how the predecessor took up to a minute to notice.
   */
  private blameLateSlots(required: readonly number[], entry: Pending): void {
    for (const slot of required) {
      if (entry.buckets.has(slot)) {
        this.missed.set(slot, 0);
        continue;
      }
      const count = (this.missed.get(slot) ?? 0) + 1;
      this.missed.set(slot, count);
      if (count >= SILENT_TICKS_TO_AWAY) {
        this.missed.set(slot, 0);
        this.hooks.onSilent(slot);
      }
    }
  }

  private clearBlame(required: readonly number[]): void {
    for (const slot of required) this.missed.set(slot, 0);
  }

  /** Keep one timer armed for the earliest pending deadline. */
  private arm(): void {
    if (this.timer !== null) {
      this.hooks.clearTimer(this.timer);
      this.timer = null;
    }
    const entry = this.pending.get(this.next);
    if (!entry && this.queuedSystem.length === 0) return;
    const due = entry
      ? Math.max(0, entry.firstSubmitAt + SUBMIT_GRACE_MS - this.hooks.now())
      : 0;
    this.timer = this.hooks.setTimer(() => {
      this.timer = null;
      this.pump();
    }, due);
  }

  /** Forget a seat's late-tick history, e.g. when it reconnects. */
  forget(slot: number): void {
    this.missed.delete(slot);
  }

  dispose(): void {
    if (this.timer !== null) this.hooks.clearTimer(this.timer);
    this.timer = null;
    this.pending.clear();
  }
}
