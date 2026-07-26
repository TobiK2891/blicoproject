# 15. Biomes are derived and vegetation is never stored

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor stored every decorative object individually: position, variant,
rotation, scale, footprint radius. Measured on a real saved match, `mapDef.objects`
was **5,439,723 bytes** — trees and rocks — rewritten to disk every 10 seconds of
play and shipped over the wire three times per match. It was 99 % of the map data
and none of it was information: it was the output of a random scatter that nobody
had edited.

## Decision

**Biomes are classified from the terrain, and individual instances are generated on
demand from a density field.** Nothing per-instance is stored.

Biome is `f(elevation, moisture, slope)` over seven classes — water, beach, grass,
forest, rock, snow, marsh. Rule order encodes real behaviour: snow only settles
where the ground is not too steep to hold it, and anything steeper than `rockSlope`
is bare rock at any altitude, which is what keeps cliff faces from sprouting forest.

Each biome yields three density fields matching the three asset families we
actually have: **tree**, **rock**, **grass**. Growth is suppressed by slope and by
altitude, with the **tree line at 0.85 × the snow line** — trees thin out before
snow appears, which is what makes a mountain read as a mountain rather than as a
forest with a white hat.

Instances come from `scatterChunk(seed, kind, chunkX, chunkY)`: a jittered grid with
density rejection plus a hard minimum distance, checked against a small local hash
grid. The minimum distance matters — a plain jittered grid lets neighbours land
almost on top of each other, which reads as clumping.

Two details that make the determinism real:

- **Every random value is drawn unconditionally**, before any rejection test. If
  draws were skipped for rejected candidates, the stream would shift and changing
  the density field would move every tree downstream of the change.
- Each kind gets its own RNG salt, so trees and rocks in the same chunk never
  correlate.

Hand-painted exceptions live in the sparse override layer (ADR 0006), so a cleared
glade is a stored delta while the forest around it stays free.

## Consequences

- Per-instance storage drops from 5.44 MB to zero.
- Forests can be as dense as the frame budget allows; density costs nothing on disk.
- The renderer builds a chunk's instances when it comes into view and discards them
  when it leaves; `spacingScale` thins distant chunks as an LOD control.
- Regeneration is cheap but not free, so chunk results are cached per frame budget.
- An author cannot nudge one individual tree. They paint density instead. Given what
  per-tree storage cost, that is the right trade.

## Known limitations

- Scatter has no notion of clearance around buildings yet. The predecessor hid
  decorative instances under structures via a clearance radius; the same is needed
  here once buildings exist.
- Density is per vertex on the 16 m raster, so a painted glade cannot be smaller
  than about one cell.
- Biome classification is a hard switch, so biome boundaries are visible as a colour
  step. Blending would need a per-cell weight vector rather than a single class.
