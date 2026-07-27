/**
 * The zone grid: half a navigation cell, and the one place that conversion lives.
 *
 * ## Why zones are not on the navigation grid
 *
 * Everything else in the simulation measures ground in 16 m navigation cells, because that is what
 * walkability, biome and elevation are sampled at. Zones were too, and 16 m turned out to be too coarse
 * to brush a wood with: a stroke could not follow a treeline or keep out of a river bend without
 * spilling into it, so the shape a player drew and the shape they got were visibly different.
 *
 * So a zone cell is **8 m — one subdivision of a nav cell**, and this module is the only place that
 * knows it. Two grids in one simulation is a real cost and it is paid for one reason: a zone is the one
 * thing a player draws freehand, and drawing is the only interaction where the raster's coarseness is
 * something they can see.
 *
 * ## What is NOT subdivided, and why that is safe
 *
 * Biome, water and walkability are still sampled per NAV vertex. A zone cell takes the values of its
 * nearest one (`navOf`), so four zone cells inside one nav cell agree about their ground — which is
 * correct rather than a compromise: the terrain genuinely has no detail below 16 m, so pretending
 * otherwise would invent information the heightfield does not carry.
 *
 * What the finer grid buys is the SHAPE of the selection, not finer terrain. Those are different
 * things, and conflating them is how someone would later "improve" this by interpolating a biome.
 */

import type { SimContext } from "../context";

/**
 * Zone cells per navigation cell, per axis.
 *
 * Two, giving 8 m cells. Four would give 4 m and sixteen times the cells — a full-radius zone would be
 * ~12 300 of them and the derived owner map would be 64 MB on the largest map, which is a memory
 * decision rather than a resolution one and was deliberately not taken.
 */
export const ZONE_SUBDIV = 2;

/** Zone cells along one axis, for a nav raster of `size` vertices. */
export function zoneSizeOf(size: number): number {
  return (size - 1) * ZONE_SUBDIV + 1;
}

/** Edge of a zone cell in metres. */
export function zoneCellSizeOf(cellSize: number): number {
  return cellSize / ZONE_SUBDIV;
}

export function zoneSize(ctx: SimContext): number {
  return zoneSizeOf(ctx.size);
}

export function zoneCellSize(ctx: SimContext): number {
  return zoneCellSizeOf(ctx.cellSize);
}

/** World position of a zone cell index. */
export function zoneCellWorld(ctx: SimContext, cell: number): { x: number; z: number } {
  const span = zoneSize(ctx);
  const zi = cell % span;
  const zj = (cell - zi) / span;
  const step = zoneCellSize(ctx);
  return { x: zi * step, z: zj * step };
}

/** Zone cell index containing a world position, clamped to the raster. */
export function zoneCellAt(ctx: SimContext, x: number, z: number): number {
  const span = zoneSize(ctx);
  const step = zoneCellSize(ctx);
  const last = span - 1;
  let zi = Math.floor(x / step);
  let zj = Math.floor(z / step);
  if (zi < 0) zi = 0;
  else if (zi > last) zi = last;
  if (zj < 0) zj = 0;
  else if (zj > last) zj = last;
  return zj * span + zi;
}

/**
 * The navigation vertex a zone cell takes its ground from — the NEAREST one.
 *
 * Nearest rather than the containing one's corner, so the four zone cells inside a nav cell are not all
 * assigned to its lower-left vertex. Round-half-up is fine and needs no tie-break rule: `ZONE_SUBDIV`
 * is even, so a zone cell never falls exactly halfway between two vertices.
 */
export function navOf(ctx: SimContext, zi: number, zj: number): { i: number; j: number } {
  const last = ctx.size - 1;
  let i = Math.round(zi / ZONE_SUBDIV);
  let j = Math.round(zj / ZONE_SUBDIV);
  if (i < 0) i = 0;
  else if (i > last) i = last;
  if (j < 0) j = 0;
  else if (j > last) j = last;
  return { i, j };
}

/** Split a zone cell index into its column and row. */
export function zoneCellCoords(span: number, cell: number): { zi: number; zj: number } {
  const zi = cell % span;
  return { zi, zj: (cell - zi) / span };
}
