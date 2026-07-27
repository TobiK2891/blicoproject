/**
 * Which zone owns which cell — derived, cached, never state.
 *
 * ## Why a whole map rather than a search
 *
 * "Is this cell already in a zone?" is asked once per painted cell, and a brush stroke covers hundreds.
 * Answering it by scanning every zone's cell list would be O(cells × zones × cells): a settlement with a
 * dozen zones of several hundred cells each turns one `paintZone` into millions of comparisons. One
 * `Int32Array` indexed by cell answers it in a load.
 *
 * ## Two layers, and only one of them is an array
 *
 * A nursery may share ground with the kinds whose rules do not contradict a tree standing there
 * (`mayShare`), so one owner per cell is no longer enough. The obvious fix — a second `Int32Array` — would
 * double a 16 MB allocation on the largest map for a layer that is usually empty and never dense.
 *
 * So the exclusive kinds keep the array and nurseries get a `Map`. A nursery is bounded by
 * `MAX_ZONE_CELLS` per zone and a handful of zones per settlement, so the Map holds thousands of entries
 * where the array holds a million — and it costs nothing at all in a match with no forester.
 *
 * ## The staleness check is array identity
 *
 * `state.zones` is copy-on-write — every command that changes a zone replaces the array, exactly as
 * `buildings` and `families` already do. So comparing the array REFERENCE the map was built from detects
 * any change to any zone, including one that leaves the zone COUNT unchanged. A count comparison, which is
 * what `syncTerrain` can get away with for pads, would silently miss cells being added to an existing zone
 * — and the symptom would be one peer allowing a paint the other refuses.
 *
 * That makes copy-on-write load-bearing rather than merely tidy. `zones.test.ts` asserts it directly.
 *
 * ## What it costs
 *
 * A rebuild clears `zoneSize²` int32s — 16 MB and a few milliseconds on the largest map. It happens when a
 * zone changes, which is once per brush stroke, so roughly once a second while a player is actively
 * painting and never otherwise. Cheap enough not to need an incremental path; if the budget table ever says
 * otherwise, the fix is to write only the changed cells and keep a revision counter.
 */

import type { SimContext } from "../context";
import type { GameState, Zone } from "../types";
import { zoneSize } from "./grid";
import { mayShare, ZoneKind, type ZoneKindId } from "./types";

/** No zone owns this cell. Zone ids start at 1, so zero is free by construction. */
export const NO_ZONE = 0;

export interface ZoneMap {
  /** Zone id per cell for the EXCLUSIVE kinds, or `NO_ZONE`. Nurseries are not in here. */
  readonly owner: Int32Array;
  /** Cell → nursery zone id, for the one kind that layers over others. Sparse; see the header. */
  readonly nursery: Map<number, number>;
  /** Kind per zone id, so a caller can ask whether an occupant may be shared with. */
  readonly kindOf: Map<number, ZoneKindId>;
  /** The `zones` array this was built from. Reference equality is the staleness check. */
  readonly builtFrom: readonly Zone[];
}

/** Build the map from scratch. Callers should go through `zoneMapFor`, which memoises. */
export function buildZoneMap(ctx: SimContext, zones: readonly Zone[]): ZoneMap {
  // Indexed by ZONE cell, so four times the nav raster: 16 MB on the largest map against 4 MB before
  // zones were subdivided. Paid on a paint or an erase, roughly once a second while a player brushes.
  const span = zoneSize(ctx);
  const owner = new Int32Array(span * span);
  const nursery = new Map<number, number>();
  const kindOf = new Map<number, ZoneKindId>();
  for (const zone of zones) {
    kindOf.set(zone.id, zone.kind);
    if (zone.kind === ZoneKind.Reforestation) {
      for (const cell of zone.cells) nursery.set(cell, zone.id);
    } else {
      for (const cell of zone.cells) owner[cell] = zone.id;
    }
  }
  return { owner, nursery, kindOf, builtFrom: zones };
}

/**
 * The zone-owner map for the current state, rebuilt only if the zone array has been replaced.
 *
 * Takes the holder rather than returning into it so the cache can live on the runtime without this
 * module importing it — `SimRuntime` holds a `zoneMap` slot and passes it in.
 */
export function zoneMapFor(
  ctx: SimContext,
  state: GameState,
  cache: { zoneMap: ZoneMap | null },
): ZoneMap {
  if (cache.zoneMap && cache.zoneMap.builtFrom === state.zones) return cache.zoneMap;
  cache.zoneMap = buildZoneMap(ctx, state.zones);
  return cache.zoneMap;
}

/**
 * Is `cell` free for a zone of `kind`, ignoring ground and range?
 *
 * Consults both layers, and asks `mayShare` about whatever is already there — so the answer is the same
 * whichever of two shareable kinds happens to arrive second.
 */
export function cellFreeFor(map: ZoneMap, cell: number, kind: ZoneKindId): boolean {
  const exclusive = map.owner[cell] ?? NO_ZONE;
  if (exclusive !== NO_ZONE) {
    const other = map.kindOf.get(exclusive);
    if (other === undefined || !mayShare(other, kind)) return false;
  }
  const layered = map.nursery.get(cell);
  if (layered !== undefined) {
    const other = map.kindOf.get(layered);
    if (other === undefined || !mayShare(other, kind)) return false;
  }
  return true;
}

/** The id of the zone of `kind`'s own layer standing on `cell`, or `NO_ZONE`. */
export function ownerOnLayer(map: ZoneMap, cell: number, kind: ZoneKindId): number {
  if (kind === ZoneKind.Reforestation) return map.nursery.get(cell) ?? NO_ZONE;
  return map.owner[cell] ?? NO_ZONE;
}

/** Every zone id standing on `cell`, across both layers. For the rubber, which takes all of them. */
export function zonesOnCell(map: ZoneMap, cell: number): number[] {
  const out: number[] = [];
  const exclusive = map.owner[cell] ?? NO_ZONE;
  if (exclusive !== NO_ZONE) out.push(exclusive);
  const layered = map.nursery.get(cell);
  if (layered !== undefined) out.push(layered);
  return out;
}

/**
 * Merge `cells` into a sorted, deduplicated cell list.
 *
 * Zones keep their cells ascending and unique, which the RLE in the snapshot needs to produce runs at
 * all and which makes two zones' cell sets comparable as arrays. Returns a NEW array — the caller is
 * replacing the zone anyway.
 */
export function mergeCells(existing: readonly number[], added: readonly number[]): number[] {
  const out = existing.slice();
  for (const cell of added) out.push(cell);
  out.sort((a, b) => a - b);
  let write = 0;
  for (let read = 0; read < out.length; read++) {
    if (read > 0 && out[read] === out[read - 1]) continue;
    out[write++] = out[read]!;
  }
  out.length = write;
  return out;
}

/** Remove `cells` from a sorted cell list, returning a new one. */
export function removeCells(existing: readonly number[], removed: ReadonlySet<number>): number[] {
  const out: number[] = [];
  for (const cell of existing) if (!removed.has(cell)) out.push(cell);
  return out;
}
