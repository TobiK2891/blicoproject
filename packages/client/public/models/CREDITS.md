# Model credits

This project contains free models from **Poly Pizza**, licensed under
**CC-BY** (Creative Commons Attribution). The models are used as native binary
glTF (`.glb`), copied directly from Poly Pizza's glTF download.

## Models used

| Kind | Variants | Source |
| --- | --- | --- |
| forest | `pine1`–`pine5` | Poly Pizza (Pine) |
| forest | `tree1`–`tree5` | Poly Pizza (Tree) |
| fish | `fish1`, `fish2`, `fish3` | Poly Pizza (Fish) — static fish in the **map editor** only |
| units | `fish` | project owner (rigged + animated fish) — **in-game** ambient swimming schools (10–20 per fish node, fog-gated, distance-culled), replacing the static fish |
| pasture | `green`, `mix`, `yellow` | Poly Pizza (grass) |
| farmland | `wheat1`–`wheat3` | Poly Pizza (Field of wheat) |
| stone | `rock1`–`rock5` | Poly Pizza (Rock / Rocks) |
| gold | `gold1`–`gold5` | Poly Pizza (Gold rocks / Gold resource) |
| units | `medium-ship` | Poly Pizza (Medium ship) — buildable, movable explorer ship |
| units | `small-ship` | Poly Pizza (Small ship) — buildable route units, drafted into sea routes as ferries |
| units | `sheep`, `horse`, `shepherd`, `farmer`, `miner`, `lumberjack`, `citizen` | project owner (rigged + animated character/animal models) — decorative, non-selectable population units scattered around claimed nodes, settlements/cities & refineries |
| units | `troops/soldat_<armor>_<weapon>[_shield]` (24 GLBs: light/medium/heavy × spear/axe/sword/bow/longbow, melee +shield) | project owner (rigged + animated soldier models; clips Idle/Jog/Attack/Death) — militia, archer & infantry troops, chosen by loadout |
| units | `troops/soldat_<armor>_<weapon>[_shield]_pferd` (24 mounted GLBs; clips Idle/Walk/Gallop/Attack/Death) | project owner — cavalry (Reiter) troops, chosen by loadout |
| units | `troops/catapult` (clip Shoot only) | project owner — catapult / siege engine |
| buildings/economy | `goldschuerfer`, `goldgraeber` | temporarily reuse the stone-building models (`steinbruch` / `steinmetz`) until dedicated gold-mining models exist |
| buildings | `settlement`, `settlement-palisade`, `town`, `town-palisade`, `town-wall` | project owner (custom settlement / city models) |
| buildings/economy | per-kind resource (`farm`, `holzfaeller`, …), production (`schmiede`, `weber`, …) & storage (`lagerhaus`, `speicher`) models | project owner (custom). `schneiderei` reuses the `weber` model. |
| buildings | `harbor-small`, `harbor-big` | project owner (custom harbor models) — levels 1/2 |
| roads | `road-tile`, `bridge` | Poly Pizza (Road Tile / Bridge) |
| robber | `bandit-camp` | Poly Pizza (Bandit Camp) |

UI icons in `public/icons/` (resources, refined/military goods, military
equipment, dice faces) were provided by the project owner. White backgrounds are
keyed to transparent by `packages/client/scripts/cutIconBackground.mjs` (an edge
flood-fill that cuts the background — RGB and RGBA inputs — while leaving interior
white intact), so the icons read cleanly on light AND dark UI.

Mountains are rendered as procedural terrain peaks (no model asset). Stone and
gold nodes also raise a small rugged hill (procedural terrain) under their models.

> **TODO (attribution):** CC-BY requires naming each model's author. Fill in the
> individual creator + model URL per row from the corresponding Poly Pizza page
> before any public/commercial release.
