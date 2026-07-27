# 21. Fog of war is painted into the world's own materials

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

The predecessor's fog was a finite plane at y = 0 with a reveal texture drawn over
it. Its own ADR 0020 records the limitation honestly: **a plane cannot occlude high
terrain.** A peak behind the plane's edge rises above its projected horizon in the
screen silhouette, and no fog fragment covers those pixels; `depthTest: false` does
not help, because the problem is that there is no fog geometry there at all. What
actually hid things in that game was **not building hidden islands in the first
place**.

That lever does not carry over. Blico 2 has one continuous landmass with ~600 m of
relief, so an unbuilt chunk would be a hole in the world you can see the mountain
through.

There is a second, subtler requirement. In the predecessor, troops, sea routes and
the discovery toast each ignored the fog, because every one of them had to remember
to check it separately. Any design where concealment is opt-in leaks.

## Decision

**The terrain darkens itself.** There is no fog surface; each world material samples
a mask texture by world XZ and washes its own output out. A 600 m peak disappears
along with the ground it stands on, because it *is* the ground it stands on — and
there is no fog horizon for anything to fall behind.

Three states, and the middle one is deliberately visible:

| | unknown | explored, not visible | visible |
| --- | --- | --- | --- |
| Terrain | flat wash in the scene's fog colour; light, shadow **and** biome colour overwritten | full colour at ~62 % brightness | full |
| Water | washed, forced **opaque** — otherwise the fogged bed shows through and doubles the dimming | dimmed, waves still moving | full |
| Trees | not drawn (`discard`) | dimmed | full |
| Foreign units | not drawn | **not drawn** | drawn |
| Foreign settlements | not drawn | **drawn** — a plateau is terrain, and terrain is remembered | drawn |

If explored and visible looked the same, the live tier would be invisible and pure
cost.

**Visibility is a graded strength, not a flag.** The first implementation used a
binary horizon test — a running `maxSlope` along each ray — and the result was
correct and unusable: 8 % of the map fully visible, 92 % hidden, in speckled
fragments, because on 600 m relief almost every ray is blocked by something. The
model that shipped measures **intrusion in metres**: how far the ground rises above
the straight line from the eye to the sample. Below `SOFT_BLOCK_M` (12 m) nothing
dims; above `FULL_BLOCK_M` (90 m) it is hidden completely; between the two it
smoothsteps. On the real map that gives 78 % full / 20 % dimmed / 2 % hidden, and
hills obscure without erasing.

**Where the patch goes matters more than what it does.** In r184 the fragment chain
ends `<opaque_fragment>` → `<tonemapping_fragment>` → `<colorspace_fragment>` →
`<fog_fragment>`. Patching **after `<fog_fragment>`** makes the wash total: nothing
survives it — not relief, not shadow shape, not biome colour. A patch in
`<color_fragment>`, where the detail noise lives, would leave sun angle and mountain
shadow readable, which is exactly the silhouette leak being closed.

`uFogColor` is a `Vector3` in **output (sRGB) space**, not a three `Color`. The patch
runs after `<colorspace_fragment>`, so `gl_FragColor` is already encoded; a `Color`
uniform holds *linear* components (ColorManagement is on by default) and renders
visibly too dark. three does this same conversion for its own scene fog.

The mask is an **RGBA8 `DataTexture` at terrain resolution** — R = explored, G =
visibility strength, B reserved for shared vision. RGBA and not RG8, which would
halve the memory: r184's partial-upload path hardcodes `const componentStride = 4;
// only RGBA supported`, so `addUpdateRange` on a two-byte texture computes wrong
pixel offsets. One `addUpdateRange` **per row**, because r184 uploads each range as
`texSubImage2D(x, y, count, 1)` and a multi-row range overruns the texture width.

**One funnel, not four getters.** `TerrainView.patchWorldMaterial(material, role)` is
called for every material the view creates — terrain, both water materials, and every
scatter prototype. That is the structural answer to the predecessor's opt-in leak: a
new world material is patched because it went through the funnel, not because someone
remembered.

The same loop that fills the texture fills `FogMask.minimapPixels`. One pass, two
write targets — so the minimap **cannot** disagree with what the 3-D view hides.

## Consequences

- Concealment survives everything the surface does, at every distance, because it is
  applied after the surface is finished.
- `uFogColor` equals the scene's `FOG_COLOR` (`0xdce9f2`) against a `SKY_BOTTOM` of
  `0xe8f3fb`, so an unexplored peak is a flat wash within a few percent of the sky
  behind it. At range it is not dimmer — it is gone, and `FogExp2` finishes the job.
- Every patched material needs its own `customProgramCacheKey` suffix, or the fogged
  and unfogged programs collide and the editor renders through the match shader.
- `explored` is a per-player bitset in the simulation state (131 KB per player on the
  largest map) because it is path-dependent over the whole match; `visible` is derived
  every tick and never stored, which also makes the sight algorithm replaceable
  without a snapshot migration.
- The checksum folds `explored` with a running per-index XOR mix rather than hashing
  131 KB × 8 players every 100 ticks. XOR over a per-index mix is order-independent,
  so iteration order cannot desynchronise it.
- Every log entry carries `visibleTo` as a **required** field, so a leak is a type
  error rather than a convention.

## Known limitations

- Vision cost scales with source count. 8 players × 1 unit is ~1.9 M `+ - * /`
  operations per second; 200 units each would be two orders of magnitude more. The
  mitigations are known (skip a source that has not crossed a cell boundary, merge
  co-located sources, deterministic round-robin) and none is implemented, because
  none is needed yet — and they are all legal precisely because `visible` is not
  snapshot state.
- No "last known position" ghosts for foreign units. That is path-dependent
  per-player state and would have to be snapshotted consistently; the field shape is
  reserved and nothing else.
- The successor is a depth-based fullscreen pass: reconstruct world XZ from the depth
  buffer, sample the mask, composite. It covers every material automatically,
  including future decals and particles. Worth doing when the number of world
  materials outgrows the funnel.
- Gating chunk construction — the predecessor's real lever — survives only as a
  possible `ScatterLayer` optimisation, and is deliberately deferred: a 512 m chunk
  revealing trees 500 m past the fog edge is the granularity mismatch that makes
  gating wrong as concealment.
