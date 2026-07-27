# Icon credits

Seven HUD icons, built for this project and downscaled from the authored art in
`Blico Assets\2D\`.

| File | Source art | Used for |
| --- | --- | --- |
| `goods/wood.png` | `Goods/Wood.png` | Wood — what a lumberjack produces |
| `goods/grain.png` | `Goods/Wheat.png` | Grain — what a farmer produces |
| `goods/food.png` | `Goods/Food.png` | Food — the only consumable |
| `goods/wool.png` | `Goods/Wool.png` | Wool — buys a new family |
| `ui/work.png` | `Building menu/Work.png` | The job button on a family's row |
| `ui/storage.png` | `Building menu/Storage.png` | The storage button on a family's row |
| `ui/relocate.png` | `Building menu/Relocate.png` | Moving a family into other quarters |

The file name follows the GOOD, not the source art — the grain icon is authored as
`Wheat.png`, and code that had to remember that would be one more thing to get wrong.

## Regenerating them

The authored files are 1024²–1254² PNGs of 1.1–2.4 MB each; seven of those is ~12 MB of
download for seven chips that render at 48 CSS pixels. They are reduced to 128² by
`tools/icons.mjs`, which brings them all to ~147 kB together:

```bash
node tools/icons.mjs build "<src>/Goods/Wood.png" packages/client/public/icons/goods/wood.png 128 --key
node tools/icons.mjs build "<src>/Goods/Food.png" packages/client/public/icons/goods/food.png 128
```

`--key` is needed for exactly three of them — `Wood`, `Wheat` and `Wool` are RGB with
no alpha channel and sit on a white background, while `Food`, `Work`, `Storage` and
`Relocate` already carry real transparency. Passing `--key` where it is not needed is harmless;
omitting it where it is needed leaves a white tile on a dark panel.

The key floods in from the image border rather than thresholding luminance, because
`Wool.png` is a **cream sheep on white** — 6.3 % of it sits in the 200–240 luminance
band, and any threshold that removes the background also punches holes through the
brightest fleece. What separates matte from ink is being reachable from the edge, not
being bright.
