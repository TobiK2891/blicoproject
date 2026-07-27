# 29. A building takes the ground as it finds it, and a rotated footprint is a circle

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

Two questions arrive together with placeable buildings, and both have an obvious answer
that is wrong here.

**Does a building level the ground under it?** A settlement's pad already does (ADR 0010),
and the same machinery would work per building.

**How is a rotated footprint validated?** A building may face any of 24 directions, and the
honest test for "does it fit" is whether its rotated corners overlap anything.

## Decision

**A building never changes terrain elevation.** A settlement's own pad remains the only
runtime elevation change. The `foundation` state's plinth is extended down to the
footprint's lowest corner, which is what covers the gap on a slope.

The reason is cost, and it is specific: every pad change **relabels the whole coarse
navigation graph** (ADR 0026), because a plateau can join two regions and split another.
A settlement spans a 500 m radius and may hold dozens of buildings, so one pad per
building would be dozens of full relabels — and `terrainHeightAt` is O(pads) and is
sampled per scatter instance, so it would also make vegetation progressively more
expensive as a settlement grew.

**Every simulation rule uses the circle that encloses the footprint.** Computing a rotated
corner needs `cos` and `sin`, which CLAUDE.md invariant 4 forbids in simulation maths
because trigonometry is not bit-specified across engines. So "does it fit", "does it
overlap", "is it inside the settlement radius" and "is the ground level enough" all test a
radius, precomputed per size class as exact quarter-metre literals.

Rotation is therefore **render-only by construction** — not by convention, and not
because no rule happens to read it yet. It provably cannot change any outcome, which is a
stronger statement than a test could make and is why `shared/sim` contains no
trigonometry at all.

The radii are rounded UP to the 0.25 m pad quantum. Up rather than to-nearest: the reserved
circle must never be smaller than the box it stands for, or two buildings could both pass
the overlap test and still intersect on screen.

**The five authored states are two things, not one gradient.** `foundation` means "paid for,
nothing delivered yet" and `finished` means built; the three between them are the build clock
in **even thirds**, one state change every 20 s. The first version cut the clock into quarters
and showed `foundation` for the first of them, which read as a stalled site — the player had
watched every log arrive and the hole in the ground had not changed. Splitting waiting from
working is what makes the model legible: while `owed > 0` a site is a foundation with a builder
walking logs to it, and the moment the last log lands it starts rising and does not stop.

## Consequences

A building on a slope sits on a plinth rather than on a shelf. That is visible, and it is
the intended reading — a settlement levels its centre and builds on the land around it.

The circle is larger than the box it encloses by a factor of √2, so buildings cannot be
packed as tightly as their footprints would allow. Accepted: the alternative is either
trigonometry in the simulation or a rotation-dependent rule, and both are worse than a
slightly generous spacing.
