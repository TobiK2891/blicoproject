# 36. Both halves of the palette carry the player's colour

- **Status:** Accepted
- **Date:** 2026-07-28

## Context

Every authored model ships two materials, `GrayLight` and `GrayDark`. Only the first was tinted; the
second was painted a fixed grey, `NEUTRAL_COLOUR = 0x4a4a4a`, the same for all eight players. The
report was that only part of a model is coloured, and it is exactly right.

`tint.ts` said `GrayLight` was "walls and tunics". On every unit GLB it is the **mannequin body**
(5 732 triangles) and `GrayDark` is **every garment and prop**. So a villager's *skin* was the player
colour and its clothes were grey — the inversion of what the docstring claimed, and of what anyone
would want.

Worse for buildings: `Granary.foundation`, `Granary.stage1`, `LogStorage.foundation` and
`LogStorage.stage1` ship **only** `GrayDark`. Those four states carried no player colour at all.

Measured, the shipped split was **4.05 : 1 (purple) to 7.21 : 1 (gold)** in relative luminance — a
*per-colour* ratio, because a fixed grey ignores the player. A neighbouring docstring claimed
`TINT_STRENGTH = 1.0` collapses the split; measured it was 2.49 : 1 to 6.70 : 1, narrower but never
collapsed. That claim was never true, which is worth saying so this ADR does not record a false
history.

## Decision

**The dark half is the light half scaled in linear space by the ratio the assets were authored at.**

```ts
export const AUTHORED_LIGHT_LINEAR = 0.72;
export const AUTHORED_DARK_LINEAR = 0.28;
export const DARK_RATIO = AUTHORED_DARK_LINEAR / AUTHORED_LIGHT_LINEAR; // 0.3889
```

`Color` stores the linear working space, so `multiplyScalar(DARK_RATIO)` is exactly the authored
relationship rather than a guess that looks similar. `NEUTRAL_COLOUR` is deleted;
`TINTED_MATERIAL`/`NEUTRAL_MATERIAL` become `LIGHT_MATERIAL`/`DARK_MATERIAL` and
`MaterialPair { tinted, neutral }` becomes `{ light, dark }`, typed `MeshStandardMaterial` and not
`Material` — `Material` declares no `color`, so a test reading one would not typecheck.

**The building plinth is the player's dark.** It was hard-wired to the neutral material; a foundation
belongs to whoever built it.

**The constants are asserted against the shipped GLBs, not against a document.** `catalogue.test.ts`
opens each model and checks `pbrMetallicRoughness.baseColorFactor[0]` equals `AUTHORED_LIGHT_LINEAR`
or `AUTHORED_DARK_LINEAR` — glTF defines that factor as linear — with `roughnessFactor 0.55` and
`metallicFactor 0`. `STYLE.md` lives in another repository; the assets are here. This is the test that
catches an asset re-export drifting the authored greys.

## Consequences

**The split becomes uniform at 2.571 : 1**, from a per-colour 4.05–7.21 : 1. Roofs, tunics and
plinths therefore get *lighter*. That number is the point of this record: `DARK_RATIO` is the one knob,
and without the measurement written down the first reviewer lowers it against no written
counter-argument. The tests assert the ratio, so tuning it is one edit.

| player | light | dark | relative luminance |
| --- | --- | --- | --- |
| blue | `#7a97d1` | `#4e6188` | 0.308 → 0.120 |
| red | `#d57b72` | `#8b4f49` | 0.295 → 0.115 |
| green | `#7dac77` | `#4f704b` | 0.352 → 0.137 |
| gold | `#d6b76d` | `#8c7745` | 0.494 → 0.192 |
| purple | `#9f84c3` | `#67547f` | 0.278 → 0.108 |
| cyan | `#77b9b4` | `#4c7975` | 0.421 → 0.164 |
| orange | `#da946c` | `#8e5f44` | 0.371 → 0.144 |
| magenta | `#c77ca2` | `#824f69` | 0.292 → 0.114 |

**A granary under construction now reads as its owner's**, which is the change most visible in play,
and a villager's clothes carry the colour instead of its skin.

**Two assets stay outside the tint path deliberately.** `Sheep.glb` is `White`/`Black` — a flock
belongs to a shepherd, not to a livery — and the wheat's colour is written by the crop layer. Worth
one sentence because `Wheat.high` also carries a material *named* `GrayLight`: the palette name
appears on ownerless art, so matching on the name alone is not sufficient reason to tint something.

**A full match holds 160 character materials rather than 16**, since `materialsFor` keys on
(role, owner) and both halves are now per-player. Both go through `patchMaterial`, so the fog is
applied to each and invariant 12 holds.

**Behaviour is four lines; the renames are a large mechanical diff with none of the result.** They
went in as two commits so the diff that changes what is on screen can be read on its own.

## Known limitations

**Two players with adjacent hues are now distinguishable by hue only, at both luminances.** The fixed
grey used to give every model one identical anchor, which was an accidental aid to telling red from
orange at a distance. If that turns out to matter the answer is the palette's hue spacing, not a
second grey.
