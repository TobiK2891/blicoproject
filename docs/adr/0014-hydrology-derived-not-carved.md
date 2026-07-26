# 14. Hydrology is derived, never carved

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor authored rivers as Catmull-Rom curves and lakes as fBm blobs, then
**carved them into the terrain**. That needed a monotone bed-level pass to stop
land poking up through the water surface mid-river, and it could not guarantee that
a river actually ran downhill — the curve was drawn first and the terrain bent to
suit it.

Blico 2 needs rivers that are consistent with the terrain by construction, and it
needs them re-derivable on every peer from the bake alone (ADR 0005). Those two
requirements turn out to be the same requirement.

## Decision

Water is computed from the heightfield and **nothing is carved into it**.

1. **Priority-Flood depression filling** with an ε increment (Barnes et al. 2014).
   Outlets are the map border and everything at or below sea level. Afterwards
   every interior land cell has a strictly downhill path to an outlet — so no river
   can flow uphill or dead-end in a pit, by construction rather than by repair.
   The depressions that got filled **are** the lakes.
2. **D8 flow directions** on the filled surface, steepest descent per unit distance,
   with the lowest neighbour index winning ties so the result is deterministic.
3. **Flow accumulation** by in-degree peeling — O(n) and exact, no elevation sort.
   `acc` counts upstream **land** cells inclusive; discharge leaves the land at the
   shore rather than accumulating into the sea, so the number means exactly what
   the river threshold is expressed in.
4. **Rivers** are cells whose catchment exceeds a threshold, traced from each head
   downstream into the sea, a lake, or a cell an earlier trace claimed — which is
   precisely a confluence. Half-width grows as √(catchment ratio), matching how real
   channels scale.
5. **Lakes** are connected components of fill depth, with a flat surface at the
   fill level.
6. **Moisture** combines regional humidity noise, proximity to water (a two-pass
   chamfer distance transform) and upstream flow, dried out by altitude.
7. **Wetlands** are the floodplains of a seeded ~20 % of the water bodies: land
   within a flood height of that body's surface, on ground flat enough to hold
   standing water. Computed here rather than in the biome pass because "marsh" is a
   drainage property, not a local one — see [ADR 0015](0015-procedural-scatter.md).

**Why nothing is carved:** this module must be a pure function of the baked
heightfield. If rivers carved the terrain, re-deriving from the carved result would
produce a *different* network each time, and two peers would disagree. Instead a
river ribbon is drawn 1.5 m below the local thalweg that erosion already cut, and a
lake surface sits at its fill level — which is above the ground by definition.

> **Correction, 2026-07-26.** The sentence above is wrong about rivers, and the
> implementation that followed it shipped invisible ones. Erosion cuts a VALLEY tens
> of metres wide, not a channel; the ground at the flow line is simply that valley's
> floor, so a surface 1.5 m below it is buried inside the terrain. The ribbon is now
> drawn 0.4 m ABOVE the ground (`RIVER_SURFACE_RISE`), with a running-minimum pass
> downstream so it can never appear to flow uphill where a sub-threshold basin makes
> the raw terrain climb again. The decision itself — that hydrology is derived and
> nothing is carved — is unaffected; only this detail of how the surface is placed
> was wrong. `hydrology.test.ts` now asserts that the surface is at or above the
> ground, which is the check whose absence let this ship.

The river threshold is **absolute in catchment cells**, so a slider value means the
same channel SIZE on every map footprint rather than the same channel COUNT. The
per-footprint *default* shifts instead (`RIVER_DENSITY_BY_SIZE`), because a 4 km map
has no catchment large enough to feed a river system.

Determinism: only `+ - * /`, `Math.sqrt`, comparisons and integer arithmetic. The
threshold is rounded to an integer and `acc` is an `Int32Array`, so a boundary cell
can never flip between peers. `Math.log` is avoided in the moisture term — the
upstream saturation uses the rational `a / (a + k)` instead.

## Consequences

- Rivers are guaranteed downhill and guaranteed to terminate somewhere real. Both
  are asserted by tests, along with "total discharge equals land area".
- Sculpting reroutes the rivers, because height overrides are applied before this
  stage (ADR 0006).
- Nothing river-related is stored, so the bake stays minimal.
- The fill is the most expensive stage (~50 % of hydrology), hence its weight in the
  progress report.
- A river's visual bed is only as good as the valley erosion cut. With erosion off,
  ribbons sit in shallow depressions.

## Known limitations

- D8 confines flow to eight directions, which produces slightly angular channels on
  gentle ground. D-infinity would smooth it at some cost.
- No river ordering (Strahler/Shreve), so "major river" is expressed as peak
  catchment rather than a stream order.
- The moisture weights (0.35 regional / 0.45 proximity / 0.20 upstream) are tuned by
  eye against the biome mix, not derived from anything.
