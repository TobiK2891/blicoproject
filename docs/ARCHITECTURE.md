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
    terrain/   The heightfield and everything derived from it
    sim/       The simulation: state, commands, step, paths, fog, checksum, snapshot
    protocol/  Wire schemas, and every protocol bound in one place
    version.ts Three independent version constants
  client/    Solid.js UI, three.js renderer, map editor, match view and HUD
    net/       Socket, lockstep client, bake transfer, session
    match/     Match view, driver, HUD, minimap
  server/    Lobby, lockstep relay, authoritative simulation, bake and match stores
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
predecessor's relay design is reused in its **shape**: fixed 20 Hz tick, input delay,
slot-keyed command buckets, FNV-1a checksums for desync detection, seat/token model
for reconnection. Three of its defects are fixed at birth, and the reasoning is in
[ADR 0024](adr/0024-relay-deadline-and-ungriefable-pause.md):

- A **submit deadline** anchored on the first arrival for a tick, so one slow peer
  costs everybody 250 ms once rather than up to sixty seconds. The predecessor could
  hang that long because the server has no tick clock — nothing was scheduled that
  would have noticed.
- **Command caps at three levels** — Zod, a server re-check, and the socket's
  `maxPayload`. Its cap existed in a schema and was never wired.
- **Absence pauses nothing.** A disconnected slot leaves the must-submit set
  immediately, the ticks keep flowing, and a system `setControl` takes its units out
  of that player's hands at a tick every peer agrees on. Pause is a separate game
  feature with a 60 s per-player cooldown and free resumption by anyone after 30 s, so
  the way out never depends on the person who paused.

The **server keeps its own copy of the simulation**. That buys a rejoin that hands
over a snapshot instead of replaying tens of thousands of ticks, a ground truth to
compare checksums against rather than a majority vote, and resistance to a client that
lies. It is confined to `match/authority.ts`, so a pure-relay mode would be a matter of
not constructing it.

A **`contextHash` handshake** gates every join: the client derives its world from the
bake and compares `contextFingerprint` against the server's. That is worth more than the
bake hash — that proves two peers hold the same *bytes*, this proves they derived the
same **walkability** from them, which is the one assumption ADR 0004 states and nothing
else checked.

A match with no connections goes **dormant** — persisted, its context released — and the
first `rejoinByCode` rebuilds it. Booting only reads and validates the saved files; the
expensive derivation is lazy, because the predecessor built a full `SimContext` per file
at boot, which is about a minute of hydrology for fifty large maps before the first
socket is accepted.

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

## The match

Everything between the main menu and the map. Lobby → netcode → simulation → renderer →
HUD is one axis, and everything later hangs off it.

- **One settler group per player**, selectable and movable, and one action beyond
  walking: **found a settlement**, which levels a plateau. That is the only runtime
  change to terrain elevation, and it is the smallest command that exercises the whole
  coupling chain — state, derived terrain, navigation, scatter, chunk geometry, minimap.
  ([ADR 0026](adr/0026-a-pad-relabels-navigation.md))
- **Fog of war in three states**, painted into the world's own materials rather than
  onto a plane, with graded height-aware visibility so hills obscure and only mountains
  hide. ([ADR 0021](adr/0021-fog-of-war-in-the-material.md))
- **Selection and orders pick against simulation state**, not against meshes, so
  `InstancedMesh` stays possible and the UI cannot select something the simulation does
  not have. ([ADR 0022](adr/0022-picking-against-sim-state.md))
- **One A\*** on a 32 m grid built by conservative 2×2 AND aggregation, integer octile
  costs, partial paths into the unexplored.
  ([ADR 0025](adr/0025-one-astar-on-a-conservative-grid.md))
- **The HUD is one CSS grid** with `pointer-events: none`, so the world stays clickable
  through the layout, plus a collapsible minimap whose fog layer is written in the same
  pass as the shader's mask. ([ADR 0023](adr/0023-hud-is-a-css-grid.md))
- **Two ways to a map, one hash.** Pick a baked map from the editor, or generate one in
  the lobby. Both end at a content hash the server holds; a rematch transfers nothing.
- **Three ways in** — a typed code, the public lobby list, and "my games" scoped by
  device id. The device id scopes the *listing* only; the 192-bit resume token is what
  authorises.

## The economy

The part that makes it a game rather than a walking simulator. Four goods, ten building
kinds, six kinds of work zone, nine jobs.

- **A good exists in exactly one place**, `Building.stock`. There is no pool: a settlement's
  totals are a sum, computed when asked. Wood is spendable from any store; food is edible
  only from a Warehouse or the core — and that asymmetry is the entire reason the Transporter
  job exists. ([ADR 0031](adr/0031-goods-live-in-buildings.md))
- **A zone is a brushed cell set on an 8 m grid**, half a navigation cell, because 16 m was
  too coarse to follow a treeline. Ground is still sampled per nav vertex; the finer grid buys
  the shape of the selection, not finer terrain.
  ([ADR 0030](adr/0030-zones-are-brushed-cell-sets.md))
- **A unit's kind is what withholds a capability.** An explorer walks at 8 m/s, sees exactly as far
  as a settler party, draws as one figure rather than fifteen, and cannot found a settlement —
  because `foundSettlement` asks for `UnitKind.Settlers` by name rather than for "a unit". The
  refusal is therefore a rule the UI can read instead of an omission it has to guess at.
  ([ADR 0032](adr/0032-a-second-unit-kind.md))
- **A planted tree carries the tick it went in**, and that one integer per cell turns growth from a
  look into a rule: five minutes before a lumberjack may take it, so a managed wood runs at a
  cadence — two planted a minute, about ten growing at once, about two maturing a minute. Its size
  is applied in one place, and the renderer re-pushes on a clock because a tree changes with no
  command behind it. ([ADR 0033](adr/0033-a-planted-tree-stores-its-age.md))
- **A crop and a flock are what a zone LOOKS like, not things that exist.** Wheat is derived from a
  parcel's stage — green while sown, gold while ripe, four 4 m tiles per 8 m cell — and a pasture
  carries ten sheep per shepherd assigned to it. Both vanish when the state that implies them does,
  with nothing to clean up: 44 crop tiles are one instanced draw and 30 sheep are two. The crop
  layer keeps one bucket per (zone, stage) and rebuilds only the buckets whose fingerprint moved:
  per parcel a big field's fingerprint moves often enough that disposing every mesh of every field
  would be roughly one full rebuild a second.
  ([ADR 0034](adr/0034-a-field-is-worked-in-parcels.md))
- **A field is cut into 50-cell parcels, and its cap is their count.** Each is sown, ripens and is
  reaped on its own clock, so three farmers on a 150-cell field produce three times what one does
  rather than three families producing what one does. The clock is a deadline per parcel — the tick
  it comes ripe on — so there is no per-tick crop pass at all, and a parcel still ripens with nobody
  assigned. ([ADR 0034](adr/0034-a-field-is-worked-in-parcels.md))
- **The world has its own clock.** `state.grownTicks` counts the ticks the world lived, incremented
  after the pause guard, and crop ripening, tree growth and hunger are all measured against it. The
  pause cooldown deliberately stays on the relay tick, which counts real time — on a clock that stops
  while paused, a player could pause, wait, and pause again for free.
- **The people who work are not units.** An employed family is a record with a phase and two
  timers — no position, no vision, no per-tick path query. Its figure is an animation the
  client interpolates along a route it re-derives from the two stored endpoints. One walk has
  exactly one clock — the leg's own duration, which the simulation exports rather than the
  renderer guessing, because reading a second clock is what made a build haul teleport.
  ([ADR 0027](adr/0027-workers-are-not-units.md))
- **Two workers on one zone stand on different cells.** Each family takes the free cell nearest
  its store, so a wood with four lumberjacks has four figures in four places rather than four
  inside each other. Sharing is the fallback when a zone has fewer cells than workers, because
  refusing to work would be a rule the player cannot see.
- **A forest is derived; only the trees that changed are stored.** A natural tree's identity is
  `(chunk, index)` in the generator's own output, packed into one integer, and `state.felled` is
  the sorted set of the ones taken. This is what forced the scatter LOD to become an index
  stride rather than a wider spacing: a distant band has to be a SUBSET of what the simulation
  knows, or the tree you see is not the tree it has.
  ([ADR 0028](adr/0028-trees-stay-derived.md))
- **Wood is renewable, and a planted tree belongs to the land.** A forester's tree is a cell in
  `state.planted`, not a counter on its nursery — so it survives the zone being erased, and
  `treeWithin` sees it, which makes planted ground legal to forage and illegal to plough.
- **A managed wood is two zones on one patch of ground.** Planting is a LAYER, not a land use, so a
  Reforestation zone may sit on a Deforestation zone (or foraging ground, or pasture) and the two
  sustain each other: the forester replants what the lumberjack takes. Everything else stays
  exclusive; a field is the one refusal, because its own rule forbids a trunk within 16 m.
  ([ADR 0030](adr/0030-zones-are-brushed-cell-sets.md))
- **The tree that vanishes is the one nearest the store**, and the worker is standing at it. That is
  affordable only because felled trees are a SET (`state.felled`) rather than a count: with a count,
  the felling order would be load-bearing and building a nearer store would move existing stumps.
- **Gathering is capped by area, pooled per settlement**: one forager per 100 zone cells, one fisher
  per 50, counted across every zone of the kind rather than one zone at a time. Foraging and fishing
  draw on a stock nothing models, so the cap is what makes more food mean more ground; pooling is
  what stops a lakeshore painted in three strokes supporting fewer fishers than the same water
  painted in one. ([ADR 0030](adr/0030-zones-are-brushed-cell-sets.md))
- **A figure stands where the work is.** A good is set down at the edge of a building rather than in
  the middle of its floor, a lumberjack stands 1.2 m from the trunk it is felling — asked of the
  simulation's own `nextFelling`, so it is the tree that actually goes — and a forester kneels where
  the sapling will be. ([ADR 0027](adr/0027-workers-are-not-units.md))
- **Buildings take the ground as they find it.** A settlement's pad remains the only runtime
  elevation change, and every rule tests the circle enclosing the footprint — so rotation
  provably cannot change an outcome and `shared/sim` needs no trigonometry.
  ([ADR 0029](adr/0029-buildings-do-not-change-terrain.md))
- **The loop closes**: wood → huts → jobs → food and wool → a new family → five idle families
  → a second settler party. A field sows, ripens on its own clock for sixty seconds, and is
  reaped; a bakery turns one grain into three loaves; a family eats one food every ten
  minutes from a store the settlement can actually distribute from.

Deliberately absent in this scope: combat, victory conditions, teams, and ghosts of foreign
units.

## Roadmap

| Stage | State |
| --- | --- |
| Monorepo, tooling, docs, ADRs | ✅ |
| Terrain core (`shared/terrain`) | ✅ |
| Client shell — i18n, theme, menu, audio, settings | ✅ |
| Renderer — terrain, water, scatter | ✅ |
| Map creator | ✅ |
| Simulation — units, paths, pause, settlements, fog, checksum, snapshot | ✅ |
| Server — lobby, relay, authority, bake and match stores, dormant matches | ✅ |
| Match UI — HUD, minimap, camera, selection, orders | ✅ |
| Economy — goods, buildings, storage, hauled construction | ✅ |
| Zones and jobs — six zone kinds, nine jobs, canonical trees | ✅ |
| Growth — food upkeep, buying families and settler parties | ✅ |
| Combat and victory conditions | planned |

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
- **A 16 m corridor one nav cell wide is unreachable.** The path grid aggregates 2×2
  with AND, which can only be more conservative than the terrain, never less. On a
  4–16 km map that is a one-cell land bridge; it is made visible by the editor's path
  overlay rather than hidden. ([ADR 0025](adr/0025-one-astar-on-a-conservative-grid.md))
- **Vision cost scales with source count.** 8 players × 1 unit is ~1.9 M arithmetic
  operations per second; 200 units each would be two orders of magnitude more. The
  mitigations are identified and none is implemented, because none is needed yet.
  ([ADR 0021](adr/0021-fog-of-war-in-the-material.md))
- **A pad relabels navigation completely**, 5–10 ms on the largest map. Bounded by the
  per-player pad cap and one pad per tick, so it is spread rather than summed — but it
  is not free. ([ADR 0026](adr/0026-a-pad-relabels-navigation.md))
- **Nothing reclaims a pad.** There is no demolition, so `padCount` only rises.
- **A plantation cannot be denser than 8 m.** One planted tree per zone cell is the only
  density control there is; a player who wants more trees paints more ground. Natural forest
  reaches ~13 m spacing, so a plantation is deliberately the denser of the two.
  ([ADR 0028](adr/0028-trees-stay-derived.md))
- **Sheep do not move.** The GLB is skinned and has an idle clip; it is baked into its rest pose and
  instanced instead, because thirty animated sheep would cost what thirty villagers cost for an
  animal in the middle distance that is not doing anything. A cheap grazing motion would be a
  per-sheep offset from the client clock, not a mixer each.
- **A crop is per PARCEL, not per cell.** A 50-cell strip turns green together and gold together, so
  a farmer working the near end of his strip changes the far end too. Per-cell sowing would be
  per-cell state and a farmer that visited every cell. What it no longer does is change the
  neighbouring farmer's ground. ([ADR 0034](adr/0034-a-field-is-worked-in-parcels.md))
- **A repaint re-cuts the strips.** Parcels are cut from the cell list in scan order, so painting
  cells onto a field moves every boundary after the ones extended, and a farmer can find himself on a
  neighbouring parcel. He is moved off it — the lower-id family keeps a contested parcel, so exactly
  one farmer moves rather than both oscillating — and the ripening itself is kept by index, so a ripe
  strip stays ripe. ([ADR 0034](adr/0034-a-field-is-worked-in-parcels.md))
- **Parcels can be geographically disconnected.** Cut in scan order, one parcel of a crescent or
  L-shaped field can be two patches with another parcel's ground between them. No erase is needed;
  painting the shape is enough. It costs walking, not correctness.
- **A chosen store is dropped when the job is re-pointed.** The preference rides on `setJob`'s
  existing target rather than a new `Family` field, which is what makes the leg duration measured
  against the store the player actually picked — and the price is that pointing the family at a
  different zone re-runs the whole assignment. ([ADR 0035](adr/0035-one-armed-target-mode.md))
- **A brush stroke is the most expensive command in the game**, at 3.9–6.5 ms — about an eighth
  of a tick, and four times what it cost on the 16 m grid. It is bounded and it is measured;
  it is also the number to watch if the zone grid is ever subdivided again. The figure was
  wrong for two milestones: the reach measurement walked out of the chunk it had just derived, so it
  included cold derivation and read anywhere from 6 to 97 ms depending on run order.
  ([ADR 0030](adr/0030-zones-are-brushed-cell-sets.md))
- **Worker figures do not separate.** Two families are given different work CELLS, but their
  routes to it are not deconflicted, so figures walking the same corridor still pass through
  each other. Separation is simulation state and a figure's position is not.
  ([ADR 0027](adr/0027-workers-are-not-units.md))
- **Hunger has no consequence.** A family that cannot be fed is flagged and keeps working:
  no death, no work stoppage. There is nothing to lose in this scope, and a settlement whose
  workers stopped for want of bread would deadlock — the family that would fetch food is the
  family that stopped.
- **A settlement's totals are recomputed rather than cached.** At the permitted scale that is
  640 records of integer addition, asked a handful of times per tick. If it ever stops being
  negligible the fix is a cached total on the RUNTIME with a revision counter, never in the
  state. ([ADR 0031](adr/0031-goods-live-in-buildings.md))
- **Deploy-capability is built but unverified.** Nothing is hardcoded — port, host, data
  directory, retention and `wss://` all derive from the environment or from
  `location.protocol` — and it has only ever run on one machine.
- **Rerolling a seed can leave a sculpted plateau** floating over unrelated terrain.
  Detectable, not currently flagged. ([ADR 0006](adr/0006-derived-by-default-delta-where-painted.md))
- **`CREDITS.md` files are not surfaced in the UI.** Required before any public
  release that ships CC-BY assets. ([ADR 0020](adr/0020-proprietary-license.md))

## What was deliberately left behind

The predecessor's entire simulation (~9000 lines of Catan-like rules), its
island/node map model, its 20 in-match render layers, its HUD, and 459 of its 486
i18n keys. Also six known defects, each fixed structurally rather than reproduced:

| Defect there | Fix here |
| --- | --- |
| Match files inlined the whole map — 5.2 MB, >99.9 % map data, shipped three times per match | A 64-character content hash; a rematch transfers nothing ([ADR 0005](adr/0005-map-recipe-and-bake.md)) |
| One version number covered transport and gameplay, reached 20, and left 27 saves unreadable | Three independent numbers gating at three depths ([ADR 0012](adr/0012-split-version-numbers.md)) |
| An all-wait relay with no submit deadline and no server tick clock — one slow peer blocked everyone for up to 60 s | A 250 ms deadline anchored on the first arrival for the tick ([ADR 0024](adr/0024-relay-deadline-and-ungriefable-pause.md)) |
| Absence paused the whole match — a weapon among eight players | Absence pauses nothing; pause is a separate feature with a cooldown and third-party resumption ([ADR 0024](adr/0024-relay-deadline-and-ungriefable-pause.md)) |
| Path grids built from five arbitrary probes per cell with OR semantics, so ships crossed gaps narrower than a cell | 2×2 AND aggregation, which can only be conservative ([ADR 0025](adr/0025-one-astar-on-a-conservative-grid.md)) |
| A fog plane at y = 0 that could not occlude high terrain, and every layer had to remember to check it | Fog painted into the materials themselves, through one funnel ([ADR 0021](adr/0021-fog-of-war-in-the-material.md)) |

Two more were found in this codebase's own new code before they could ship, both of the
same shape — an unbounded field driving an allocation across a trust boundary.
`decodeBake` did `JSON.parse(json) as BakeHeader` and then sized an `Int16Array` from
`header.size²`, so `size: 100000` asked for 20 GB; `SnapshotSchema.size` was unbounded
and `fromSnapshot` builds one explored bitset per player from it, so the same value asked
for 1.25 GB per player. Both are now bounded in Zod, and in both cases the identity check
that would have caught the value runs *after* the allocation — which is exactly why the
bound has to live in the schema.
