# 24. A submit deadline; absence does not pause; pause is an ungriefable game feature

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

Three defects in the predecessor's relay, all found by reading it rather than by
running it, and all fixed here at birth.

1. **All-wait stall.** A tick went out only once *every* connected client had
   submitted, with no deadline. One slow client blocked everybody until its socket
   closed — up to sixty seconds. The reason it could hang that long is structural and
   worth stating plainly: **the server has no tick clock.** Nothing was scheduled that
   would ever have noticed.
2. **Unbounded command arrays.** `submitCommands.commands` had no `.max()`. The cap
   existed in a schema and was never wired to the code that enforced it.
3. **Griefable pause-on-absence.** One player disconnecting paused the whole match.
   Playable for two people; a weapon among eight.

## Decision

### The deadline

> Tick `T` is broadcast the moment either
> **(1)** every slot in `mustSubmit` has an entry in its bucket, or
> **(2)** `now >= firstSubmitAt(T) + SUBMIT_GRACE_MS` (250 ms).
> Slots with no entry contribute an **empty** array.
> `mustSubmit` = seats that are `present` **and** have sent `simReady`.

The anchor is the **first arrival for that tick**, not an absolute schedule. A
uniformly slow match — everyone on a bad connection — therefore never trips it; only a
peer slow *relative to its peers* does. An absolute schedule would punish all eight
players for one bad network. Condition (2) needs a real `setTimeout`, since nothing
else would wake the server; one timer is kept armed for the earliest pending deadline.

**Dropping a late command stays deterministic**, and the argument is worth keeping:
determinism requires "every peer steps the same ordered batch for tick T", not "every
command a player sent gets executed". No peer ever steps from local input — a client
advances only when the authoritative batch for its next tick arrives — and the server
steps the identical batch it broadcast. So discarding a straggler is deterministic *by
construction*. What it must not be is invisible: the client compares the returned batch
against what it sent and re-queues the difference, turning a silent loss into a
"connection slow" notice. Purely client-side, zero determinism surface.

**The client primes the pipeline.** With input delay 3, ticks `next … next + 2` have no
submission from any peer, because a client plans `delay` ticks ahead of the tick it last
*applied*. The relay broadcasts a tick only once at least one submission exists and arms
its timer only for a tick that has one — so a client submitting solely for
`current + delay` deadlocks the match three ticks in, with nothing scheduled to notice.
This one cost a real debugging session. The client now submits for every tick from
`current + 1` up to `current + delay`, empty except the furthest. That keeps the
first-arrival rule intact rather than weakening it.

**Caps at three levels**, because one was not enough last time: Zod `.max()` on the
array, a server-side re-check, and `maxPayload: 64 KiB` on the socket. Every bound lives
in `protocol/limits.ts` and nowhere else — the compiler caught two duplicates
(`CHECKSUM_EVERY`, `MAX_SELECTION`) while that file was being written, which is the
whole point of it existing.

### Absence pauses nothing

Seat states are `present` and `away`. **There is no "abandoned"**, because without a win
condition a seat cannot be lost — a player is always entitled to return. Only the
retention sweep removes a match.

A disconnect removes the slot from `mustSubmit` **immediately** rather than after a
timeout, the ticks keep flowing, and a system `setControl(slot, 1)` rides the next
broadcast so the units leave that player's hands at a tick every peer agrees on. A
returning player rebinds latest-wins and gets `setControl(slot, 0)`.

Additionally, a **silent peer** — one that has forced the deadline for `tickHz × 5`
consecutive ticks — is marked away proactively, without waiting for TCP or the 30 s
heartbeat. That waiting was the predecessor's road to sixty seconds.

`setControl` is **unreachable from a client**: `owner === -1`, and the relay filters
every incoming batch to `owner === slot` with `slot >= 0`, so it cannot survive. The
schema does not admit it either. That replaces the predecessor's trick of appending
system commands to the lowest connected slot's array, which whoever happened to be slot
0 could forge.

### Pause is its own feature, and ungriefable

Constants in **ticks**, so nothing depends on a wall clock:
`PAUSE_COOLDOWN_TICKS = 1200` (60 s), `PAUSE_FREE_RESUME_TICKS = 600` (30 s).

- `pauseMatch` is valid when nothing is paused **and**
  `tick - lastPauseTick >= PAUSE_COOLDOWN_TICKS`.
- `resumeMatch` is valid when paused **and** (you are the pauser **or**
  `tick - sinceTick >= PAUSE_FREE_RESUME_TICKS`).
- The cooldown hangs off **pausing**, not resuming, so whoever pauses blocks themselves
  for 60 s and cannot pause continuously. And because anyone may lift it after 30 s, the
  resolution does not depend on the pauser: if they leave mid-pause, the match continues
  anyway. That is the precise difference from the predecessor, where absence *was* the
  pause.
- During a pause only `pauseMatch`, `resumeMatch` and `setControl` are valid. Otherwise
  a player could bank orders inside a pause they called themselves — the grief route the
  cooldown just closed.

**The ticks keep flowing during a pause.** This is the load-bearing decision: the relay
knows nothing about pausing and broadcasts 20 Hz unchanged, which is exactly why a
`resumeMatch` can get through at all. Genuinely halting the stream would need a side
channel to restart it. Cost is ~1.2 KB/s per client that flows anyway.

**Speed is always 1×.** The tick rate is therefore never a simulation parameter, and two
peers cannot step with different rules — the trap a host-controlled speed slider would
open.

## Consequences

- A slow or vanished peer costs everyone 250 ms once, not sixty seconds ever.
- `perPlayer` is **sparse** — only slots with a non-empty batch appear, and both sides
  rebuild the roster from the player list. An empty tick is ~60 B instead of ~300 B:
  1.2 KB/s saved per client for free.
- Adaptive input delay (EWMA of lateness, 3 → 5 → 7 → 10) is safe because input delay
  **never enters `step()`**. It decides only which future tick a client plans for, and
  the relay never rejects an early submission, so raising and lowering it are equally
  safe.
- A match with no connections goes **dormant**: persisted, context and state released
  (6.1 MB on the largest map), and rebuilt by the first `rejoinByCode` — the same code
  path the lazy boot restore uses, so there is one restore routine rather than two that
  drift.
- `Relay` takes a `firstTick`. A woken match's authority is already at tick 4 000; a
  relay starting at 1 would re-broadcast four thousand ticks the authority would step
  again, running its state away from the snapshot it just handed the rejoining client.
- `lockstep.test.ts` closes the loop: submissions in, batches recorded, replayed by an
  independent `step` loop, and the result compared against the server's own snapshot.
  It is the only test that catches the relay ordering slots differently from the
  authority, or the authority stepping something other than what it broadcast.

## Known limitations

- The silent-peer rule counts consecutive deadline-forced ticks, which is a proxy for
  "this peer is gone" and can fire for a peer that is merely very slow. It is
  recoverable — the seat is never given up — so the cost is a spurious away notice.
- Reconciliation compares batch **length**, not contents. Commands within one slot's
  batch are never reordered, so a shortfall is the whole signal, and a deep comparison
  would need a canonical form for a structure the relay passes through verbatim.
- A client can still be handed a hole in the stream (a frame lost to a reconnect). It
  detects "applied nothing while later ticks wait" and asks for a resync after one
  second, which is recovery rather than prevention.
- Everything here is verified locally, in two browser windows against one server. It is
  built deploy-capable (environment variables, `wss://` derived from `location`,
  `/health`, clean shutdown) but that has not been verified anywhere but here.
