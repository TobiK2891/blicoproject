/**
 * The desync detector: one 32-bit digest of the entire simulation state.
 *
 * Peers exchange it every hundred ticks. If two differ, they have diverged, and the tick it
 * first differs on is where to look. That only works if two properties hold, and both are
 * easy to break by accident:
 *
 * 1. **Everything in `GameState` is hashed.** A field that is state but not checksummed
 *    diverges silently and shows up much later as strange behaviour. `checksum.test.ts`
 *    mutates every field in turn and asserts the digest changes.
 * 2. **The order is fixed and total.** Players ascending by slot, units ascending by id,
 *    waypoints in path order. Nothing is iterated from a `Map` or a `Set`.
 *
 * ## Quantization is 1/1024 m, not 1 m
 *
 * The predecessor rounded positions to whole units. It had to: it used `Math.hypot`, which
 * is not bit-specified across engines, so real float noise accumulated and the checksum
 * needed slack to tolerate it. We banned `Math.hypot` (CLAUDE.md invariant 4), so there is
 * no legitimate source of divergence left — and slack now only delays detection. At 0.2 m
 * per tick, 1 m rounding hides five ticks of drift before it trips.
 *
 * `Math.imul` is used for the FNV multiply. It is exact 32-bit integer multiplication
 * specified by ECMAScript, so it is bit-identical everywhere; `rng.ts` already relies on it
 * for the same reason.
 */

// The exchange cadence is a protocol concern — how often peers compare — so it lives with the other
// wire limits rather than here.
import { CHECKSUM_EVERY } from "../protocol/limits";
import { PAD_STEP } from "../terrain/pads";
import type { SimContext } from "./context";
import type { GameState } from "./types";

/** Metres per checksum quantization step. */
export const CHECKSUM_STEP = 1 / 1024;

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * Incremental FNV-1a over 32-bit words.
 *
 * A class rather than a closure so the hot loop has no allocation and no captured scope,
 * and so `contextFingerprint` and this share one shape.
 */
class Fnv {
  private hash = FNV_OFFSET;

  byte(value: number): void {
    this.hash ^= value & 0xff;
    this.hash = Math.imul(this.hash, FNV_PRIME) >>> 0;
  }

  int(value: number): void {
    // Little-endian, four bytes. `| 0` first so a float never reaches the shifts.
    const v = value | 0;
    this.byte(v);
    this.byte(v >>> 8);
    this.byte(v >>> 16);
    this.byte(v >>> 24);
  }

  /** A world coordinate, quantized to millimetres. */
  coord(value: number): void {
    this.int(Math.round(value / CHECKSUM_STEP));
  }

  hex(): string {
    return (this.hash >>> 0).toString(16).padStart(8, "0");
  }
}

/**
 * Hash the whole state.
 *
 * `ctx` contributes the simulation version and the map identity, so "we are playing
 * different maps" or "we are running different rules" surfaces as a desync at the first
 * comparison rather than as units behaving oddly for a hundred ticks.
 */
export function checksumState(state: GameState, ctx: SimContext, simVersion: number): string {
  const f = new Fnv();

  f.int(simVersion);
  // First 32 bits of the bake hash. The whole thing adds nothing: if two peers hold
  // different maps, the first word differs with overwhelming probability.
  f.int(Number.parseInt(ctx.bakeHash.slice(0, 8), 16) | 0);

  f.int(state.tick);
  // The world's own clock, folded separately from the relay tick. Not redundant with it: the two diverge by
  // however long the match has spent paused, and everything that ages — a crop, a sapling, a family's
  // hunger — is measured against this one. Two peers that disagreed about it would agree on every position
  // and then disagree about whether a field was ready.
  f.int(state.grownTicks);
  f.int(state.phase);
  f.int(state.seed);
  f.int(state.nextUnitId);

  // Pause. Hashed as a presence flag plus its two fields, so "paused by nobody" and
  // "paused by slot 0 at tick 0" cannot collide.
  if (state.pause) {
    f.int(1);
    f.int(state.pause.by);
    f.int(state.pause.sinceTick);
  } else {
    f.int(0);
  }

  f.int(state.players.length);
  for (const player of state.players) {
    f.int(player.slot);
    f.int(player.control);
    f.int(player.lastPauseTick);
    f.int(player.padCount);
    // The running XOR fold, not the 131 KB bitset. XOR of a per-index mix is order-independent
    // and exact, so it cannot disagree between peers because of the order cells were revealed in
    // — and it means the checksum stays a few hundred mixes instead of a megabyte a scan.
    f.int(player.explored.fold);
  }

  // Settlements, in founding order. Every pad field is already an exact multiple of
  // `PAD_STEP` — `pads.ts` quantizes on creation for precisely this reason — so hashing them
  // as integers is lossless rather than approximate.
  f.int(state.nextSettlementId);
  f.int(state.settlements.length);
  for (const settlement of state.settlements) {
    f.int(settlement.id);
    f.int(settlement.owner);
    const pad = settlement.pad;
    f.int(Math.round(pad.x / PAD_STEP));
    f.int(Math.round(pad.z / PAD_STEP));
    f.int(Math.round(pad.halfX / PAD_STEP));
    f.int(Math.round(pad.halfZ / PAD_STEP));
    f.int(Math.round(pad.level / PAD_STEP));
    f.int(Math.round(pad.blend / PAD_STEP));
    f.int(settlement.coreId);
  }

  // Buildings, in id order. Position hashes as `PAD_STEP` integers — exactly like a pad's, and for
  // the same reason: it is quantized on creation, so this is lossless rather than approximate.
  f.int(state.nextBuildingId);
  f.int(state.buildings.length);
  for (const building of state.buildings) {
    f.int(building.id);
    f.int(building.owner);
    f.int(building.settlementId);
    f.int(building.kind);
    f.int(Math.round(building.x / PAD_STEP));
    f.int(Math.round(building.z / PAD_STEP));
    // Rotation cannot affect a rule — every check uses the enclosing circle — but it IS state, so it
    // is hashed. A field in the state that is not in the checksum is the one thing that diverges
    // silently, and "no rule reads it" is not a reason to leave it out: two peers drawing different
    // streets is still two peers disagreeing.
    f.int(building.rot);
    f.int(building.built);
    f.int(building.owed);
    f.int(building.sourceId);
    f.int(building.progress);
    f.int(building.stock.length);
    for (const amount of building.stock) f.int(amount);
  }

  // Families, in id order.
  f.int(state.nextFamilyId);
  f.int(state.families.length);
  for (const family of state.families) {
    f.int(family.id);
    f.int(family.owner);
    f.int(family.settlementId);
    f.int(family.homeId);
    f.int(family.siteId);
    f.int(family.phase);
    f.int(family.phaseTicks);
    f.int(family.job);
    f.int(family.zoneId);
    f.int(family.targetId);
    f.int(family.carrying);
    f.int(family.workCell);
    f.int(family.travelTicks);
    f.int(family.workPhase);
    f.int(family.workTicks);
    // The stall reason too. It is derived from conditions the checksum already covers, so hashing it
    // looks redundant — and is not: it is what a peer SHOWS the player, so two peers displaying
    // different reasons is a divergence worth catching even though nothing downstream reads it.
    f.int(family.stall);
    f.int(family.sourceId);
    f.int(family.fedTick);
  }

  // Trees added to the world and trees taken out of it. Cheap — a few thousand integers against the
  // ~500 000 the explored masks already fold — and both have to be hashed: they are the per-tree facts that
  // ARE state, so a peer whose forester planted a different cell, or whose lumberjack took a different
  // tree, would otherwise diverge invisibly until somebody looked at the wood.
  f.int(state.planted.length);
  for (let k = 0; k < state.planted.length; k++) {
    f.int(state.planted[k]!);
    // The tick it was planted, folded in beside its cell. Not decoration: the age decides whether a
    // lumberjack may take the tree, so two peers whose plantings landed a tick apart would disagree about
    // what is fellable five minutes later — a divergence that would surface as a stall on one side only.
    f.int(state.plantedTick[k] ?? 0);
  }
  f.int(state.felled.length);
  for (const key of state.felled) f.int(key);

  f.int(state.zones.length);
  for (const zone of state.zones) {
    f.int(zone.id);
    f.int(zone.owner);
    f.int(zone.settlementId);
    f.int(zone.kind);
    // The crop, one integer per parcel: the world tick it comes ripe on. Hashing it is what catches two
    // peers whose fields were sown a tick apart — the cheapest possible divergence to find and the most
    // confusing to debug from the outside, because it would surface minutes later as a farmer that set out
    // on one screen and stalled on the other. The length goes in as well, since a field that gained a
    // parcel is a field that changed.
    f.int(zone.ripeAt.length);
    for (const ripeAt of zone.ripeAt) f.int(ripeAt);
    // The cells themselves, not just how many. A zone that lost one cell and gained another would
    // otherwise hash identically, and the peers would then disagree about where a job may work
    // without the checksum ever saying so.
    //
    // Affordable because the cells are integers and a zone holds at most `MAX_ZONE_CELLS` of them:
    // a settlement's full complement of zones is ~12 000 mixes, against the ~500 000 the explored
    // masks already contribute on a large map.
    f.int(zone.cells.length);
    for (const cell of zone.cells) f.int(cell);
  }

  f.int(state.units.length);
  for (const unit of state.units) {
    f.int(unit.id);
    f.int(unit.owner);
    f.int(unit.kind);
    f.coord(unit.x);
    f.coord(unit.z);
    f.int(unit.pathSeg);
    f.int(unit.path.length);
    for (const point of unit.path) {
      f.coord(point.x);
      f.coord(point.z);
    }
  }

  return f.hex();
}

/** True on ticks where peers should compare digests. */
export function isChecksumTick(tick: number): boolean {
  return tick % CHECKSUM_EVERY === 0;
}
