# 10. Build pads are the only runtime terrain change

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Without resource nodes, harvesting becomes area-based: you cut the forest where it
stands and quarry into the hillside. That invites fully deformable terrain —
mines that dig in, craters, embankments. It is expressive, and it is expensive:

- the height delta layer becomes part of the simulation state and the lockstep
  checksum, so snapshots grow with every hole ever dug;
- the navigation raster and the terrain mesh need incremental rebuilds;
- the bake stops being immutable, which undoes the sharing that ADR 0005 buys.

But buildings genuinely do need level ground. On a 16 m raster with real erosion,
almost no site is flat.

## Decision

**Placing a structure levels a small axis-aligned rectangle and blends it into the
surrounding slope. Nothing else changes elevation during a match.**

```ts
interface BuildPad { x, z, halfX, halfZ, level, blend }
```

- Every field is **quantized to 0.25 m** on creation. Pads live in the simulation
  state and feed the checksum, so their values must be exactly representable and
  identical on every peer.
- `level` defaults to the mean of the footprint's four corners plus its centre —
  cheap, and stable enough that a pad neither floats nor sinks on a slope.
- Where pads overlap, the strongest influence wins — a deterministic **max**, not a
  sum, so two adjacent buildings cannot stack their levelling into a tower.
- `heightWithPads(base, pads, x, z)` is the single composition point; the baked
  raster is never mutated.

## Consequences

- Buildings always stand level, on any terrain.
- The bake stays immutable and shareable.
- The simulation state grows by a handful of numbers per building, not by a raster.
- Only the cells inside a pad's bounds plus its blend skirt need a mesh and navmesh
  refresh — `padBounds()` returns exactly that rectangle.
- Terracing a hillside, digging a mine shaft or cratering a battlefield are all off
  the table. If one of them turns out to matter, it is a new ADR with the snapshot
  cost accepted openly.

## Known limitations

- `heightWithPads` is linear in the pad count. Fine for hundreds; a spatial index
  will be needed if a large match accumulates thousands.
- A pad on a steep slope produces a visible step at its edge. Real engines cut a
  retaining wall; here the blend skirt is all there is.
- Pads are axis-aligned. A rotated building gets a rotated model on an
  axis-aligned pad, which will show at 45°.
