# 27. An employed family is a record, and its figure is an animation

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

The economy needs people who walk to work, work, and carry something back. The obvious
implementation is that each of them is a `Unit`: it has a position, it paths, it moves,
it is selectable. That is what the predecessor did, and it is what makes an RTS
population expensive — every worker is a per-tick path query, a vision source, a
selection candidate and a row in the checksum.

At the scale these rules permit — 8 players × 2 settlements × 20 families is 320
workers — that would be 320 path queries per tick against a per-tick expansion budget
sized for sixteen orders, and 320 vision restamps against a `stampVision` that already
costs 0.4 ms per moving source.

## Decision

**A working family is a record with a phase and two timers. It is not a unit.**

It has no position. Where its figure IS comes from three things already in the state:
the two endpoints of the leg it is on, and how far through the leg `workTicks` says it
is. So a tick with two hundred working families is two hundred integer decrements —
measured at 0.005 ms for the field pass and 0.003 ms for upkeep at full scale, against
a 50 ms tick.

The consequences, all deliberate:

| | |
| --- | --- |
| **No pathfinding per tick** | ONE `findPath` at assignment, which yields a DURATION rather than a route. Both endpoints are fixed for the cycle, so the query is genuinely stable — unlike `Unit.path`, whose start moves. |
| **No vision** | A settled player therefore has NO moving vision sources at all: the settler party is consumed by the founding, and workers are not units. That is what makes a 500 m settlement vision disc affordable — it is stamped once and then skipped. |
| **Not clickable** | A family is addressed through its settlement's panel, which is where its job is set anyway. Picking 320 figures would also mean 320 hit volumes. |
| **The figure is a rendering concern** | `match/workers/` re-derives the walked route from the stored endpoints and interpolates along it. Client-side, cached per family and direction, thrown away when the assignment changes. |

**One figure per family, where a settler party draws three.** A party is fifteen figures
because everybody is travelling; a working family sends one person out and the rest are
at home. That reading happens to be the measured choice too: at the ten skinned draw
calls a figure costs (`characterLayer.ts`), three per family would put a two-settlement
player at ~1 200 draws, which is the same order as the entire banded terrain.

**One walk has exactly one clock, and it is the leg's own.** A figure's position is
`phaseTicks` measured against how long THIS leg lasts, and the bug that made the rule
explicit is worth recording: a builder's haul read the work cycle's `travelTicks` and
`workTicks`, which for a builder are 1 and 0, so the fraction walked was always 1 and the
figure sat at its destination for the whole leg. The haul looked like teleporting between
the store and the site — the same mechanism as every other job, drawn from the wrong
numbers. `haulPhaseTicks` is now exported from `step/construction.ts` and the renderer
divides by it, so the animation and the phase advance cannot disagree about how long the
walk is. Two clocks for one motion is the defect; one clock, owned by the simulation, is
the rule.

**A figure stands at the thing it is working on, and at the EDGE of a building.** Three placements
that all used to be a centre, and all three read as a bug rather than as an abstraction:

| | was | is |
| --- | --- | --- |
| Delivering a good | the building's centre, so the figure stood inside the model | the circumscribed circle's edge (ADR 0029) facing the way it came |
| Felling | the middle of the 8 m work cell, up to 5.6 m from the tree that vanished | 1.2 m from the trunk `nextFelling` chose, facing it |
| Planting | the middle of the cell | at the point the sapling will occupy |

The felling one is only expressible because the tree is derivable: `workSpotOf` asks the simulation's
own `nextFelling` restricted to the family's cell, so the tree the figure walks to is the tree the
simulation takes rather than a guess that happens to agree. A guess would need maintaining by hand
and would drift the first time either side changed.

And a leg with no length is not a walk: every family lives in the Camp until it is upgraded, so a
builder fetching wood from its own home has both ends of the outbound leg at the same door. Drawing
it as a walk sent the figure through the middle of the building and, once that was fixed, played a
walk cycle on the spot like a treadmill. It stands idle instead, which is what it is doing.

## Consequences

The route the client draws is **not** stored and not checksummed, so a peer that
re-derived it slightly differently would draw a figure walking a marginally different
line and nothing would desync. That is the right failure mode, and it is why the route
may be re-derived with a full `findPath` on the client while the simulation keeps only
`travelTicks`.

A family therefore cannot be ordered to move. Relocating one is `relocateFamily`, which
changes where it lives, not where it is standing. If a later scope needs a worker that
can be individually commanded — a soldier — that worker is a `Unit` and pays a unit's
costs; this ADR is about the ones that do not need to be.

The honest gap: a family's figure is drawn at its interpolated position with no
collision or separation, so two families walking the same route overlap. Units get
`separateUnits`; figures deliberately do not, because separation is simulation state and
these positions are not.
