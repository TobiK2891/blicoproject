# 4. Deterministic lockstep, with determinism from identity

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Blico 2 is an RTS, so bandwidth has to be independent of unit count. Deterministic
lockstep is the standard answer (Age of Empires, StarCraft) and the predecessor
proved it works here: a 20 Hz fixed tick, 3 ticks of input delay, commands only
over the wire, FNV-1a checksums every 100 ticks to detect desync.

Lockstep's hard requirement is that every peer computes the same thing from the
same inputs. The predecessor honoured this by restricting per-tick simulation
maths to `+ - * /` and `Math.hypot`, avoiding trigonometry, `Math.pow`,
`Math.random` and `Date`, and deriving all RNG streams from
`(seed, salt, index)` so that no PRNG state ever had to be serialized.

That discipline is correct for the simulation. Extending it to **map generation**
would be crippling: hydraulic erosion over a million cells is exactly the kind of
code that wants `Math.sqrt`, `Math.pow`, possibly the GPU — and a single
last-bit difference in one droplet's path cascades into a different continent.

## Decision

We keep deterministic fixed-tick lockstep for the simulation, and we split the
determinism requirement in two:

**The simulation must be reproducible.** Per-tick code uses only `+ - * /`,
`Math.sqrt` (exactly specified by IEEE-754), comparisons and integer arithmetic.
No `Math.hypot` — unlike `sqrt` it is not bit-specified and engines differ.
No trigonometry, no `Math.pow`, no `Math.random`, no `Date`. RNG streams are
derived from `(seed, salt, index)`, never stored, so a JSON snapshot resumes
bit-identically (see `terrain/rng.ts`).

**The map is identical by IDENTITY, not by reproducibility.** The authoritative
terrain is a content-hashed bake (ADR 0005), verified by SHA-256. The generator
that produced it may use whatever maths it likes. Anything RE-DERIVED from the
bake at play time — hydrology, biomes, scatter, navigation — is back under the
reproducible rule, because each peer runs it independently.

The generator is nonetheless written to be deterministic where that is free
(seeded RNG throughout, `Math.sqrt` only). Not for correctness — for testability,
and so that rerolling a recipe reproduces the landscape the author saw.

## Consequences

- Bandwidth stays flat as unit counts grow.
- Erosion is unconstrained: seconds of floating-point work, a GPU path later if
  wanted, with no risk to multiplayer correctness.
- Two rules now coexist, so every module has to be clear about which side of the
  line it is on. Each terrain module says so in its header comment.
- A map transfer is required before a match can start, where the predecessor
  simply inlined the map. ADR 0005 covers why that is a win regardless.

## Known limitations

The predecessor's relay had three weaknesses to fix when the server is built,
recorded here so they are not rediscovered:

- **All-wait stalling.** A tick was broadcast only once every connected client had
  submitted, with no deadline. One slow client blocked everyone indefinitely; the
  only escape was its socket closing, up to 60 s later. Needs a submit deadline
  and adaptive input delay.
- **Unbounded command arrays.** `submitCommands.commands` had no `.max()`, so a
  client could push an arbitrarily large batch, bounded only by a 64 MB payload
  cap. A per-tick command cap existed in the schema but was never wired up.
- **Pause-on-absence is griefable.** Pausing the whole match whenever anyone drops
  is playable for two players and a liability for eight. An away timeout with AI
  takeover reuses the same seat/token machinery.
