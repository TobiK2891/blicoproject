# 28. Trees stay derived, and the ones that changed are stored as sets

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

The obvious implementation is a `felled` bit per instance. On a map with 35 000 trees that is
the predecessor's mistake with a different name — so what is stored is only the trees that have
CHANGED, which is a tiny fraction of them.

## Decision

**A tree has a canonical identity, and the trees that changed live in two sets.**

Identity is `(chunkKey, index)`: the renderer's own `chunkY * chunksPerAxis + chunkX`, and the
position in the FULL generator output for that chunk before any striding or clearance filtering.
Every tree the generator makes is still derived; `state.felled` and `state.planted` are the
delta.

Felling first kept **one integer per zone**: the trees gone were the first `count` of its own
trees in canonical `(chunk, index)` order. That worked, and it made the ORDER load-bearing —
which turned out to be the problem. Generator order has nothing to do with geography, so a
lumberjack standing beside one tree would fell another across the zone; and any attempt to fix
that by ordering on something meaningful (distance to the store) would mean that building a
nearer store re-ordered the remaining trees and moved existing stumps.

So felled trees are **`state.felled`**, a sorted list of packed `chunkKey * TREE_SLOTS + index`
keys. A felled tree is then a thing that has been removed rather than a rank in an order, and
three things follow:

- **The tree that goes can be chosen by geography** — the standing one nearest the store the
  wood is going to. Nothing depends on an order, so nothing breaks when the store changes.
- **The worker is standing where the stump appears.** A lumberjack's work cell is the cell of
  the tree it is about to take, re-picked each cycle, so the figure is not chopping air.
- **Extending a zone cannot resurrect a tree.** The old scheme's known price — new cells may
  hold trees earlier in the order, so a few felled trees reappear — is simply gone.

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

**Felling consumes natural trees first, then planted ones** — the intuitive order, and the two
are recorded differently because they are different kinds of thing. A natural tree is ADDED to
`state.felled`, because the scatter set is derived and immutable and the only thing that can be
stored about it is that it is gone. A planted tree is REMOVED from `state.planted`, because that
set is the trees themselves. Two sets, one adding and one subtracting, and `Zone.count` is gone
entirely.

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

**Nothing reshuffles any more.** Both the felled and the planted set name trees rather than
ranks, so repainting a zone, extending it or building a store leaves every stump and every
sapling exactly where it was. The first design's documented price is paid off.

**A planted tree does not grow** — and this is the one clause of this ADR that has since been
overturned, by [ADR 0033](0033-a-planted-tree-stores-its-age.md). The reasoning here was right
about the cost: a size that changes with time needs an age per tree, which is exactly the
per-tree state this ADR exists to avoid. What changed is the value on the other side. Growth is
not decoration once a lumberjack is refused a sapling, so the age became a rule worth one integer
per cell — written once, never touched, and justified on the same ground as the cell itself.

Read the two together: this ADR says why the position, the rotation and the mature size stay
derived, and 0033 says why the planting TICK does not.

**One tree per cell is the only density control.** A nursery cannot be planted denser than
its 8 m cells allow, and a player who wants more trees paints more ground. That is a cap
nobody has to be told about, which is why it was chosen over a number.

**Two lists to keep in step.** `planted` and `felled` both join the snapshot, the checksum,
`SNAPSHOT_KEYS`, the wire schema and the golden run. The totality test caught each in exactly
that order, which is what it is for.

**`TREE_SLOTS` must exceed the most trees the generator puts in one chunk**, or two different
trees share an identity and felling one removes the other. No type can catch that, so
`trees.test.ts` measures the real maximum at full density and asserts the headroom.
