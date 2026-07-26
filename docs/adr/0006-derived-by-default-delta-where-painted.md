# 6. Derived by default, delta where painted

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The map creator has to do two things that pull against each other: generate a
whole landscape from a handful of parameters, and let the author fix any part of
it by hand. Pure generation gives no control. Pure hand-authoring gives no
landscape. And storing a full raster for every layer the author *might* touch
costs megabytes for a map with three sculpted hills.

## Decision

Every derivable layer — elevation, biome, and the three scatter densities — has a
**derived value** and an optional **sparse override**. The override wins where it
exists. Only chunks the author actually touched are materialized, and within a
chunk only the layers actually painted.

- Override chunks are non-overlapping blocks of 32×32 vertices. This is a storage
  concern and is deliberately independent of the renderer's mesh chunks, which
  share edge vertices — shared vertices would make ownership ambiguous.
- Height deltas are quantized to 0.25 m in `Int16Array` (±8191 m of range).
  Quantization happens on the stored TOTAL, so forty passes of a +0.25 m brush
  give exactly +10 m rather than accumulated float dust.
- Biome and density overrides use `0` as "derived" and `value + 1` otherwise, so a
  painted density of **zero** (a deliberately cleared glade) is distinguishable
  from "not painted".
- A brush may never paint over water. The waterline decides what is water, and
  letting a brush disagree would desync the biome map from the water map.
- `pruneOverrides` drops chunks painted back to neutral, so an edit and its undo
  leave the bake hash unchanged.

**Height overrides are applied before hydrology.** Sculpting a valley has to
reroute the rivers, not leave them hanging on the old slope.

Undo uses **copy-on-first-write stroke recording** (`StrokeRecorder`): a stroke
snapshots each chunk the moment it is about to touch it. An undo entry therefore
costs the chunks actually painted, not the whole override set — which is what
makes undo affordable on a 1025² map.

## Consequences

- A recipe stays in the kilobytes no matter how large the map.
- Rerolling the seed keeps the sculpting: the deltas sit on top of the new base.
- Undo and redo are exact and cheap, and fall out of the storage format rather
  than needing a separate command log.
- The generator pipeline has to be split so that override-dependent work can re-run
  without re-running erosion — hence `generateBase` / `analyse` (ADR 0013).
- Painting near a chunk boundary materializes two chunks. Harmless, and pruning
  cleans up whatever ends up neutral.

## Known limitations

- Rerolling the seed can leave a sculpted plateau floating over unrelated terrain.
  Detectable (compare the delta against the new base) but not currently flagged.
- Override chunks are serialized as base64 inside JSON, which costs ~33 % over raw
  bytes. Irrelevant at recipe sizes; the bake uses the raw binary path.
