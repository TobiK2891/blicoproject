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

- **Felling**: the trees gone from a Deforestation zone are the FIRST `count` of its own
  trees in canonical order.
- **Planting**: sapling `k` of a Reforestation zone is a pure function of
  `(seed, zoneId, k)` and the zone's cell list — a cell chosen by hash, a position inside
  it, a yaw and a size.

Both are one integer per zone. Nothing per-tree is stored, so invariant 5 holds for
something as numerous as a forest.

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

**Erasing a nursery forgets its saplings**, because the counter was the only record of
them.

**A sapling is not a canonical tree.** `treeWithin` does not see one, so planting does not
turn ground into foraging ground and does not make a field illegal; `treesLeft` does not
count one, so a Deforestation zone cannot fell one. Reforestation therefore puts visible
trees back into the world without closing the loop that would make wood renewable. Stated
plainly because "planting exists" and "wood is renewable" are different claims and only
the first is true today — closing it needs an identity space a felling zone can consume,
and zones cannot overlap, so the design is not obvious and was not guessed at.
