# Architecture Decision Records

Short, numbered records of the significant architectural choices in Blico 2, in
Michael Nygard's format. See [ADR 0001](0001-record-architecture-decisions.md) for
the process and [`0000-template.md`](0000-template.md) to start a new one.

**An accepted ADR is immutable.** A reversal is a new ADR; the old one's status
changes to `Superseded by …` and that is the only edit it ever receives.

**Code cites these numbers.** Comments in `packages/shared/src/terrain/` reference
ADRs where a decision is not obvious from the code, so the numbering is
load-bearing — do not renumber.

## Index

| # | Title | Status | Date |
| --- | --- | --- | --- |
| [0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted | 2026-07-26 |
| [0002](0002-tech-stack.md) | Tech stack | Accepted | 2026-07-26 |
| [0003](0003-monorepo-layout.md) | Monorepo layout with inward-only dependencies | Accepted | 2026-07-26 |
| [0004](0004-deterministic-lockstep.md) | Deterministic lockstep, with determinism from identity | Accepted | 2026-07-26 |
| [0005](0005-map-recipe-and-bake.md) | A map is a recipe plus a content-hashed bake | Accepted | 2026-07-26 |
| [0006](0006-derived-by-default-delta-where-painted.md) | Derived by default, delta where painted | Accepted | 2026-07-26 |
| [0007](0007-asymmetric-maps-with-scored-spawns.md) | Asymmetric landscapes, with fairness made visible | Accepted | 2026-07-26 |
| [0008](0008-continuous-world-space.md) | Continuous world space over a raster terrain | Accepted | 2026-07-26 |
| [0009](0009-heightfield-as-terrain-truth.md) | The heightfield is the single terrain truth | Accepted | 2026-07-26 |
| [0010](0010-build-pads.md) | Build pads are the only runtime terrain change | Accepted | 2026-07-26 |
| [0011](0011-one-model-with-a-waterline.md) | One generator model with a waterline slider, not two modes | Accepted | 2026-07-26 |
| [0012](0012-split-version-numbers.md) | Split transport, simulation and map format versions | Accepted | 2026-07-26 |
| [0013](0013-generator-pipeline.md) | Generator pipeline: noise, erosion, hydrology | Accepted | 2026-07-26 |
| [0014](0014-hydrology-derived-not-carved.md) | Hydrology is derived, never carved | Accepted | 2026-07-26 |
| [0015](0015-procedural-scatter.md) | Biomes are derived and vegetation is never stored | Accepted | 2026-07-26 |
| [0016](0016-hybrid-terrain-shading.md) | Hybrid terrain shading: soft ground, faceted rock | Accepted | 2026-07-26 |
| [0017](0017-i18n-with-interpolation.md) | i18n from the start, with interpolation and pluralisation | Accepted | 2026-07-26 |
| [0018](0018-css-design-tokens.md) | Plain CSS with design tokens | Accepted | 2026-07-26 |
| [0019](0019-non-selectable-ui-text.md) | UI text is not user-selectable | Accepted | 2026-07-26 |
| [0020](0020-proprietary-license.md) | Proprietary license | Accepted | 2026-07-26 |
| [0021](0021-fog-of-war-in-the-material.md) | Fog of war is painted into the world's own materials | Accepted | 2026-07-27 |
| [0022](0022-picking-against-sim-state.md) | Selection and orders pick against simulation state | Accepted | 2026-07-27 |
| [0023](0023-hud-is-a-css-grid.md) | The HUD is one CSS grid with named areas | Accepted | 2026-07-27 |
| [0024](0024-relay-deadline-and-ungriefable-pause.md) | A submit deadline; absence does not pause | Accepted | 2026-07-27 |
| [0025](0025-one-astar-on-a-conservative-grid.md) | One A\* on a conservatively aggregated grid | Accepted | 2026-07-27 |
| [0026](0026-a-pad-relabels-navigation.md) | A pad change relabels navigation completely | Accepted | 2026-07-27 |
| [0027](0027-workers-are-not-units.md) | An employed family is a record; its figure is an animation | Accepted | 2026-07-27 |
| [0028](0028-trees-stay-derived.md) | Trees stay derived; the ones that changed are stored as sets | Accepted | 2026-07-27 |
| [0029](0029-buildings-do-not-change-terrain.md) | Buildings do not change terrain; a footprint is validated as a circle | Accepted | 2026-07-27 |
| [0030](0030-zones-are-brushed-cell-sets.md) | Zones are brushed cell sets on an 8 m grid; planting layers over them | Accepted | 2026-07-27 |
| [0031](0031-goods-live-in-buildings.md) | Goods live in buildings; food is edible only from a warehouse | Accepted | 2026-07-27 |
| [0032](0032-a-second-unit-kind.md) | An explorer is a second unit kind; the kind withholds founding | Accepted | 2026-07-27 |
| [0033](0033-a-planted-tree-stores-its-age.md) | A planted tree stores its age, and growth becomes a rule | Accepted | 2026-07-27 |
| [0034](0034-a-field-is-worked-in-parcels.md) | A field is worked in parcels, and the crop is a deadline | Accepted | 2026-07-28 |
| [0035](0035-one-armed-target-mode.md) | One armed target mode, and a store the player may choose | Accepted | 2026-07-28 |
| [0036](0036-both-palette-halves-carry-the-colour.md) | Both halves of the palette carry the player's colour | Accepted | 2026-07-28 |

## Reading order

New to the project? The decisions build on each other in roughly this order:

1. **0003** what lives where, and the one import rule that keeps it that way
2. **0009** the heightfield, and why the predecessor's vector model was replaced
3. **0011** how one pipeline covers both ocean and continuous land
4. **0013** how a landscape is actually generated, with the measured numbers
5. **0014** how rivers and lakes fall out of the terrain
6. **0005** how a map is stored and shared, and the 5.2 MB problem it solves
7. **0004** why that shape is what makes lockstep safe
8. **0024** the relay: a deadline, absence that pauses nothing, and a pause that cannot be griefed
9. **0025** how units find their way, and why the search grid is deliberately pessimistic
10. **0026** what a settlement changes, and the dependency it inverts
11. **0021** how the world hides itself, and why not with a fog plane
12. **0031** where a good actually is, and the one rule the whole economy hangs on
13. **0027** why the people who work are not units, and what that buys
14. **0030** what a work zone is, and the two grids it forced
15. **0028** how a felled tree can be gone, and a planted one appear, without storing a forest
16. **0033** what one integer per tree buys, and the ADR-0028 price it pays off
17. **0034** how a field is partitioned so a second farmer is worth hiring, and the one clock the world runs on
18. **0032** what a second unit kind cost, and why a capability lives in the kind
19. **0035** how a family is given work, and the one state field a store preference did not need
20. **0036** why both authored greys carry the player's colour, with the numbers

## Relationship to the predecessor

Blico 2 rebuilds the engine of `../Blico`, which kept its own 28 ADRs. Those
records still document that codebase and are worth reading for the parts that
carried over — particularly its ADR 0013 (the three.js renderer) and ADR 0022
(live reconnect and persistence), whose designs are reused here.

Its Catan-like gameplay ADRs (resource nodes, dice, trade, titles, the island map
format) describe a game that no longer exists and have no successor here.
