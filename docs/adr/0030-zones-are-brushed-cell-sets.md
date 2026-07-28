# 30. A zone is a brushed cell set on a finer grid, and planting is a layer over it

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

A job needs somewhere to be done. The cheap answer is a radius around a building — one
centre and one number, nothing to store. The expensive answer is a free-form area the
player paints.

`sim/context.ts` also carried a deliberate narrowing: the simulation was handed
walkability and elevation but NOT the biome field, and the header said why — a narrow
input makes it impossible for the biome pass to influence the search graph.

## Decision

**A zone is a set of cell indices, painted freehand.** That is what lets a wood follow the
shape of the wood rather than the shape of a box, and it is why the snapshot run-length
encodes the set exactly as `explored` already does — a brushed area is long runs of
consecutive cells, so RLE is a good fit rather than a hopeful one.

**Zone cells are 8 m — half a navigation cell.** The first version used the 16 m nav grid
and it was too coarse to brush a wood with: a stroke could not follow a treeline or keep
out of a river bend without spilling into it, so the shape a player drew and the shape they
got were visibly different. `zones/grid.ts` is the only module that knows the subdivision.

What that costs, measured rather than estimated:

| | 16 m | 8 m |
| --- | --- | --- |
| Cells in a full 250 m zone | ~770 | ~3 070 |
| Derived owner map, largest map | 4 MB | 16 MB |
| Validating one brush stroke | 1.4 ms | 5.5–8.2 ms |

A stroke is now the most expensive single command in the game, at about a sixth of a tick.
4 m cells would be another 4× on all three rows, which is a memory decision rather than a
resolution one and was deliberately not taken.

**Biome and water are still sampled per NAV vertex.** A zone cell takes the values of its
nearest one, which is correct rather than a compromise: the terrain genuinely has no detail
below 16 m, so interpolating would invent information the heightfield does not carry. What
the finer grid buys is the SHAPE of the selection, not finer terrain — and conflating those
is how someone would later "improve" this by interpolating a biome.

**`SimContext` now carries `biome` and `treeDensity`** (~2 MB on the largest map), because
every zone validity rule is a statement about what ground is good for. The guard
`sim/context.ts` documents still holds, and the distinction is worth stating: biome is
CARRIED but never reaches `buildPathGrid`, so it still cannot influence the search graph.
The narrowing was about one specific dependency, not about ignorance in general.

**A cell belongs to at most one LAND USE, and planting is not one.** Every other kind says what
ground is FOR, and two of those cannot both be true — a cell is a wood or a field, not both.
Planting is something done TO ground already in use, and the case that makes it obvious is the
managed wood: a Deforestation zone and a Reforestation zone on the same cells, a lumberjack
felling and a forester replanting, sustaining itself. Forcing them apart made that impossible to
express, so a nursery may share with any kind whose own rules do not contradict a tree standing
there — everything except a field (whose rule is "no trunk within 16 m"), water, and another
nursery (one tree per cell is the density cap). `mayShare` is the table, and it is symmetric so
the answer cannot depend on which kind the player brushed first.

The owner map therefore has two layers, and only one of them is an array: the exclusive kinds keep
the `Int32Array`, and nurseries get a `Map`. A second array would double a 16 MB allocation for a
layer that is usually empty and never dense, where the Map holds thousands of entries against the
array's million — and costs nothing at all in a match with no forester.

The rubber takes **both** layers. It has no kind of its own, so "clear this ground" is the only
meaning a player can predict.

Enforced against the derived map rather than stored. The staleness check is **array identity** — `state.zones` is always
replaced, never mutated — which detects any change to any zone including one that leaves
the zone COUNT unchanged. A count comparison would silently miss cells added to an existing
zone, and the symptom would be one peer allowing a paint the other refuses. That makes
copy-on-write load-bearing rather than merely tidy.

**A stroke paints what it legally can.** Unlike every other command, `paintZone` is not
all-or-nothing: cells that are unsuitable or already zoned are skipped, and the command
fails only when nothing at all could be painted. A stroke crossing a shoreline behaves the
way a paint tool is expected to.

**A stroke touching an existing zone of the same kind extends it**, and only ever the lowest-id
one touched. Absorbing several would have to reconcile whatever they each hold, and leaving two
same-kind zones adjacent costs nothing. "Touching" is asked on the stroke's OWN layer, so a nursery
merges with a nursery and never tries to extend the wood underneath it.

**Gathering GROUND holds one worker per fixed area** — a forager per 100 cells, a fisher per 50
(`CELLS_PER_WORKER`), counted across every zone of the kind the settlement owns rather than one
zone at a time. Per zone was wrong for the case the rule matters most in: a fishing zone is water
within reach of a bank, so a lakeshore comes out as several disconnected strips whatever the player
intended, and three 40-cell strips supported nobody while one 120-cell strip supported two — same
water, same walk. Pooling can only ever be more permissive, because `floor(a + b) >= floor(a) +
floor(b)`; what it stops is throwing every remainder away. Foraging and fishing draw on a stock the ground replenishes and the
simulation does not model, so without a limit the optimal play is one small zone with twenty
families in it. The cap makes AREA the input: more food means more ground, which means
brushing more of the map and defending it.

The other four kinds need no cap because they already have one — felling and planting are
bounded by the trees actually there, and a field by its own ripening clock. **That last clause is
the one clause of this ADR that has since been overturned, by
[ADR 0034](0034-a-field-is-worked-in-parcels.md):** a ripening clock bounds how fast a field pays
and never bounded how many families could stand on it, so a field in fact had no cap at all and a
second farmer was wasted rather than refused. A field is now cut into 50-cell parcels and its cap is
their count — per zone, not pooled as the gathering kinds are, because pooling would put two farmers
on one parcel. A pasture is
unbounded and left so deliberately, because wool buys families and a second limit on
population growth would compound with the housing one.

It is a **floor**, not a rounded-up minimum: "one per 100 cells" is a density, and 99 cells that
supported one worker would break it. So a settlement with less than an 80 m square of foraging
ground supports nobody on it, which the panel says out loud — and says settlement-wide, because a
row claiming "1 of 1" beside a zone that would still accept a worker is the panel and the
simulation disagreeing where the player looks for the rule.

**A field needs 16 m from the nearest trunk, where foraging needs a tree within 20 m.** One constant
served both, on the grounds that two could leave ground qualifying as both or as neither. Half that
risk is real: `FIELD_CLEARANCE <= TREE_REACH` leaves a band that is wooded AND ploughable, which is
a choice offered to the player, while the other order would leave a band that is neither and refuse
everything for a reason nothing states. So they may differ in one direction only and a test asserts
it. 20 m for a field was unbuildable in practice — at 13 m natural spacing a single trunk two cells
beyond the clearing refused the whole strip, and the player had already felled everything they could
see.

## Consequences

Two grids in one simulation is a real cost, and it is paid for one reason: a zone is the
one thing a player draws freehand, and drawing is the only interaction where the raster's
coarseness is something they can see.

The two conversions are easy to get wrong in a way nothing catches. A `workCell` read on the
nav grid puts a worker at a QUARTER of its true distance from the store — a wrong travel
time rather than a crash, so no test fails and no type complains. It happened four times
during the conversion and each was found by a test asserting a CONSEQUENCE (which store a
lumberjack picks) rather than the value itself. `step/jobs/where.ts` exists to make the
conversion available from one place.
