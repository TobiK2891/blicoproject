# 7. Asymmetric landscapes, with fairness made visible

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Running hydraulic erosion produces valleys, ridge lines and alluvial fans — and
those are inherently unequal. One player's basin will have more flat ground than
another's. Competitive RTS maps usually solve this by mirroring or rotating one
authored half, which guarantees balance and destroys the naturalism that was the
entire reason for simulating erosion.

## Decision

The landscape stays asymmetric. Fairness is not enforced geometrically — it is
made **visible**.

Every spawn reports a score with four named components:

| Component | Weight | Meaning |
| --- | --- | --- |
| `buildable` | 0.45 | share of the evaluation window flat enough to build on |
| `forest` | 0.20 | forest cover in reach, saturating at a comfortable supply |
| `rock` | 0.15 | exposed rock in reach, likewise |
| `water` | 0.20 | water access, peaking at 10 % cover and falling off past it |

Buildable land dominates because without it nothing else matters. Water is a peak
rather than a ramp: no water is bad, all water is worse.

The generator proposes spawns, the author can move or reroll any of them, and
`validateSpawn` names concrete problems (`underwater`, `too-steep`,
`off-main-landmass`, `too-close`, `no-buildable-land`) instead of a single verdict.

Scoring uses summed-area tables: O(cells) to build, four array reads per query.
That is what keeps re-scoring interactive while a spawn is being dragged across a
1025² map.

Placement is greedy — highest score subject to the minimum separation — and when
the map genuinely cannot hold the requested spacing, the separation is **relaxed
in 20 % steps and the value actually used is reported**. A map that had to fall
back to 700 m says so rather than silently pretending.

No mirrored-map mode. If competitive play later needs one, it is a new ADR.

## Consequences

- Maps look like landscapes, not like tournament brackets.
- An unfair start is a visible number, so the author can fix it in seconds.
- Measured on default parameters, all three footprints place every requested spawn:
  4 spawns at 700 m (4 km map), 1500 m (8 km), 2900 m (16 km).
- Competitive parity is the author's judgement call, not a guarantee from the tool.
- The score weights are opinions. They are constants in one place
  (`terrain/spawns.ts`) precisely so they can be argued with.

## Known limitations

- Nothing scores the *routes between* spawns — chokepoints, distance asymmetry,
  whether one player has a natural wall. The navigation field already computes
  connected regions, so a path-based metric is the obvious next addition.
- Team assignment is not modelled. Spawns are a flat list; 2v2 wants pairs placed
  near each other and far from the other team.
