# 32. An explorer is a second unit kind, and the kind is what withholds a capability

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

For four milestones there was exactly one unit: the settler party. `UnitKind` existed with one
member, `config.stats` had one row, and the snapshot decoder hardcoded `UnitKind.Settlers`
with a comment saying a future kind would arrive with a `SIM_VERSION` bump.

An explorer is that kind. One person, twice as fast, whose only purpose is to turn time into
revealed ground.

## Decision

**The stat table is read per kind, and every reader already did.** `movement.ts` and `fog.ts`
took `config.stats[unit.kind]` from the start; only the spawn separation in `step.ts` had the
party's row hardcoded, and that was harmless with one kind. So the second kind cost one line
in `step.ts` and a row in the table — which is the payoff for having written the first one as
a table rather than as constants.

| | Settler party | Explorer |
| --- | --- | --- |
| Speed | 4 m/s | **8 m/s** |
| Sight | 384 m | 384 m |
| Radius | 6 m (fifteen figures) | 2 m (one person) |
| Figures drawn | 15 | 1 |
| Can found | yes, and is consumed doing it | **no** |

**The doubling is in the speed alone.** A scout's job is ground revealed per minute, and at
twice the pace it already opens twice as much. Doubling the radius as well would have
quadrupled the area per stamp — `stampVision` walks rays, so cost scales with the radius while
the revealed area scales with its square — and made one explorer about four times the vision
work of a party for every tick it moves. One number is an advantage; the other is a bill.

**An explorer costs five food, five wool AND one idle family.** The goods alone would have made
scouts a function of wool, so a settlement with a big pasture could field ten without noticing.
Taking a household is the rule the settler party already has — everybody in this game comes out
of a house — and it means the refusal for having nobody spare (`no-idle-family`) is one the
player has already met.

**`foundSettlement` asks for `Settlers` by name.** This is the point worth recording, because
the alternative reads identically today: the command could have checked "is this unit able to
found" via a capability flag, or simply have kept working on any unit. Asking for the KIND makes
an explorer's inability to found a RULE — `wrong-unit-kind`, reported like any other refusal, and
the same predicate the selection panel disables its button on. A capability flag would have been
a second place for the answer to live.

**The renderer branches on the kind, not on a figure count.** `settlerParty.ts` draws fifteen
figures for a party and one for an explorer, and the crowd-versus-individual difference is what
makes the two readable on the ground with no label anywhere.

## Consequences

The snapshot's `k` field was always encoded and never restored. It is restored now, and its
schema bound moved from `nonnegative()` to the actual kind count — which was untestable while
there was one kind, since any bound and no bound behaved the same. A rejoining client's explorer
would otherwise have come back as a settler party: half the speed, and able to found.

An explorer has no upkeep, because it is not a family. That is a small inconsistency with a
household leaving to become one, and it is deliberate: food is consumed per FAMILY by
`consumeFood`, and giving units an appetite would mean a second upkeep pass over a different
collection for one unit type.

Nothing stops a player fielding many explorers as long as the wool and the households last, and
nothing yet gives an enemy any answer to one. Scouting is unopposed until there is combat.
