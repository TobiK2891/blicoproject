# 9. The heightfield is the single terrain truth

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor's map model was **vector-based**. An island was a list of
Catmull-Rom control points; elevation was *derived* from the shape:

```
islandHeightAt(p) = verticalScale · smoothstep(distanceToCoastline(p)) · fbm2D(p)
```

Mountains were bumps generated from resource nodes. Rivers and lakes were drawn
curves and blobs, carved into the derived surface afterwards. Every height query
cost a `pointInPolygon` plus a `distanceToPolygon` over every island.

That model cannot express what Blico 2 needs. It has no way to represent a
continuous landmass (everything is an island by construction), no way to sculpt by
hand (the shape is a spline, not a surface), and no way to run erosion or derive a
drainage network — both of which need a surface to operate on. Coastline was the
input and elevation the output; we need the opposite.

## Decision

**Elevation is the primary data.** Coastline, rivers, lakes, biomes, vegetation and
navigation are all derived from it.

- One raster, **16 m per cell**, one constant for the whole project (`CELL_SIZE`).
- Sizes are **2ⁿ + 1 vertices**: 257 / 513 / 1025, spanning 4096 / 8192 / 16384 m.
  The `+1` makes render chunks of 32 cells tile exactly and share edge vertices —
  which is why `(size - 1) % CHUNK_CELLS == 0` and `(size - 1) * CELL_SIZE == extent`
  are both exact, and asserted in tests.
- Samples sit on lattice **vertices**, not cell centres.
- **Sea level is always y = 0.** The waterline parameter is an offset applied
  during generation (ADR 0011), so everything downstream tests `h > 0` for land,
  the ocean plane renders at y = 0, and the snow line is a plain absolute altitude.

**Two-tier detail.** The 16 m raster is the only truth for simulation, pathfinding
and the bake. The renderer adds high-frequency detail **as normals and colour
only, never as height** — a renderer that displaced geometry the simulation could
not see would leave buildings floating and units walking through hillsides.

## Consequences

- A height query is a bilinear array read instead of a polygon sweep.
- Erosion and hydrology become possible at all; they need a surface.
- Sculpting is natural: a brush writes into a raster.
- "Ocean" and "continuous landmass" are the same code path, differing only in where
  the waterline sits.
- Memory is now proportional to area rather than to island count: 4 MB of float per
  1025² field, ×3 during generation for the cached warp coordinates.
- The renderer must chunk and LOD the mesh; a 1025² field is over 2 M triangles at
  full resolution.
- Features finer than a few cells cannot be represented. See the limitation below —
  this bit us.

## Known limitations

- **Sub-cell noise is pure slope.** Generating octaves whose wavelength falls below
  ~4 cells adds no visible shape, only gradient — and gradient decides walkability
  and the rock biome. An unbounded octave count classified more than half of all
  land as bare cliff. `octavesFor()` now caps every layer against `CELL_SIZE`.
- 16 m cannot express a narrow ridge, a ravine or a cliff edge as geometry. Those
  have to be faked in the shader or accepted as absent.
- Cell size is fixed project-wide. Making it per-map would touch the bake format,
  the chunk maths and every threshold expressed in metres.
