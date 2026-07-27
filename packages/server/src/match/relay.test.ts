/**
 * Relay behaviour, with an injected clock and timer so nothing here waits on real time.
 *
 * Every test names the defect it guards. Three are recorded in ADR 0004 as predecessor faults to fix
 * at birth; the rest are holes found while writing this one.
 */

import { describe, expect, it } from "vitest";
import {
  MAX_COMMANDS_PER_TICK,
  MAX_LEAD_TICKS,
  SILENT_TICKS_TO_AWAY,
  SUBMIT_GRACE_MS,
  type WireCommand,
} from "@blico/shared";
import { Relay, type TickBatch } from "./relay";

/** A controllable clock plus a single-slot timer, mirroring how the relay uses them. */
function harness(mustSubmit: number[], firstTick?: number) {
  let now = 1000;
  let pendingTimer: { fn: () => void; due: number } | null = null;
  const batches: TickBatch[] = [];
  const silent: number[] = [];
  let required = [...mustSubmit];

  const relay = new Relay(
    {
      mustSubmit: () => required,
      onBatch: (batch) => batches.push(batch),
      onSilent: (slot) => silent.push(slot),
      now: () => now,
      setTimer: (fn, ms) => {
        pendingTimer = { fn, due: now + ms };
        return pendingTimer;
      },
      clearTimer: () => {
        pendingTimer = null;
      },
    },
    firstTick,
  );

  return {
    relay,
    batches,
    silent,
    setRequired: (slots: number[]) => {
      required = slots;
    },
    /** Advance the clock and fire the timer if it is due — what a real event loop would do. */
    advance: (ms: number) => {
      now += ms;
      if (pendingTimer && pendingTimer.due <= now) {
        const fn = pendingTimer.fn;
        pendingTimer = null;
        fn();
      }
    },
    hasTimer: () => pendingTimer !== null,
  };
}

const move = (owner: number, x: number): WireCommand => ({
  type: "moveUnits",
  owner,
  unitIds: [owner + 1],
  x,
  z: 0,
  queue: false,
});

describe("the all-submitted path", () => {
  it("broadcasts as soon as every required slot has submitted", () => {
    const h = harness([0, 1]);
    h.relay.submit(0, 1, [move(0, 10)]);
    expect(h.batches).toHaveLength(0);
    h.relay.submit(1, 1, [move(1, 20)]);
    expect(h.batches).toHaveLength(1);
    expect(h.batches[0]!.tick).toBe(1);
  });

  it("orders slots ascending, and sparsely", () => {
    // The canonical order every peer steps. `step` does not re-sort, so this is where it is
    // guaranteed — a relay bug has to fail here rather than being masked downstream.
    const h = harness([0, 1, 2]);
    h.relay.submit(2, 1, [move(2, 30)]);
    h.relay.submit(0, 1, [move(0, 10)]);
    // Slot 1 submits an EMPTY batch: it is accounted for, but must not appear on the wire.
    h.relay.submit(1, 1, []);
    expect(h.batches[0]!.perPlayer.map((p) => p.slot)).toEqual([0, 2]);
  });

  it("broadcasts consecutive ticks in order, one batch each", () => {
    const h = harness([0]);
    for (let tick = 1; tick <= 4; tick++) h.relay.submit(0, tick, [move(0, tick)]);
    expect(h.batches.map((b) => b.tick)).toEqual([1, 2, 3, 4]);
  });

  it("drains several ticks at once when a burst arrives", () => {
    // A client that buffered while its connection stalled submits for several ticks together, and the
    // relay must not need one external nudge per tick to catch up.
    const h = harness([0, 1]);
    for (let tick = 1; tick <= 3; tick++) h.relay.submit(0, tick, []);
    expect(h.batches).toHaveLength(0);
    for (let tick = 1; tick <= 3; tick++) h.relay.submit(1, tick, []);
    expect(h.batches.map((b) => b.tick)).toEqual([1, 2, 3]);
  });

  it("takes the later batch when a slot submits twice for one tick", () => {
    // Two required slots, so the tick stays pending long enough to resubmit. With one slot the first
    // submission completes the tick and goes out immediately — which is correct, and made the first
    // version of this test assert something unobservable.
    const h = harness([0, 1]);
    h.relay.submit(0, 1, [move(0, 10)]);
    h.relay.submit(0, 1, [move(0, 99)]);
    h.relay.submit(1, 1, []);
    expect(h.batches[0]!.perPlayer[0]!.commands[0]).toMatchObject({ x: 99 });
  });
});

describe("the submit deadline", () => {
  it("broadcasts without a silent slot once the grace has elapsed", () => {
    // THE defect. Without this the predecessor's relay could hang for a minute on one slow client.
    const h = harness([0, 1]);
    h.relay.submit(0, 1, [move(0, 10)]);
    expect(h.batches).toHaveLength(0);
    h.advance(SUBMIT_GRACE_MS);
    expect(h.batches).toHaveLength(1);
    expect(h.batches[0]!.perPlayer.map((p) => p.slot)).toEqual([0]);
  });

  it("anchors the deadline on the FIRST arrival, not on a schedule", () => {
    // So a uniformly slow match never trips it — only a peer slow relative to its peers. An absolute
    // schedule would punish all eight players for one bad network.
    const h = harness([0, 1]);
    h.advance(5000); // the match has been quiet for a while
    h.relay.submit(0, 1, []);
    h.advance(SUBMIT_GRACE_MS - 1);
    expect(h.batches).toHaveLength(0);
    h.advance(1);
    expect(h.batches).toHaveLength(1);
  });

  it("keeps a timer armed while a tick is pending, and none when idle", () => {
    // The relay has no tick loop, so if nothing is scheduled nothing will ever notice a missing
    // submission. That absence is exactly why the predecessor could stall.
    const h = harness([0, 1]);
    expect(h.hasTimer()).toBe(false);
    h.relay.submit(0, 1, []);
    expect(h.hasTimer()).toBe(true);
    h.advance(SUBMIT_GRACE_MS);
    expect(h.hasTimer()).toBe(false);
  });

  it("rejects a submission for a tick that has already gone out", () => {
    const h = harness([0, 1]);
    h.relay.submit(0, 1, []);
    h.advance(SUBMIT_GRACE_MS);
    expect(h.batches).toHaveLength(1);
    // The straggler arrives. Dropping it is deterministic: no peer steps from local input, and the
    // server stepped the same batch it broadcast.
    expect(h.relay.submit(1, 1, [move(1, 5)])).toBe("too-late");
    expect(h.batches).toHaveLength(1);
  });

  it("marks a persistently silent slot away without waiting for its socket", () => {
    const h = harness([0, 1]);
    for (let tick = 1; tick <= SILENT_TICKS_TO_AWAY; tick++) {
      h.relay.submit(0, tick, []);
      h.advance(SUBMIT_GRACE_MS);
    }
    expect(h.silent).toEqual([1]);
  });

  it("forgives a slot that comes back before the threshold", () => {
    const h = harness([0, 1]);
    for (let tick = 1; tick <= SILENT_TICKS_TO_AWAY - 1; tick++) {
      h.relay.submit(0, tick, []);
      h.advance(SUBMIT_GRACE_MS);
    }
    // One complete tick resets the count, so a brief hiccup does not accumulate into an eviction.
    h.relay.submit(0, SILENT_TICKS_TO_AWAY, []);
    h.relay.submit(1, SILENT_TICKS_TO_AWAY, []);
    for (let k = 0; k < 5; k++) {
      h.relay.submit(0, SILENT_TICKS_TO_AWAY + 1 + k, []);
      h.advance(SUBMIT_GRACE_MS);
    }
    expect(h.silent).toEqual([]);
  });
});

describe("caps", () => {
  it("refuses an over-long command batch", () => {
    // The predecessor's cap existed in a schema and was never wired to the protocol or the server.
    // Here the schema rejects the frame AND the relay refuses the call.
    const h = harness([0]);
    const many = Array.from({ length: MAX_COMMANDS_PER_TICK + 1 }, (_, k) => move(0, k));
    expect(h.relay.submit(0, 1, many)).toBe("too-many");
    expect(h.batches).toHaveLength(0);
  });

  it("refuses a submission far in the future", () => {
    // Without a lead cap the pending map grows without bound from a client submitting for tick 10⁹.
    const h = harness([0]);
    expect(h.relay.submit(0, 1 + MAX_LEAD_TICKS + 1, [])).toBe("too-far-ahead");
    expect(h.relay.submit(0, 1 + MAX_LEAD_TICKS, [])).toBe("accepted");
  });
});

describe("system commands", () => {
  it("rides the normal tick stream, in its own array", () => {
    // Client and server then apply it at the same tick — the predecessor's good idea. What changed is
    // that it is not smuggled onto slot 0's batch, where whoever held slot 0 could forge it.
    const h = harness([0]);
    h.relay.injectSystem({ t: "setControl", slot: 1, control: 1 });
    h.relay.submit(0, 1, []);
    expect(h.batches[0]!.system).toEqual([{ t: "setControl", slot: 1, control: 1 }]);
    expect(h.batches[0]!.perPlayer).toEqual([]);
  });

  it("goes out even when nobody is required to submit", () => {
    // The last player disconnecting queues a `setControl`, and there is then no submission to
    // trigger a drain. Holding it would leave the state disagreeing with the seats forever.
    const h = harness([]);
    h.relay.injectSystem({ t: "setControl", slot: 0, control: 1 });
    h.advance(0);
    expect(h.batches).toHaveLength(1);
    expect(h.batches[0]!.system).toHaveLength(1);
  });

  it("does not repeat itself on the following tick", () => {
    const h = harness([0]);
    h.relay.injectSystem({ t: "setControl", slot: 1, control: 1 });
    h.relay.submit(0, 1, []);
    h.relay.submit(0, 2, []);
    expect(h.batches[0]!.system).toHaveLength(1);
    expect(h.batches[1]!.system).toHaveLength(0);
  });
});

describe("a changing roster", () => {
  it("stops waiting for a slot that has left the must-submit set", () => {
    // A disconnect removes the slot IMMEDIATELY rather than after a timeout, so ticks keep flowing.
    const h = harness([0, 1]);
    h.relay.submit(0, 1, []);
    expect(h.batches).toHaveLength(0);
    h.setRequired([0]);
    h.relay.pump();
    expect(h.batches).toHaveLength(1);
  });

  it("waits for a seat only once it reports simReady", () => {
    // The piece the predecessor never needed, because it inlined the map. A rejoining peer downloads
    // a bake and derives its context first; counting it before that would force the deadline path
    // sixty times over.
    const h = harness([0]);
    h.relay.submit(0, 1, []);
    expect(h.batches).toHaveLength(1);
    h.setRequired([0, 1]);
    h.relay.submit(0, 2, []);
    expect(h.batches).toHaveLength(1);
    h.advance(SUBMIT_GRACE_MS);
    expect(h.batches).toHaveLength(2);
  });
});

describe("resuming a restored match", () => {
  it("broadcasts from the restored tick, not from one", () => {
    // A woken match's authority is already at tick 4 000. A relay that started at 1 would re-broadcast
    // four thousand ticks, the authority would step them a second time, and its state would run away
    // from the snapshot it had just handed the rejoining client.
    const h = harness([0], 4001);
    expect(h.relay.nextTick).toBe(4001);
    h.relay.submit(0, 4001, []);
    expect(h.batches.map((batch) => batch.tick)).toEqual([4001]);
  });

  it("still refuses anything at or before the restored tick", () => {
    const h = harness([0], 4001);
    expect(h.relay.submit(0, 4000, [])).toBe("too-late");
    expect(h.relay.submit(0, 1, [])).toBe("too-late");
  });

  it("applies the lead cap relative to the restored tick", () => {
    const h = harness([0], 4001);
    expect(h.relay.submit(0, 4001 + MAX_LEAD_TICKS, [])).toBe("accepted");
    expect(h.relay.submit(0, 4002 + MAX_LEAD_TICKS, [])).toBe("too-far-ahead");
  });
});
