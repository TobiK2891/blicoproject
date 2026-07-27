# 26. A pad change relabels navigation completely, and scatter therefore depends on sim state

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

Founding a settlement levels a plateau. It is the first and only runtime change to
terrain elevation (ADR 0010), and `pads.ts` was written for exactly this — quantising
every field to 0.25 m specifically so pads can live in the simulation state and feed
the checksum. Until now it had no callers at all.

The question is what has to be re-derived afterwards, and how much of it can be a local
patch.

## Decision

A pad is stored (inside its `Settlement`); everything derived from it is not. What gets
re-derived, and at what cost:

| | scope | cost |
| --- | --- | --- |
| effective heights | `terrainHeightAt(field, pads, x, z)` | per query, O(pads); irrelevant at ≤ 64 pads |
| `walkable` | the pad rectangle plus its blend margin | ~40×40 cells |
| `pathGrid.walkable` | the same cells, re-aggregated 2×2 | ~400 nodes |
| **`pathGrid.region`** | **relabelled completely** | O(size²), ~1 M cells ≈ 5–10 ms |

**The full relabel is the decision.** A local patch is enough for walkability and
wrong for connectivity, because a plateau can **join** two regions (it levels a steep
saddle) *and* **split** one (its raised edge becomes a wall) — sometimes both, from one
pad. Region labels are global by nature. It is a pure deterministic function of
`pads` + bake and a rare event, bounded above by the per-player pad cap of 8, and it is
**measured in `sim/budget.test.ts` rather than estimated**.

**Scatter therefore depends on simulation state.** ADR 0015 recorded as a known
limitation that "scatter has no notion of clearance around buildings"; founding makes
that acute — trees standing inside a levelled plateau. The fix is that the scatter
consumer discards candidates inside a pad rectangle plus margin, which means
`ScatterLayer` is handed the pad list and must be invalidated when it changes. This is
worth writing down because it inverts a previously clean dependency: vegetation used to
be a function of the bake alone. It stays deterministic, because pads are state and
therefore identical on every peer.

Validation for `foundSettlement`, cheapest first: the unit exists and belongs to the
sender · the unit is **idle** (`path.length === 0`) — mid-walk the location would be
ambiguous · the ground is walkable and suitable · minimum 96 m to every existing pad,
so plateaus cannot overlap · `padCount < MAX_PADS_PER_PLAYER (8)` · at most **one pad per
tick match-wide**, so one command cannot multiply the relabel within a tick.

A settlement is also a **vision source** with a small fixed radius. Without that the fog
closes again as soon as the group walks away, which looks broken when there is a building
standing there.

Three things follow on the render side:

1. `TerrainMesh.markDirty(padRect)` rebuilds the chunks under the plateau, and the match
   view's `groundAt` switches from `sampleHeight` to `terrainHeightAt(field, pads, …)`.
   There is deliberately exactly **one** such call site, so that switch is a one-liner.
2. `padLayer` places the procedural placeholder block at `pad.level`.
3. The minimap's base image shades the ground, so a levelled plateau has to be
   re-shaded or the panel keeps showing a hill that is no longer there.

## Consequences

- The whole coupling — state → derived terrain → navigation → scatter → chunk geometry →
  minimap — is exercised by one small command, which is why founding was built before
  the fog: debugging three couplings is much easier when half the map is not hidden.
- `pad-determinism` is a required test, and it has two halves: applying the same pad
  twice to a fresh context gives bit-identical `walkable`, `pathGrid.walkable` and
  `pathGrid.region`; and applying a pad then rebuilding a context from scratch with the
  same `pads` array gives the identical result. That second half is what catches
  "incremental ≠ from-scratch", and without it the settlement desynchronises eventually.
- `step` compares `runtime.terrain.padCount` against the settlement count to notice a
  change, and the renderer polls a revision counter rather than listening for an event —
  so a frame falling between the tick and the event cannot draw a levelled pad with the
  old ground under it.
- Verified over the network: a settlement founded from one window produced a pad at
  level 7.25 m (quantised), rebuilt the runtime terrain, refused a second attempt for
  minimum distance, and produced no desync afterwards.

## Known limitations

- 5–10 ms for the relabel on the largest map is a visible fraction of a 50 ms tick. With
  eight players founding in quick succession that is eight separate relabels, serialised
  by the one-pad-per-tick rule — so it is spread rather than summed, but it is not free.
- The placeholder building is procedural geometry, not a model. Deliberate: 0 bytes, no
  attribution line, player colour for free, and it *looks* like a placeholder, which is
  honest.
- Nothing reclaims a pad. There is no demolition, so `padCount` only rises.
