# 34. A field is worked in parcels, and the crop is a deadline

- **Status:** Accepted
- **Date:** 2026-07-28

## Context

A field held one crop stage for the whole zone. So a second farmer on a 150-cell field sowed the
same ground the first one had just sown, waited on the same clock, and reaped the same harvest —
three families producing what one produced. The design wants **50 cells per farmer**: he sows them,
ripens them and reaps them, and the field is partitioned so that two farmers never touch the same
earth.

[ADR 0030](0030-zones-are-brushed-cell-sets.md) capped the four gathering kinds by area and said of
the rest:

> The other four kinds need no cap because they already have one — felling and planting are bounded
> by the trees actually there, **and a field by its own ripening clock.**

That last clause is what this ADR falsifies. A ripening clock bounds how *fast* a field pays; it
never bounded how many families could stand on it, and the honest reading is that the field had no
cap at all — the second farmer was not refused, he was wasted.

Two facts found while measuring, both pre-existing and both fixed here because the crop clock
forced the question of *which* clock anything is measured against:

- **Trees matured while the match was paused.** `step()` incremented `tick` before its
  `if (next.pause) return next` guard, and `grownPlanted` compared against `state.tick`. ADR 0033
  states the opposite as a consequence.
- **`fedTick` had the same shape and a worse consequence.** `consumeFood` sits behind the guard so
  `fedTick` stopped, while the comparison against `state.tick` did not — so a two-minute pause made
  every family instantly hungry and emptied the granary on resume.

## Decision

**A field is partitioned into 50-cell parcels, in the order its own cell list runs.** Parcel `p`
owns cells `[p·PARCEL_CELLS, …)` of `zone.cells`, and the last parcel absorbs the remainder.
`PARCEL_CELLS` lives in `protocol/limits.ts` beside `MAX_PARCELS_PER_ZONE`, so the game rule and the
wire bound cannot drift apart (invariant 10).

**The count is `max(1, floor(cells / 50))`, not `ceil`.** The parcel count IS the worker cap, and
`ceil` would put two farmers on a 60-cell field at 30 cells each — against the 50 that was asked
for. `max(1, …)` is what keeps every non-empty field workable, including the 16- and 25-cell fields
the economy tests use. This contradicts ADR 0030's floor-not-ceiling density argument rather than
borrowing it: there, a remainder that supports nobody is the point, because area is the input a
player controls; here, a field the player has painted must be workable by somebody.

**The crop is a deadline, not a countdown.** `Zone.ripeAt` is one integer per parcel — the tick it
comes ripe on, `0` for bare earth — and `stageOf` derives the stage from it. This is ADR 0033's
argument applied a second time: a countdown is a write per parcel per tick *and* replaces
`state.zones` every tick, which is what the array-identity memoisation in `zoneMapFor`,
`plantedSetFor` and `felledSetFor` detects staleness by. It also deletes `sim/step/fields.ts` and
its call in `step()`: there is now no per-tick crop pass at all, and a parcel still ripens with
nobody assigned to it, which is the property that module existed to provide.

**Nothing derivable is stored.** The parcel *list* is a function of `cells`, so only the per-parcel
deadline is state. `fitParcels` re-aligns the array whenever the cell set moves — keeping entries by
index, padding with `0`, dropping the tail — and the snapshot decoder runs the wire array through it
too, so a payload is data to reconcile rather than a length to trust. Non-field kinds share one
frozen `NO_PARCELS`, so a match with no fields allocates nothing and the field stays non-optional
for the checksum and the snapshot.

**A world clock, `GameState.grownTicks`, incremented after the pause guard.** Every "how long since"
comparison now has to say which clock it means, and there are two:

| Field | Clock | Why |
| --- | --- | --- |
| `ripeAt` | world | A pause stops the crop, exactly as the deleted per-tick pass did. |
| `plantedTick` | world | A sapling must not mature while paused. |
| `fedTick` | world | Same bug, and the one with teeth. |
| `lastPauseTick` | **relay tick, unchanged** | The cooldown measures real elapsed time on purpose. On a clock that stops while paused, a player could pause, wait, and pause again for free. |

**Crowding for a field is per zone, and gathering still pools.** `crowdingOf` dispatches on the
kind: a field's cap is its own `parcelCount`, because pooling would let a second farmer onto a
one-parcel field on the strength of a *different* field's spare ground, and both would then sow the
same fifty cells. `CELLS_PER_WORKER[Agriculture]` stays `0` and `workerCapOf` is untouched, so no
number surfaces in the panel that no rule uses.

**The renderer buckets per (zone, stage).** A field's crop fingerprint used to move three times per
~160 s cycle, and `cropLayer.set()` disposed every mesh of every field on each move. Per parcel it
moves 3×N times — on a large field roughly one full rebuild a second, some 12 000 placements and
49 000 ground samples for a change that touched 50 cells. One bucket per (zone, stage) rebuilds only
what moved.

## Consequences

**A field scales with its area, which is what was asked for.** One farmer on one parcel is
unchanged: sow 30 s, ripen 60 s, reap 30 s. A 150-cell field now supports three farmers at three
times the output. `RIPEN_TICKS`' own rationale — "two fields per farmer is the answer a player is
meant to arrive at" — survives as two *parcels*, which is the same answer on ground the player no
longer has to paint twice.

**Output per farmer is a range, not a number.** Parcels are cut in scan order, so the far parcel of
a field is further from the store than the near one, and two farmers on one field will not report
the same rate. That is a consequence of geography and it is deliberate — the alternative is
assigning parcels by distance, which would re-cut them every time a store is built.

**A repaint re-cuts the strips.** Painting 20 cells onto a 130-cell field moves the boundary of
every parcel after the ones that were extended, so a farmer can find himself on a neighbouring
parcel — resolved by `pickFarmCell`, with the lower-id family keeping a contested parcel so a
repaint moves exactly one farmer rather than sending both back and forth. What is *not* re-cut is
the ripening: `fitParcels` keeps entries by index, so a ripe parcel 0 is still ripe afterwards.

**Version numbers.** `SIM_VERSION` 14 for the ripening rule and the world clock;
`SNAPSHOT_FORMAT_VERSION` 2 for the changed slots. The golden run was extended with a two-parcel
field and two farmers, made to pass on the named behaviour, and only then re-baselined — a digest
that moves because the version is hashed into it proves nothing.

**A pause now freezes crop, tree growth and hunger together**, and ADR 0033's claim that it already
did becomes true.

## Known limitations

**Parcels can be geographically disconnected.** They are cut from the cell list in scan order, so on
a crescent or L-shaped field one parcel can be two patches with the other parcel's ground between
them. No erase is needed to produce it; painting the shape is enough. It costs walking, not
correctness.

**A field's cap is not pooled, and fishing's is.** Two 30-cell fields therefore support two farmers
where two 30-cell fishing strips support one fisher between them. Both are right for their own
reason — ADR 0030's pooling exists because a lakeshore comes out as strips the player did not choose
— but they are opposite rules on adjacent rows of the same panel, and the panel does not explain it.

## The option that was nearly free

**One field zone per parcel**, and no new state at all: a player paints a 50-cell field per farmer,
and `MAX_ZONES_PER_SETTLEMENT` 12 → 24 is one constant, since `MAX_ZONES_PER_MATCH` is derived from
it and consumed once. No `ripeAt`, no `grownTicks`, no checksum line, no snapshot slot, no renderer
change. It was cheaper than what was built and it is worth recording as such.

It loses on ADR 0030's own merge rule: **a stroke touching an existing zone of the same kind extends
it.** Two adjacent fields cannot be painted at all. A player would have to leave a deliberate
one-cell gap between every strip, and an erase that reconnected two fields would silently merge
them into one — at which point the parcelling the player had built by hand is gone and a farmer's
work vanishes with it. Partitioning has to be automatic, or it is not a feature.
