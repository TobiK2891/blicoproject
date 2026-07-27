/**
 * What ground each kind of zone may be brushed onto.
 *
 * ## One predicate per kind, and nothing else
 *
 * Every rule here is `+ - * /`, comparisons and integer arithmetic (invariant 4), because a peer
 * re-derives them from the bake independently and a one-cell disagreement about whether a zone is
 * legal is a desync. No trigonometry, no `Math.hypot`, no distances that are not squared comparisons.
 *
 * The rules read the biome field the context now carries. `sim/context.ts` records why that does not
 * weaken the guard it used to state.
 *
 * ## Fertile and steppe
 *
 * **Fertile is Grass, Forest and Marsh.** **Steppe is Grass.** `biome.ts` describes its three open
 * classes as one moisture gradient — "forest where it is wet, steppe in the middle, desert where it is
 * dry" — so Grass IS the steppe, and the German UI already calls it *Wiese*. Grass therefore qualifies
 * as both fertile ground and pasture, which is harmless: a cell belongs to at most one zone, so no
 * cell is ever asked to be two things at once.
 *
 * Beach, Rock, Snow, Desert and Water grow nothing. Desert is the interesting exclusion and it is
 * deliberate — `biome.ts` guarantees a desert is ground with no water within reach, which is a real
 * statement about the land rather than a colour.
 */

import { Biome } from "../../terrain/biome";
import { FIELD_CLEARANCE, FISHING_LAND_REACH, TREE_REACH, ZONE_RADIUS } from "../config";
import type { SimContext } from "../context";
import { treeWithin, type TreeIndex } from "./trees";
import { navOf, zoneCellSizeOf } from "./grid";
import { ZoneKind, type ZoneKindId } from "./types";

/** Can something be grown or gathered here? Grass, Forest and Marsh — see the header. */
export function isFertile(biome: number): boolean {
  return biome === Biome.Grass || biome === Biome.Forest || biome === Biome.Marsh;
}

/** Is this open pasture? Grass only. */
export function isSteppe(biome: number): boolean {
  return biome === Biome.Grass;
}

/**
 * Is there land within `reach` of this cell that somebody could stand on?
 *
 * `walkable` rather than "height above zero", because the point of the question is whether a fisher
 * can get there — and a cliff above the waterline is land nobody can fish from. The bake's baseline
 * mask, not the effective one: a build pad must not turn a fishing zone illegal, and a zone painted
 * before a pad existed must not silently stop being valid after one does.
 */
function landWithin(ctx: SimContext, i: number, j: number, reach: number): boolean {
  const last = ctx.size - 1;
  const span = Math.ceil(reach / ctx.cellSize);
  const reach2 = reach * reach;
  for (let dj = -span; dj <= span; dj++) {
    const nj = j + dj;
    if (nj < 0 || nj > last) continue;
    for (let di = -span; di <= span; di++) {
      const ni = i + di;
      if (ni < 0 || ni > last) continue;
      const metresX = di * ctx.cellSize;
      const metresZ = dj * ctx.cellSize;
      if (metresX * metresX + metresZ * metresZ > reach2) continue;
      if (ctx.walkable[nj * ctx.size + ni] === 1) return true;
    }
  }
  return false;
}

/**
 * Would `kind` be legal on cell `(i, j)`, ignoring range and ownership?
 *
 * The ground half of the rule only. Range and overlap are separate because they fail for reasons the
 * player fixes differently — "too far from your settlement" and "already a fishing zone" are not the
 * same problem as "nothing grows on rock".
 */
export function groundAllows(
  ctx: SimContext,
  trees: TreeIndex,
  kind: ZoneKindId,
  zi: number,
  zj: number,
  /**
   * Cells holding a planted tree.
   *
   * Passed in rather than reached for, because this module knows nothing about `GameState` and should not
   * start to. A planted tree counts as a tree for both rules that ask about trees — that is what makes a
   * plantation turn ground into legal foraging ground and take it away from the plough.
   */
  planted?: ReadonlySet<number>,
): boolean {
  // `(zi, zj)` are ZONE cells — 8 m. Ground is sampled at the nearest NAV vertex, because 16 m is the
  // finest the terrain actually carries; see `zones/grid.ts`.
  const nav = navOf(ctx, zi, zj);
  const cell = nav.j * ctx.size + nav.i;
  const biome = ctx.biome[cell]!;
  const step = zoneCellSizeOf(ctx.cellSize);
  const x = zi * step;
  const z = zj * step;

  switch (kind) {
    case ZoneKind.Foraging:
      return isFertile(biome) && treeWithin(ctx, trees, x, z, TREE_REACH, planted);
    case ZoneKind.Deforestation:
      return isFertile(biome);
    case ZoneKind.Reforestation:
      return isFertile(biome);
    case ZoneKind.Fishing:
      // Water the fish are in, plus a bank to stand on. `isWater` covers sea, lake AND river channel,
      // which is what makes a river fishable without a second rule. The bank search runs on the NAV
      // grid, because walkability is a nav-grid fact.
      return ctx.isWater[cell] === 1 && landWithin(ctx, nav.i, nav.j, FISHING_LAND_REACH);
    case ZoneKind.Agriculture:
      // A field needs open ground: the same tree test as foraging, negated — and at a SHORTER reach, so a
      // trunk one cell away refuses the ground but one two cells away does not. Trees are not cleared by
      // ploughing: the player fells them first, which is what connects the two zone kinds, and the shorter
      // reach is what makes that felling enough. See `FIELD_CLEARANCE`.
      return isFertile(biome) && !treeWithin(ctx, trees, x, z, FIELD_CLEARANCE, planted);
    case ZoneKind.Meadow:
      return isSteppe(biome);
    default:
      return false;
  }
}

/**
 * Is this cell within its settlement's working radius?
 *
 * Squared comparison against the CORE's position, so no square root and no float that could differ by
 * an ulp between peers. Measured to the cell's own vertex rather than a cell centre, because that is
 * the position everything else in the simulation uses for a cell.
 */
export function withinZoneRadius(
  ctx: SimContext,
  coreX: number,
  coreZ: number,
  zi: number,
  zj: number,
): boolean {
  const step = zoneCellSizeOf(ctx.cellSize);
  const dx = zi * step - coreX;
  const dz = zj * step - coreZ;
  return dx * dx + dz * dz <= ZONE_RADIUS * ZONE_RADIUS;
}
