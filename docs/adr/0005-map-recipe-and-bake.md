# 5. A map is a recipe plus a content-hashed bake

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor inlined the whole map into every match. Measured on a real saved
game (`Blico/packages/server/data/matches/3S7FJ.json`):

| Part | Bytes |
| --- | --- |
| `mapDef.objects` (individual trees and rocks) | 5,439,723 |
| rest of `mapDef` | ~55,000 |
| `state` (the actual game) | ~2,900 |
| **total file** | **5,495,477** |

**More than 99.9 % of every match file was the map**, rewritten in full every
200 ticks (10 s of play). The same payload crossed the wire three times per match
(`createLobby`, `gameStarting`, `resumeState`), which is why the WebSocket server
had to allow a 64 MB frame. The 27 files in that directory totalled ~138 MB.

Meanwhile the map is immutable for the whole match.

## Decision

Two artifacts with different jobs.

**`MapRecipe` — the authoring document.** Seed, every generator parameter, the
sparse painted overrides, spawn placements, name. A few kilobytes. Saved and
loaded by the editor, rerollable, readable in a diff. Editor-only.

**`MapBake` — the play artifact.** Self-contained and content-hashed: the
quantized heightfield (int16 at 0.25 m), plus exactly the parameters needed to
RE-DERIVE everything else, plus the biome/density overrides and the spawns.
Hydrology, biomes, scatter and navigation are **not** stored — they are pure
functions of these bytes (ADR 0013).

The flow: the editor saves a recipe → at match start the host bakes it once →
the bake is distributed by its SHA-256 → peers cache it by hash → the simulation
reads only the bake. A match message carries a `MapRef { bakeHash, name, size }`.

The hash is taken over the **uncompressed canonical bytes**, so compression and
transport can change without invalidating a single cached entry. Canonical means
the header JSON is built field by field in a fixed order and override chunks are
emitted sorted by `(cy, cx)` — painting the same two brush strokes in the
opposite order produces the identical hash.

Height overrides are folded into the baked raster and then **stripped** from the
bake's override set, so they cannot be applied twice.

## Consequences

- A match file shrinks from 5.2 MB to a 64-character hash plus the state.
- A returning player transfers nothing: they already hold that hash.
- Determinism is verified rather than assumed — two peers with the same hash
  provably have the same terrain (ADR 0004).
- The bake must be transferred once before a match starts. Measured uncompressed:
  129 KiB (4 km) / 514 KiB (8 km) / 2052 KiB (16 km); deflate typically cuts a
  smooth heightfield several-fold.
- The editor now has two save paths to think about, and the bake needs a store
  keyed by hash on both client (IndexedDB) and server (content-addressed files).

## Known limitations

- Neither store exists yet; the editor only computes and displays the hash. The
  server package and the client cache land with the multiplayer stage.
- Nothing garbage-collects unreferenced bakes. Straightforward once the store
  exists (reference-count against live matches and the map library), but it needs
  to be written before the store grows.
