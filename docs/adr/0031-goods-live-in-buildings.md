# 31. Goods live in buildings, the pool is derived, and food is only edible from a warehouse

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

Every strategy game has a resource counter. The obvious implementation is one per player,
or one per settlement: an integer that production adds to and spending subtracts from.

It is also the implementation that makes storage buildings decoration. If wood is a number
on the settlement, a Log storage is a building that raises a cap — and there is no
difference between a full shed next door and a full shed across the map.

## Decision

**A good exists in exactly one place: `Building.stock`.** There is no pool. A settlement's
totals are a sum over its buildings, computed when something asks and never stored
(invariant 5).

That is not austerity for its own sake. It makes two rules ONE rule each instead of a rule
plus a cached total that can disagree with it:

- **Wood is spendable from anywhere.** A log in a Log storage is as good as a log in the
  Camp, so construction draws on the whole settlement.
- **Food is only edible from a Warehouse or the core.** Food in a Collector hut is not yet
  food anybody can be fed with.

**The second rule is the one the economy hangs on.** It is what gives the Transporter job
something to do, and it is why a settlement can go hungry beside a full fishing shed. Both
halves live in one predicate, `distributesFood`, read by upkeep, by `buyFamily` and by the
transporter's own destination search — so there is no second opinion about where food
counts.

**Storage acceptance is keyed on the PAIR (good, producing job).** A Collector hut and a
Fishing hut both hold food and are still different buildings, because each takes it from one
job only. `from: null` means "from anywhere", which is what separates a general store from a
specialist one — and it is precisely why a Warehouse and the core are the only places a
settlement can eat from.

**Wood is reserved at PLACEMENT, not on arrival.** `placeBuilding` removes the logs from the
source store immediately, and `Building.owed` counts the TRIPS still to make. So the wood
cannot be double-spent and cannot evaporate when a lumberjack empties the shed it came from;
the hauling is honestly an animation that gates `progress`, and `cancelBuilding` refunds.

**A baker carries three loaves where everyone else carries one.** The amount is DERIVED from
the job (`carryAmount`) rather than stored per family — a fourth integer for one job's sake
— which keeps it out of the state and out of the checksum.

## Consequences

Every "can I afford this" question is a scan of the settlement's buildings. At the scale the
rules permit — 16 settlements × 40 buildings — that is 640 records of integer addition, and
it is asked a handful of times per tick rather than per family. Measured in
`sim/budget.test.ts`; if it ever stops being negligible the fix is a cached total on the
RUNTIME with a revision counter, never in the state.

A settlement can be rich and starving at the same time, and the panel has to explain that.
The goods bar shows totals; the reason food cannot be eaten is that it is in the wrong
building, which is legible only if the player understands the rule. That is a real teaching
burden and it is the point of the mechanic — it is what makes a Warehouse worth building and
a Transporter worth employing.

A `buySettlers` party is charged the supplies it will put down (`CARRIED_WOOD` +
`CARRIED_FOOD`). The plan listed only the five idle families, and that alone is an exploit
rather than a simplification: `foundSettlement` creates those supplies out of nothing, so a
free party would be a wood press — buy, found, collect, repeat.
