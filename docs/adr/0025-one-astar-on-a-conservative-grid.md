# 25. One A\* on a conservatively aggregated grid, with integer costs

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

The predecessor carried two nearly identical A\* implementations, and both built their
search grid by sampling: five arbitrary points per cell, taking the **first** hit — OR
semantics. Its own documentation records the consequence: ships sailed through gaps
narrower than one cell, because "some probe found water" was read as "this cell is
water".

Its heuristic used `Math.hypot`. That is the one function invariant 4 singles out as
**not bit-specified**, sitting in the middle of determinism-critical code.

And its search budget was **per query**. With a command cap of 16 and eight players,
one tick can legitimately contain 128 A\* runs.

## Decision

**One** A\*, on a 32 m grid built by **2×2 AND aggregation**, with integer octile costs.

### The grid

`PATH_CELL = 32 m` is exactly 2×2 nav cells, giving 128 / 256 / 512 nodes per axis.

| grid | nodes (1025²) | why not |
| --- | --- | --- |
| 16 m (1:1) | 1.05 M | a 16 km diagonal is 1 448 cells, ~43 k expansions for a tight corridor → double-digit ms **per order**; eight players in one tick is a 200 ms hitch |
| **32 m (2×2)** | **262 k** | diagonal 724, ~22 k expansions typical; worst case ~131 k, and only for near-impossible paths |
| 64 m (4×4) | 66 k | too coarse against a 16 m walkability raster; too much real terrain disappears |

**No probes.** Node `(ci, cj)` covers vertices `{2ci, 2ci+1} × {2cj, 2cj+1}` and is
walkable **iff all four are (AND)**. AND is the safe direction: it can only make the
graph more conservative, never let a unit into water. Under AND semantics every point
inside a walkable node is a valid standing position by construction, so the **anchor is
the exact geometric centre, computed and never stored** — which also saves the
predecessor's two `Float64Array` lookup tables, 4 MB.

The price, stated plainly rather than hidden: a legitimately passable 16 m corridor —
one nav cell wide — vanishes from the search graph. On a 4–16 km map that is a
one-cell land bridge. Two things keep this honest instead of surprising:
`pathGrid.region` is the simulation's **only** reachability answer, so the UI says "not
reachable" consistently rather than accepting an order that then fails; and the editor
gets a path overlay from the same `buildPathGrid`, so an author can see what units can
actually use.

### Integer octile costs

`10` straight, `14` diagonal; `h = 14·min(dx, dz) + 10·(max − min)`. Admissible, and
every `g`/`f`/`h` is exact int32 — no `√2`, no `Float64Array`, no accumulated float sums
inside the search. Determinism becomes a property of the arithmetic instead of an
argument about IEEE-754. The real metre length is computed once at the end from the
finished polyline.

The heap is parallel `Int32Array`s with a total order of **(f ascending, then h
ascending, then node index ascending)** — all integers, therefore exact, therefore two
peers pop in the same order. Lazy deletion plus a visit stamp, rather than clearing
262 144 entries per query.

### Budgets

`PATH_BUDGET` is a **constant 32 000 expansions per query**, and the per-tick budget
counts **expansions, not queries**. The first attempt used `nodes / 2`, which measured
at **48.5 ms for one query** on the large map — a whole tick, with sixteen allowed. The
region early-out, not the budget, is what keeps A\* away from the pathological cases.

### Partial paths

When the goal is in another region, `findPath` returns not `null` but the path to the
**reachable node with the smallest heuristic to the goal** — which is the best closed
node once the search exhausts its region, so it costs nothing extra and is
deterministic. The unit walks toward the goal and stops at the obstacle instead of the
UI refusing an order and thereby revealing knowledge the player does not have
(ADR 0022).

### LOS and string-pulling read the *fine* grid

`lineClear` samples every ≤ 8 m — half a nav cell, so no quad is skipped — against the
16 m raster, not the search graph. So the final polyline uses real 16 m geometry even
though the search was coarse. Early-out: if the straight line is clear there is no A\*
at all. String-pulling is greedy furthest-visible with lookback capped at 64 waypoints,
so it stays O(n).

`PathScratch` is **per process, not per match** (~6 MB once, rather than 6 MB × 50
matches), owned by the caller and passed in, so `shared` holds no module-level state.

## Consequences

- Five bugs were found by reading this code back before it ever ran, and one of them is
  the kind that only shows up in production: an int32 overflow could alias visit stamps
  after ~127 queries, producing a *nondeterministic path*. The others: the heap received
  `h = 0` instead of the real heuristic; `best` was tracked after the budget check
  rather than before; and `snapToWalkable` picked the lowest index rather than the
  nearest node, so a ring corner beat an edge midpoint √2 closer.
- `moveUnits` takes a **list** of unit ids: one order, one A\*, one shared path. So the
  tick budget scales with orders, not with selection size.
- A path **is** stored on the unit, as the deliberate exception to "nothing derivable is
  stored". Re-deriving would produce a *different* path, because the start has moved, so
  it is not derivable in the meaningful sense. It costs a place in the checksum and the
  snapshot.
- Checksum quantisation is 1/1024 m (~1 mm), not 1 m. The predecessor rounded to whole
  units because it used `Math.hypot` and needed slack for genuine float noise; hypot is
  banned here, so there is no legitimate divergence source and slack only delays
  detection — at 0.2 m/tick, 1 m rounding hides five ticks of drift.

## Known limitations

- The one-nav-cell corridor above. Mitigated by consistency and visibility, not removed.
- Unit separation is a simple pass, not a flocking model. With one unit per player it is
  barely exercised.
- The 32 000-expansion constant is measured on the three map sizes that exist. A larger
  raster would need it revisited, and `sim/budget.test.ts` is where that would show up.
