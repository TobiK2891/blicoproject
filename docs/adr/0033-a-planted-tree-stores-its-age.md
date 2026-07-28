# 33. A planted tree stores the tick it went in, and growth becomes a rule

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

[ADR 0028](0028-trees-stay-derived.md) recorded, twice and deliberately, that a planted tree
never grows: *"a tree that changed size over time would need either an age per tree (invariant 5)
or a size derived from the tick, which would make the picture depend on when you looked at it."*
So a plantation was a field of permanent saplings, and that was the stated price of storing
nothing per tree beyond the cell.

The design now wants two things that price cannot buy: a forester who plants two trees a minute,
and a tree that takes five minutes to become wood.

## Decision

**One integer per planted cell: the tick it was planted.** `state.plantedTick`, index-aligned
with `state.planted`. This is the smallest form the fact can take, and it is written once and
never touched again.

A remaining-ticks counter was the obvious alternative and is worse in two ways: it is a write per
tree per tick, and it REPLACES the array every tick — which would defeat the array-identity
memoisation that `plantedSetFor` and `zoneMapFor` depend on, turning a cheap derived set into a
per-tick rebuild.

Two parallel arrays rather than a list of pairs, because `planted` is a sorted cell list and
everything built on it depends on that: the run-length encoding in the snapshot, the set
memoisation, `plantedOn`. `planting.ts` owns both and writes them together (`plantCell`,
`unplantCell`) precisely so no caller can move one without the other.

**Growth is a RULE, not a size.** `grownPlanted` is the set of cells whose trees have passed
`TREE_GROW_TICKS`, and it is what `nextFelling` and `treesLeft` are given — never the full
planted set. So a lumberjack in a fresh nursery finds nothing to fell and says so, and five
minutes later the same worker with the same job takes the same tree. That is what makes the
number mean something a player can plan around instead of being decoration.

The rest of the game deliberately sees a sapling as a tree from the moment it is planted:
`treeWithin` counts it, so it makes ground legal to forage and illegal to plough immediately. A
tree in the ground is a tree; what it is not yet is WOOD.

**Size is applied in exactly one place.** `plantedTreeAt` returns the tree at its mature size,
and `plantedByChunk` — the renderer's entry point, the only caller that has the state — scales it
by the age. Six other callers want a sapling's POSITION and none of them wants its age, so
threading a growth factor through all of them would be a parameter that mattered once.

**A forester stopped walking home.** Every other job's cycle is out, work, back, deposit, because
every other job produces something that has to go somewhere. A forester leaves its work in the
ground, so the walk home was pure overhead — and expensive overhead: a 90 m nursery made the round
trip about ninety seconds and held the planting rate at two thirds of a tree a minute. It now
steps from hole to hole, and two more things had to be true for the rate to land on two a minute:

- The next hole is the one nearest the FORESTER, not the one nearest the store. Nearest-the-store
  is right for the first hole — a plantation should start on the settlement side and grow outward
  — but once the worker is standing in the zone, cells equidistant from home form an ARC as wide
  as the nursery, and measured that had the forester crossing 48 m between plantings.
- The planting action is 24 s rather than the standard 30, which leaves room for the ~6 s step.
  Measured over three minutes in `jobs.test.ts`, because a rate that depends on how far apart two
  holes are can only be asserted by counting.

## Consequences

ADR 0028's "a planted tree never grows" consequence is paid off, and its reasoning was right about
the cost: this IS per-tree state, and it is justified on the same ground the cell itself is — where
a forester has been, and when, is path-dependent over the whole match.

**The renderer needs a clock now.** A tree's size changes with no command behind it, so the
array-identity push that every other derived thing uses would freeze every sapling at the size it
was planted. `sync.ts` re-pushes once a second while anything is still growing, gated on the TICK
rather than on wall time — so a paused match stops growing on screen exactly as it has stopped
growing in the simulation.

> **This last clause was false when written, and is true now.**
> [ADR 0034](0034-a-field-is-worked-in-parcels.md) found it: `step()` incremented `tick` before its
> pause guard, so the tick this growth was gated on kept running while the match was paused, and a
> plantation matured through a pause on both sides at once. Growth is now measured against
> `state.grownTicks`, which counts the ticks the world lived. The sentence above describes the
> intent correctly; it took the crop clock to make it describe the code.

**A managed wood now has a cadence rather than a rate.** Two planted a minute and five minutes to
mature means about ten trees growing at any moment and about two becoming fellable a minute, which
is what one lumberjack consumes. One forester sustains one lumberjack; the player who wants two
needs two nurseries or a bigger one.

The checksum folds the tick beside its cell. Not decoration: the age decides what is fellable, so
two peers whose plantings landed a tick apart would agree for five minutes and then disagree about
whether a lumberjack may set out — a divergence that surfaces as a stall on one side only.
