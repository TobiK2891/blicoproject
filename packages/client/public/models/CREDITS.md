# Model credits

The models here are free assets from **Poly Pizza**, licensed under **CC-BY**
(Creative Commons Attribution). They are used as native binary glTF (`.glb`),
copied directly from Poly Pizza's glTF download.

This file lists exactly what ships in this directory. It was inherited from the
predecessor project, which credited dozens of models — troops, ships, buildings,
farmland, gold, fish — none of which exist here. A licence document that describes
assets that are not present is not doing its job, so it has been trimmed to the
truth. Anything added later must be added here in the same commit.

## Models used

| Kind | Variants | Source |
| --- | --- | --- |
| forest | `pine1`–`pine5` | Poly Pizza (Pine) |
| forest | `tree1`–`tree5` | Poly Pizza (Tree) |
| stone | `rock1`–`rock5` | Poly Pizza (Rock / Rocks) |

Mountains are not model assets: they are procedural terrain, generated as ridged
multifractal relief (`@blico/shared/terrain/base.ts`).

Grass tufts (the predecessor's `pasture` models) were removed. At the few metres of
spacing that reads as ground cover they cost hundreds of thousands of instances for
detail visible only from a few metres away, and the biome colour already carries the
meadow.

> **TODO (attribution):** CC-BY requires naming each model's individual author.
> Fill in the creator and the model URL per row from the corresponding Poly Pizza
> page **before any public or commercial release** — and surface this file in a
> credits screen, which [ADR 0020](../../../../docs/adr/0020-proprietary-license.md)
> records as still missing.
