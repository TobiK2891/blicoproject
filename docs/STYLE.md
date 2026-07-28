# Asset style — the parts this repo depends on

> **This is an excerpt, not the specification.** The authoritative document is
> `STYLE.md` in the **Blico Assets** repository, which also covers the Node/three.js
> and Blender build pipelines, the part helpers, winding guards and render
> procedures — none of which has a consumer in Blico 2.
>
> What is reproduced here is the part Blico 2's *code* asserts against, because
> `econ/buildings.ts` and `render/units/catalogue.test.ts` cite this contract by
> name and a reader of this repository could not previously find it. If the two
> ever disagree, the assets repository wins and this file is the stale one.

The golden rule there: **flat shaded, untextured, angular, very few polygons**,
every surface on one of exactly two grey materials, outer bounding box filling its
size class exactly.

## The palette is two materials, and that is a binding limit

Exactly **two** materials, linear RGB, **Metallic 0.0 · Roughness 0.55**, no
textures.

| Material | Linear RGB | Applies to |
| --- | --- | --- |
| `GrayLight` | 0.72, 0.72, 0.72 | Walls, gables — every large enclosing surface |
| `GrayDark` | 0.28, 0.28, 0.28 | Roof, timber frame, foundation, doors, openings, chimney |

The spec calls these **placeholders for a later recolour**, and says the split is
what matters: two names, so retinting the whole set is two edits. That recolour is
[ADR 0036](adr/0036-both-palette-halves-carry-the-colour.md) — both halves now carry
the player's colour, the dark one scaled by `0.28 / 0.72` in linear space, which is
why those two numbers are constants in `render/units/tint.ts` and asserted against
every shipped GLB in `catalogue.test.ts`.

**Never introduce a third material or a per-asset variant** — that is what breaks the
recolour. The spec records one accepted cost of the rule: on `LivingQuarter3` the
stone ground storey shares `GrayDark` with the roof and the timber, so a recolour
tints them together, and separating them would need the third material the rule
forbids.

**Metallic must stay 0.0.** At 0.40 a directly lit `GrayDark` face picks up enough
specular to render *brighter* than `GrayLight`, and the tonal split — the whole point
of the palette — disappears at some sun angles.

**On a store, the product is light and the structure is dark.** "Light = enclosing
surface" is right for a dwelling and wrong for a warehouse: built the obvious way, a
log store is dark frame, dark roof and dark logs, one flat mass with no split at all.
So canvas, cloth, sacks, baskets, nets, fish, herbs and stored timber are light;
framing timber, rope, stone, iron, thatch, shingles, crates and barrels are dark.

## Size classes, which the simulation's footprints come from

1 unit = 1 m, ground at y = 0, front facade toward +Y. Every building **fills its
class box exactly** in x and z, to the millimetre; roof overhang counts toward the
box, so walls are inset rather than the roof protruding.

| Class | Footprint | Max ridge | three.js tris | Examples |
| --- | --- | --- | --- | --- |
| **B** | 1 × 1 m | 1.2 m | ≤ 900 | Tiling deck segment — bridge |
| **O** | 3 × 3 m | 3.5 m | ≤ 3 000 | Outpost — one shelter and its gear |
| **S** | 4 × 4 m | 4.5 m | ≤ 4 200 | Hut, shed, rack, well house |
| **T** | 5 × 5 m | 7.0 m | ≤ 6 000 | Town house, bakery, granary |
| **H** | 10 × 5 m | 6.0 m | ≤ 8 000 | Hall — warehouse, long-span store |
| **M** | 8 × 8 m | 7.0 m | — | House, smithy, storage |
| **C** | 10 × 10 m | 4.0 m | ≤ 14 000 | Compound — encampment, settlement centre |
| **L** | 12 × 12 m | 10.0 m | — | Town hall, church nave |

**A footprint is a pair, not a number.** The ladder began as all squares and is not:
class **H** is the first non-square entry, because a warehouse is a hall and a hall is
long. Every footprint is a multiple of the 0.25 m build-pad quantum
([ADR 0010](adr/0010-build-pads.md)), so a placed building's pad derives from its
class. Height may vary within a class; the footprint may not.

**Class C is not a building.** A compound is an open site — a levelled pad with things
standing on it — so it has no ridge, and its height cap covers the tallest tent rather
than a roof.

## Five construction states, shipped as five assets

Named `<Building>.<state>`: `foundation`, `stage1`, `stage2`, `stage3`, `finished`.
The finished state fills the class box exactly; earlier states share the same pad and
must never exceed it, though they may be smaller. Part positions stay identical across
states, so a state swap reads as progress rather than a jump.

A **compound's** states add whole objects instead of layers — site cleared, then the
first tents, then the fire, then the store — and it carries its levelled pad in every
state, so all five measure the class footprint and a state swap does not shift the
footprint.

Two consequences that land in this repository: `Granary` and `LogStorage` ship their
`foundation` and `stage1` with **only** `GrayDark`, which is why those states carried
no player colour at all before ADR 0036; and `catalogue.test.ts` checks the art's
bounding box against its class box per kind, with an explicit list of the kinds known
to exceed it.
