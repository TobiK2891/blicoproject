# Blico 2 — Architecture

Blico 2 is a browser-based real-time strategy game whose maps are procedurally
generated, eroded landscapes. It is a rebuild of [Blico](../../Blico): that project
reached a working deterministic-lockstep multiplayer game with a Catan-like island
economy, and its engine is not the engine this game needs. Everything that was
independent of that gameplay carried over; everything else was rebuilt.

Decisions live in [`adr/`](adr/README.md). This document is the map of the territory.

## The central change: elevation became the primary data

The predecessor's map was **vector-based**. An island was a list of Catmull-Rom
control points, and elevation was *derived from the outline*:

```
islandHeightAt(p) = verticalScale · smoothstep(distanceToCoastline(p)) · fbm2D(p)
```

Mountains were bumps grown from resource nodes. Rivers were hand-drawn curves and
lakes were fBm blobs, both carved into the derived surface afterwards. Every height
query cost a `pointInPolygon` plus a `distanceToPolygon` over every island on the
map.

Blico 2 inverts it. **The heightfield is the truth**, and coastline, rivers, lakes,
biomes, vegetation and navigation are all derived from it. That single change is what
makes the rest possible: a continuous landmass (not just islands), hand sculpting,
hydraulic erosion, and a drainage network that is correct by construction.

See [ADR 0009](adr/0009-heightfield-as-terrain-truth.md).

## Layout

```
packages/
  shared/    Engine library. Pure: no DOM, no three.js, no network, no clock.
    terrain/   The heightfield and everything derived from it (15 modules)
    protocol/  Wire identifiers and schemas
    version.ts Three independent version constants
  client/    Solid.js UI, three.js renderer, map editor
  server/    Lobby, lockstep relay, bake content store  (not yet created)
docs/
  ARCHITECTURE.md   this file
  adr/              decision records + index
```

**Dependencies point inward only.** `client` and `server` may import
`@blico/shared`; `shared` imports neither. That property is what let the predecessor
replace its whole renderer (PixiJS → three.js) as a bounded change, and it is what
makes the 112 terrain tests run in plain Node with no mocks.
See [ADR 0003](adr/0003-monorepo-layout.md).

## The terrain core

One raster, **16 m per cell**, sized 257² / 513² / 1025² vertices spanning
4 / 8 / 16 km. Sizes are 2ⁿ+1 so that 32-cell render chunks tile exactly and share
edge vertices. **Sea level is always y = 0**, so `h > 0` means land everywhere in the
codebase.

### Generation pipeline

```
GeneratorParams (seed + knobs)
        │
        ▼
  base.ts        warped continental field, percentile-normalized
                 → waterline cut → gentle plains → gated mountain ranges
                 → surface detail
        │
        ▼
  erosion.ts     particle hydraulic erosion (droplets, sediment, base level)
        │
        ├──────── cached here as TerrainBase ───────────────────┐
        ▼                                                        │
  overrides.ts   apply sculpted height deltas                    │ a brush stroke
        │                                                        │ re-enters here,
        ▼                                                        │ NOT at the top
  hydrology.ts   Priority-Flood fill → D8 → flow accumulation    │
                 → rivers, lakes, moisture                       │
        │                                                        │
        ▼                                                        │
  biome.ts       f(height, moisture, slope) → biome + 3 density fields
        │        then apply painted biome/density overrides       │
        ▼                                                        │
  nav.ts         walkability + connected regions                 │
        │                                                        │
        ▼                                                        │
  spawns.ts      summed-area-table scoring → proposed spawns ────┘
```

The split at `TerrainBase` is what makes sculpting usable: erosion is the expensive
stage and does not depend on the overrides, so a brush stroke re-runs only the lower
half. Height overrides are applied **before** hydrology, so sculpting a valley
actually reroutes the rivers.

Two amplitude invariants hold the terrain together, and both were found by
measurement rather than reasoning:

- **Mountains come from the gated ridge layer, not from the landmass.** Letting the
  continental profile climb to the full relief height left only 10 % of land
  walkable, because on a 4 km map that profile rises over ~1.2 km of ground.
- **Amplitude scales with wavelength.** Slope is amplitude over wavelength, so a
  wavelength capped to fit a small map must have its amplitude capped too, or terrain
  gets steeper as maps get smaller.

See [ADR 0013](adr/0013-generator-pipeline.md) for the measured table and
[ADR 0014](adr/0014-hydrology-derived-not-carved.md) for the water.

### Derived by default, delta where painted

Elevation, biome and the three scatter densities each have a derived value and an
optional sparse override. Only chunks the author actually touched exist. Undo uses
copy-on-first-write stroke recording, so an undo entry costs the chunks painted
rather than the whole override set. See [ADR 0006](adr/0006-derived-by-default-delta-where-painted.md).

## How a map is stored and shared

Two artifacts with different jobs:

```
   editor                              match
     │                                   │
  MapRecipe  ──── bake once ────►    MapBake ──── SHA-256 ────► MapRef
  seed + knobs                       quantized heights          { bakeHash,
  + sparse overrides                 + re-derivation params      name, size }
  + spawns                           + biome overrides
  ~kilobytes                         + spawns
  editor-only, rerollable            129 KiB … 2 MiB
                                     content-addressed, cached
```

The simulation reads **only** the bake. Everything else — rivers, lakes, biomes,
trees, the navmesh — is re-derived from those bytes on each peer.

This is the structural fix for the predecessor's biggest measured problem. Its match
files were **5,495,477 bytes, of which 5,439,723 were individually stored trees and
rocks** — rewritten to disk every 10 seconds of play, and shipped over the wire three
times per match (which is why its WebSocket server allowed 64 MB frames). A match now
carries a 64-character hash, and a returning player transfers nothing.

See [ADR 0005](adr/0005-map-recipe-and-bake.md) and [ADR 0015](adr/0015-procedural-scatter.md).

## Netcode: deterministic lockstep

Commands over the wire, never state, so bandwidth is independent of unit count. The
predecessor's relay design is reused: fixed 20 Hz tick, input delay, slot-keyed
command buckets, FNV-1a checksums for desync detection, seat/token model for
reconnection.

The determinism requirement is **split in two**, which is the one genuinely new idea
here:

- **The simulation must be reproducible.** Restricted maths (`+ - * /`, `Math.sqrt`,
  comparisons), RNG streams derived from `(seed, salt, index)` and never stored.
- **The map is identical by identity, not reproducibility.** The bake is verified by
  hash, so the *generator* may use anything — trigonometry, `Math.pow`, the GPU.
  Erosion over a million cells would be impossible under the simulation's rules.

Anything re-derived from the bake at play time falls back under the reproducible
rule, because each peer computes it independently.
See [ADR 0004](adr/0004-deterministic-lockstep.md).

## Rendering

DOM and Solid render the menus and HUD; the world renders through three.js (pinned
r184). Elevation is read from the same `sampleHeight` the simulation uses, so a unit
and the triangle it stands on cannot disagree.

- **Chunked terrain mesh**, 32 cells per chunk, frustum culled, with incremental
  rebuilds so a brush stroke only touches the chunks it changed. Chunking exists for
  those rebuilds, **not** for level of detail: an earlier version coarsened distant
  chunks, and because LOD keys on camera DISTANCE, merely orbiting made the terrain
  silhouette and the faceted rock shading visibly change while nothing about the
  scene had. Every chunk now draws at full raster resolution — 0.5 M triangles for an
  8 km map, 2.1 M for a 16 km one.
- **Hybrid shading** — smooth normals on flat ground, faceted on steep rock, blended
  around the same slope threshold the biome classifier uses. High-frequency detail
  is added as normals and colour only, never as displacement.
  ([ADR 0016](adr/0016-hybrid-terrain-shading.md))
- **Water** reuses the predecessor's Gerstner shader (summed waves, depth colour,
  animated shoreline foam, fresnel rim) driven by a per-vertex distance-to-shore.
  That distance now comes from a distance transform on the raster rather than a
  polygon sweep over island outlines — cheaper and exact.
- **Scatter layers** build a chunk's trees, rocks and grass from
  `scatterChunk(seed, kind, chunkX, chunkY)` when it comes into view.

## The map creator

Generation runs in a **Web Worker** with staged progress (erosion dominates the
runtime: ~2 s on the largest map). Tools:

- **Generator panel** — every knob plus seed and reroll
- **Height brushes** — raise, lower, smooth, flatten
- **Biome and vegetation brushes** — paint cover, adjust density, clear glades
- **Spawn tool** — scored proposals, movable, individually rerollable
- **Four analysis overlays** — height/slope, moisture/flow accumulation,
  biome/vegetation density, walkability/connectivity

The overlays are not a nicety: without them the erosion and hydrology parameters are
tuned blind.

## Roadmap

| Stage | State |
| --- | --- |
| Monorepo, tooling, docs, ADRs | ✅ |
| Terrain core (`shared/terrain`) | ✅ |
| Client shell — i18n, theme, menu, audio, settings | ✅ |
| Renderer — terrain, water, scatter | ✅ |
| Map creator | ✅ |
| Server — lobby, lockstep relay, bake content store, saved games | planned |
| Simulation — units, buildings, economy, combat | planned |

## Known gaps

Things deliberately left unfinished, so nobody has to rediscover them:

- **Lakes are rare** (0–1 per default map). Erosion's deposition fills most pits,
  and fluvial processes do not create lakes — glaciation and tectonics do. A
  dedicated basin component is the honest fix. ([ADR 0013](adr/0013-generator-pipeline.md))
- **Frame cost is measured but not frame TIME.** A default 8 km map draws roughly
  2 400 calls and 2.1 M triangles per frame (about half of it terrain, the rest
  trees). Whether that is comfortable cannot be established in a non-compositing
  window, so no fps figure is claimed. If draw calls need reducing, merging a chunk's
  tree variants into fewer instanced meshes is the move — not reintroducing LOD.
- **Rocks are switched off.** Their catalogue entry, models and density field remain;
  re-enabling them is adding `"rock"` back to `SCATTER_KINDS`. Grass was removed
  outright.
- **Scatter still pops on zoom.** Streaming is keyed to the camera TARGET, which
  makes orbiting stable, but zooming genuinely changes distance and so crosses band
  boundaries. Hysteresis or a cross-fade would smooth it.
- **No pathfinding**, only walkability and connected regions. A* over the nav
  raster with string-pulling is the intended shape. ([ADR 0008](adr/0008-continuous-world-space.md))
- **No bake store** on either side yet — the editor computes and shows the hash, but
  nothing caches or serves it. ([ADR 0005](adr/0005-map-recipe-and-bake.md))
- **Scatter has no clearance** around structures, because there are no structures.
- **Rerolling a seed can leave a sculpted plateau** floating over unrelated terrain.
  Detectable, not currently flagged. ([ADR 0006](adr/0006-derived-by-default-delta-where-painted.md))
- **`CREDITS.md` files are not surfaced in the UI.** Required before any public
  release that ships CC-BY assets. ([ADR 0020](adr/0020-proprietary-license.md))

## What was deliberately left behind

The predecessor's entire simulation (~9000 lines of Catan-like rules), its
island/node map model, its 20 in-match render layers, its HUD, and 459 of its 486
i18n keys. Also three known defects, each fixed structurally rather than reproduced:
inlined map data in match files ([ADR 0005](adr/0005-map-recipe-and-bake.md)), a
single version number covering transport and gameplay together
([ADR 0012](adr/0012-split-version-numbers.md)), and an all-wait lockstep relay with
no submit deadline (recorded in [ADR 0004](adr/0004-deterministic-lockstep.md) for
when the server is built).
