# 11. One generator model with a waterline slider, not two modes

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Blico 2 has to produce both open ocean with islands and a continuous inland
landscape. The obvious implementation is two generator modes with separate
parameter sets. The obvious cost is two code paths, two sets of tuning, two
surfaces to test, and a discontinuity at the boundary — you cannot slide from one
to the other.

## Decision

**One pipeline. A single waterline parameter decides what is water.** High leaves
only peaks above the surface (archipelago); mid gives a coastal landscape with
bays; low exposes a continuous landmass with no sea at all. No modes, no branches.

The waterline is expressed on the **normalized continental field (−1 … 1), not in
metres.**

This is the part that took a measurement to get right. The first implementation
used metres, and it was wrong in two compounding ways:

1. **It fought the relief amplitude.** Land existed where
   `plainAmp · landT² > seaLevel`. Lowering `reliefHeight` therefore drowned the map,
   and a waterline of 80 m against a 46 m plain amplitude left 6 % land.
2. **It depended on the seed's luck.** A 4 km map whose extent happened to fall in
   one trough of the continental noise came out as open ocean at default settings.

The fix is to normalize the continental field against **its own distribution**
before applying the height profile: a 512-bucket histogram, with the 1st and 99th
percentiles mapped to −1 and +1 (percentiles rather than min/max so one freak spike
cannot squash the field). A waterline of 0 then means "roughly half the map is
land" on every seed and every footprint, and the slider is monotone across its
whole range — which is asserted by a test.

The map border is blended to the field floor (−1.25), which is below every
waterline the range allows, so an ocean frame is guaranteed at any setting.

## Consequences

- One code path, one set of parameters, one thing to test.
- The slider is predictable: the same value means the same land fraction anywhere.
- The generator needs **two passes** — one to build the field and measure its
  distribution, one to apply the profile. Warped coordinates are cached between
  them (3 × 4 MB on the largest map) rather than recomputed.
- A small map is therefore **not** a literal crop of a large one: normalization is
  global. Predictable behaviour is worth more than exact self-similarity here.
- Elevations are still metres everywhere else, so the snow line and the beach
  height stay plain absolute altitudes.

## Known limitations

- Because normalization is global, editing the map size changes the whole
  landscape rather than revealing more of it.
- The percentile clip is fixed at 1 %. On a field with a genuinely bimodal
  distribution (two plateaus at different heights) the midpoint lands in the empty
  middle and the waterline behaves less intuitively.
