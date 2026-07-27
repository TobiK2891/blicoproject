# 28. Trees stay derived; felling and planting are counters, not lists

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

ADR 0015 established that scatter instances are never stored: a tree is a pure function
of `(seed, chunk, treeDensity)`. That is what removed the predecessor's 5.44 MB of
per-tree records from the map format.

The economy breaks the assumption that made it easy. A lumberjack fells a specific tree,
and that tree has to be gone — on every peer, in the same place, for the rest of the
match. A forester plants one, and it has to appear. Both are per-tree facts about the
past, which is exactly what "derived" cannot express.

The obvious implementation is a list of felled trees per zone, or a `felled` bit per
instance. On a map with 35 000 trees and a match that runs for hours, that is the
predecessor's mistake with a different name.

## Decision

**A tree has a canonical identity, and a zone stores one integer.**

Identity is `(chunkKey, index)`: the renderer's own `chunkY * chunksPerAxis + chunkX`,
and the position in the FULL generator output for that chunk before any striding or
clearance filtering. Ordering those two ascending gives a canonical order, and:

- **Felling**: the natural trees gone from a Deforestation zone are the FIRST `count` of its
  own trees in canonical order.

So a wood being cut is one integer per zone. Nothing per-tree is stored, so invariant 5
holds for something as numerous as a forest.

## Planting is the exception, and it had to become one

The first design made planting symmetrical: a nursery stored `count`, and sapling `k` was a
function of `(seed, zoneId, k)`. It was cheap, and it could not close the loop it existed
for:

- **Erasing the nursery forgot its trees.** The counter was the only record of them.
- **A felling zone could never reach one.** Zones cannot overlap, so a nursery's cells are
  never a wood's cells while both exist — and once the nursery was erased its trees were
  gone anyway.
- **Extending a nursery reshuffled it.** The cell was chosen out of a list whose length
  changed, so every sapling in it moved.

Reforestation therefore put visible trees in the ground and did nothing else. So a planted
tree is now **one zone cell in `state.planted`**, and its position is a function of
`(seed, cell)`:

- **It survives its zone.** Erase the nursery, paint a Deforestation zone over the same
  ground, and the trees are there to fell. That is wood being renewable.
- **`treeWithin` sees it**, so a plantation turns ground into legal foraging ground and takes
  it away from the plough, exactly as a natural wood does. Half the loop, and the half that
  is easy to forget: the first attempt at this passed the felling test and failed the
  foraging one, because the planted set was not being handed to the paint validator at all.
- **Nothing reshuffles.** A sapling's position depends on its cell and nothing else.

**Storing this is not a breach of invariant 5.** Where a forester has been is not derivable:
it is path-dependent over the whole match, the same argument `PlayerState.explored` makes.
Every sapling's position, rotation, size and model stay derived.

**Felling consumes natural trees first, then planted ones** — which is the intuitive order
and also what lets the two be counted differently. A felled natural tree is `count + 1`,
because the scatter set is immutable and derived. A felled planted tree is a cell removed
from `state.planted`, because that set IS state and a removed tree is simply gone. One
counter and one list rather than two of either, and the renderer needs no felled filter for
the plantation because everything left in the list is standing.

One tree per cell, which makes the whole thing a sorted cell list — so it deduplicates,
run-length encodes and checksums exactly as `Zone.cells` already does. At 8 m that is denser
than a natural forest's ~13 m spacing, which reads correctly for a plantation.

**This is what forced the scatter LOD to become an index stride.** `ScatterLayer` used to
thin distant vegetation by re-running `scatterChunk` with a larger `spacingScale`, which
yields a *different set* of trees rather than a subset — the generator's jittered grid has
a different pitch, so every position moves. That was invisible while vegetation was
scenery and became a correctness bug the moment the simulation had an opinion: the tree a
player could see at medium quality was not necessarily a tree the simulation had. Striding
over the canonical set makes a distant band provably a subset.

## Consequences

**Extending a partly-worked zone reshuffles it.** New cells may hold trees earlier in
canonical order, so a few felled trees reappear and a few others vanish; a nursery's
saplings move to different cells. That is the honest price of not storing a position per
tree. It is bounded — it can only happen on a paint, never during work — and it is
asserted as a test rather than only documented, because the next reader will otherwise
take it for a bug.

**A planted tree does not grow.** Its size is drawn once from its cell, because a size that
changed with time would need either an age per tree — which is the per-tree state this ADR
exists to avoid — or a size derived from the current tick, which would make the picture
depend on when you looked at it.

**One tree per cell is the only density control.** A nursery cannot be planted denser than
its 8 m cells allow, and a player who wants more trees paints more ground. That is a cap
nobody has to be told about, which is why it was chosen over a number.

**`state.planted` is a fifth thing to keep in step.** It joins the snapshot, the checksum,
`SNAPSHOT_KEYS`, the wire schema and the golden run. The totality test caught it in exactly
that order, which is what that test is for.
