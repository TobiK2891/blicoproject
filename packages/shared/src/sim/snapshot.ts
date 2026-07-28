/**
 * Serializing `GameState` for persistence and for a rejoining peer.
 *
 * ## Two properties this has to have, and one it gets for free
 *
 * **Total.** Every field must round-trip. The failure mode is specific and nasty: a field
 * that is serialized but not restored leaves a rejoined peer running from a *slightly*
 * different state, so it desyncs a few ticks later somewhere unrelated. `snapshot.test.ts`
 * asserts the key set against a committed list, so adding a field to `GameState` fails the
 * test until it is added here AND to the checksum.
 *
 * **Exact.** Positions are stored as their quantized integers, not as floats. JSON round-
 * trips a double exactly, so floats would work — but storing the same integers the checksum
 * uses means a restored state is byte-identical under the checksum by construction, rather
 * than by trusting `JSON.parse` on every engine.
 *
 * **Free:** unlike the predecessor, `fromSnapshot` needs no `SimContext`. Its state held
 * derived tables that had to be stripped on save and re-attached on load; `GameState` holds
 * nothing derivable, so restoring is a pure decode.
 */

import { PAD_STEP } from "../terrain/pads";
import {
  createExploredMask,
  isExploredIndex,
  setExplored,
  type ExploredMask,
} from "../terrain/visibility";
import { CHECKSUM_STEP } from "./checksum";
import { emptyStock } from "./econ/goods";
import type { BuildingKindId } from "./econ/buildings";
import type { GoodId, JobId } from "./econ/goods";
import type { CARRYING_NONE, StallId, WorkPhaseId } from "./jobs/types";
import {
  Control,
  EMPTY_PATH,
  Phase,
  UnitKind,
  type BuildPhaseId,
  type Building,
  type ControlId,
  type Family,
  type GameState,
  type PathPoint,
  type PhaseId,
  type PlayerState,
  type Settlement,
  type Unit,
  type Zone,
} from "./types";
import type { ZoneKindId } from "./zones/types";
import { fitParcels } from "./zones/parcels";
import { zoneSizeOf } from "./zones/grid";

/**
 * Bumped when this layout changes in a way an older file cannot express.
 *
 * 1 — the original, and it stayed there through nine `SIM_VERSION` bumps because every field added in that
 *     time was APPENDED to a tuple, which an older reader simply does not look at.
 * 2 — a zone's `stage` and `stageTicks` became one `ripeAt` array at the same two slots. A change of shape,
 *     not an append, so a version-1 payload read as a version-2 one would produce a number where an array
 *     belongs. `SIM_VERSION` already stops such a payload reaching here (`server/src/hub.ts` skips a stored
 *     match whose simVersion differs), so this bump is belt and braces — it makes the failure a stated
 *     "unsupported version" rather than a type confusion inside the decoder.
 */
export const SNAPSHOT_FORMAT_VERSION = 2;

/** Quantize a world coordinate the way the checksum does. */
function q(value: number): number {
  return Math.round(value / CHECKSUM_STEP);
}

function unq(value: number): number {
  return value * CHECKSUM_STEP;
}

/** Run-length encode the set bits of an explored mask. */
function encodeExplored(mask: ExploredMask): number[] {
  const total = mask.size * mask.size;
  const runs: number[] = [];
  let start = -1;
  for (let k = 0; k < total; k++) {
    const set = isExploredIndex(mask, k);
    if (set && start < 0) start = k;
    else if (!set && start >= 0) {
      runs.push(start, k - start);
      start = -1;
    }
  }
  if (start >= 0) runs.push(start, total - start);
  return runs;
}

/**
 * Rebuild an explored mask from run-length pairs.
 *
 * Goes through `setExplored` per bit rather than writing bytes directly, so the running fold is
 * reconstructed by the same code that maintains it. Writing the bytes and recomputing the fold
 * separately would be two implementations of one thing, and the one that drifted would produce a
 * checksum mismatch on rejoin — the hardest kind of bug to attribute.
 */
function decodeExplored(runs: readonly number[], size: number): ExploredMask {
  const mask = createExploredMask(size);
  const total = size * size;
  for (let r = 0; r + 1 < runs.length; r += 2) {
    const start = runs[r]!;
    const length = runs[r + 1]!;
    const end = Math.min(total, start + length);
    for (let k = Math.max(0, start); k < end; k++) setExplored(mask, k);
  }
  return mask;
}

/**
 * Wire form. Deliberately terse field names and flat arrays: a large-map snapshot is written
 * every ten seconds per active match, and the fog bitsets to come will dominate it.
 */
export interface SnapshotUnit {
  i: number;
  o: number;
  k: number;
  /** Quantized position. */
  x: number;
  z: number;
  s: number;
  /** Flat quantized waypoint pairs: x, z, x, z, … */
  p: number[];
}

export interface SnapshotPlayer {
  s: number;
  /** Two-valued in the simulation too, so the wire schema cannot be stricter than the source. */
  c: ControlId;
  lp: number;
  pc: number;
  /**
   * Explored set as run-length pairs `[start, length, start, length, …]` over set bits.
   *
   * RLE rather than base64 of the raw bitset, because the shape of the data is runs: a player's
   * explored region is a handful of overlapping discs, so early in a match this is a few hundred
   * bytes against 131 KB raw on the largest map. Late in a match, when most of the map is known,
   * it converges to a few long runs — the worst case for RLE here is a chequerboard, which vision
   * cannot produce.
   */
  ex: number[];
}

/**
 * A settlement: id, owner, then the pad's six fields in `PAD_STEP` units.
 *
 * A flat tuple rather than named fields, because pads are the bulkiest thing a snapshot will
 * carry once players build freely, and each one is six small integers.
 */
export type SnapshotSettlement = [
  id: number,
  owner: number,
  x: number,
  z: number,
  halfX: number,
  halfZ: number,
  level: number,
  blend: number,
  coreId: number,
];

/**
 * A building: identity, kind, placement, construction, then its stock.
 *
 * Position in `PAD_STEP` units like a pad's, so what round-trips is exactly what the checksum
 * hashed — no re-quantization, and therefore no chance of a half-step drift on rejoin.
 */
export type SnapshotBuilding = [
  id: number,
  owner: number,
  settlementId: number,
  kind: number,
  x: number,
  z: number,
  rot: number,
  /** Two-valued in the simulation too, so the wire schema cannot be stricter than the source. */
  built: 0 | 1,
  owed: number,
  sourceId: number,
  progress: number,
  /** One count per good, in `GoodId` order. */
  stock: number[],
];

/** A family. Flat, because a settlement will eventually hold dozens. */
export type SnapshotFamily = [
  id: number,
  owner: number,
  settlementId: number,
  homeId: number,
  siteId: number,
  phase: number,
  phaseTicks: number,
  job: number,
  zoneId: number,
  targetId: number,
  carrying: number,
  workCell: number,
  travelTicks: number,
  workPhase: number,
  workTicks: number,
  stall: number,
  sourceId: number,
  fedTick: number,
];

/**
 * A zone: identity, kind, counter, then its cells run-length encoded.
 *
 * RLE for the same reason `explored` uses it, and with a better claim to it: a brushed area is a disc
 * or a blob, so each raster row it covers is one consecutive run. A 250 m radius zone is ~770 cells
 * in ~31 runs — 62 numbers instead of 770, and the worst case a brush can produce is a comb, which no
 * plausible stroke draws.
 *
 * Encoded as `[start, length, …]` over ascending cell indices, which is what `Zone.cells` already
 * guarantees — so the encoder is a scan rather than a sort.
 */
export type SnapshotZone = [
  id: number,
  owner: number,
  settlementId: number,
  kind: number,
  /** `[start, length, start, length, …]` over ascending cell indices. */
  runs: number[],
  /**
   * The world tick each parcel comes ripe on; 0 is bare earth. Empty for every kind but Agriculture.
   *
   * Plain integers rather than run-length pairs: a field holds at most 81 parcels and no two of them are
   * sown on the same tick in practice, so runs would add a length of 1 beside each entry — the same reason
   * `plantedTick` is a plain array beside a run-encoded `planted`.
   *
   * This REPLACED the old `stage` and `stageTicks` at these two slots, which is a change of shape rather
   * than the appends every other field has been, and it is what `SNAPSHOT_FORMAT_VERSION` exists for.
   */
  ripeAt: number[],
];

export interface Snapshot {
  v: number;
  /**
   * Raster size the explored masks were built against.
   *
   * Carried so a snapshot restored against the wrong map fails immediately rather than producing
   * masks whose bit `k` means a different cell than everyone else's. That is a desync that would
   * look like a fog bug for hours.
   */
  size: number;
  tick: number;
  /** Ticks the world lived — see `GameState.grownTicks`. Everything that ages is measured against it. */
  grownTicks: number;
  seed: number;
  phase: PhaseId;
  /** `[by, sinceTick]`, or null. */
  pause: [number, number] | null;
  nextUnitId: number;
  nextSettlementId: number;
  nextBuildingId: number;
  nextFamilyId: number;
  nextZoneId: number;
  players: SnapshotPlayer[];
  units: SnapshotUnit[];
  settlements: SnapshotSettlement[];
  buildings: SnapshotBuilding[];
  families: SnapshotFamily[];
  zones: SnapshotZone[];
  /**
   * Planted cells, run-length encoded exactly as a zone's are.
   *
   * A plantation is contiguous — a forester fills the cell nearest the settlement each cycle — so the runs
   * are long and the encoding earns its keep for the same reason it does on `explored`.
   */
  planted: number[];
  /** Tick each planted cell went into the ground, index-aligned with the DECODED `planted`. */
  plantedTick: number[];
  /**
   * Natural trees that have been cut down, as packed `(chunkKey, index)` keys.
   *
   * Plain integers rather than run-length pairs: felling clusters spatially but the generator's indices
   * within a chunk do not follow the ground, so runs would rarely form and the encoding would mostly
   * double the size.
   */
  felled: number[];
}

/** Sort and deduplicate a key list that arrived from the wire. */
function normaliseKeys(keys: readonly number[]): number[] {
  const out = keys.slice().sort((a, b) => a - b);
  let write = 0;
  for (let read = 0; read < out.length; read++) {
    if (read > 0 && out[read] === out[read - 1]) continue;
    out[write++] = out[read]!;
  }
  out.length = write;
  return out;
}

/** Run-length encode an ascending, distinct cell list. */
function encodeCells(cells: readonly number[]): number[] {
  const runs: number[] = [];
  let start = -1;
  let previous = -2;
  for (const cell of cells) {
    if (cell !== previous + 1) {
      if (start >= 0) runs.push(start, previous - start + 1);
      start = cell;
    }
    previous = cell;
  }
  if (start >= 0) runs.push(start, previous - start + 1);
  return runs;
}

/**
 * Rebuild a cell list from run-length pairs, clamped to the ZONE raster.
 *
 * Clamped rather than trusted: this crosses a trust boundary, and a run claiming to start past the
 * end of the map would otherwise put a zone on cells no other peer has. A run reaching past the end
 * is truncated, and one starting past it contributes nothing.
 *
 * Bounded by the zone raster and not the nav one. `size` is the nav raster the snapshot carries, and
 * zone cells are 8 m — so clamping at `size²` would silently discard every cell in the far half of any
 * map, which would present as a rejoining peer's zones being cut in half along a diagonal.
 */
function decodeCells(runs: readonly number[], size: number): number[] {
  const span = zoneSizeOf(size);
  const total = span * span;
  const cells: number[] = [];
  for (let r = 0; r + 1 < runs.length; r += 2) {
    const start = runs[r]!;
    const length = runs[r + 1]!;
    const from = start < 0 ? 0 : start;
    const to = Math.min(total, start + length);
    for (let k = from; k < to; k++) cells.push(k);
  }
  // Ascending and distinct is an invariant of `Zone.cells`, and overlapping runs in a hostile
  // payload are the one way it could arrive broken.
  cells.sort((a, b) => a - b);
  let write = 0;
  for (let read = 0; read < cells.length; read++) {
    if (read > 0 && cells[read] === cells[read - 1]) continue;
    cells[write++] = cells[read]!;
  }
  cells.length = write;
  return cells;
}

export function toSnapshot(state: GameState): Snapshot {
  return {
    v: SNAPSHOT_FORMAT_VERSION,
    // Taken from the masks themselves rather than passed in, so it cannot disagree with them.
    size: state.players[0]?.explored.size ?? 0,
    tick: state.tick,
    grownTicks: state.grownTicks,
    seed: state.seed,
    phase: state.phase,
    pause: state.pause ? [state.pause.by, state.pause.sinceTick] : null,
    nextUnitId: state.nextUnitId,
    nextSettlementId: state.nextSettlementId,
    nextBuildingId: state.nextBuildingId,
    nextFamilyId: state.nextFamilyId,
    nextZoneId: state.nextZoneId,
    players: state.players.map((p) => ({
      s: p.slot,
      c: p.control,
      lp: p.lastPauseTick,
      pc: p.padCount,
      ex: encodeExplored(p.explored),
    })),
    settlements: state.settlements.map((s) => [
      s.id,
      s.owner,
      Math.round(s.pad.x / PAD_STEP),
      Math.round(s.pad.z / PAD_STEP),
      Math.round(s.pad.halfX / PAD_STEP),
      Math.round(s.pad.halfZ / PAD_STEP),
      Math.round(s.pad.level / PAD_STEP),
      Math.round(s.pad.blend / PAD_STEP),
      s.coreId,
    ]),
    buildings: state.buildings.map((b) => [
      b.id,
      b.owner,
      b.settlementId,
      b.kind,
      Math.round(b.x / PAD_STEP),
      Math.round(b.z / PAD_STEP),
      b.rot,
      b.built,
      b.owed,
      b.sourceId,
      b.progress,
      b.stock.slice(),
    ]),
    families: state.families.map((f) => [
      f.id,
      f.owner,
      f.settlementId,
      f.homeId,
      f.siteId,
      f.phase,
      f.phaseTicks,
      f.job,
      f.zoneId,
      f.targetId,
      f.carrying,
      f.workCell,
      f.travelTicks,
      f.workPhase,
      f.workTicks,
      f.stall,
      // Appended rather than slotted in next to `targetId`, where it belongs conceptually: the tuple's
      // order IS the wire format, so inserting a field would silently reinterpret every existing entry.
      f.sourceId,
      f.fedTick,
    ]),
    zones: state.zones.map((z) => [
      z.id,
      z.owner,
      z.settlementId,
      z.kind,
      encodeCells(z.cells),
      z.ripeAt.slice(),
    ]),
    planted: encodeCells(state.planted),
    // Plain integers, not run-length pairs: one tree goes in every thirty seconds, so no two entries are
    // ever equal and a run encoding would only add a length of 1 beside each of them.
    plantedTick: state.plantedTick.slice(),
    felled: state.felled.slice(),
    units: state.units.map((u) => {
      const p: number[] = [];
      for (const point of u.path) {
        p.push(q(point.x), q(point.z));
      }
      return { i: u.id, o: u.owner, k: u.kind, x: q(u.x), z: q(u.z), s: u.pathSeg, p };
    }),
  };
}

/**
 * Restore a state.
 *
 * Trusts its input: a snapshot arriving over the wire is validated by the protocol's Zod
 * schema at the socket boundary, and one read from disk by the persistence layer's. Doing it
 * a third time here would mean three places to keep in step.
 */
export function fromSnapshot(snapshot: Snapshot, expectedSize?: number): GameState {
  if (snapshot.v !== SNAPSHOT_FORMAT_VERSION) {
    throw new Error(`snapshot: unsupported version ${snapshot.v}`);
  }
  if (expectedSize !== undefined && snapshot.size !== expectedSize) {
    // Restoring against a different map would give masks whose bit k means a different cell than
    // everyone else's — a desync that presents as a fog bug.
    throw new Error(`snapshot: built for a ${snapshot.size}² map, this one is ${expectedSize}²`);
  }
  const size = snapshot.size;

  const players: PlayerState[] = snapshot.players.map((p) => ({
    slot: p.s,
    control: p.c === 1 ? Control.Away : Control.Human,
    lastPauseTick: p.lp,
    padCount: p.pc,
    explored: decodeExplored(p.ex, size),
  }));

  const settlements: Settlement[] = snapshot.settlements.map((s) => ({
    id: s[0],
    owner: s[1],
    // Reconstructed by multiplying back, so the values are exactly the quantized ones the
    // checksum hashed — no re-quantization, no chance of a half-step drift.
    pad: {
      x: s[2] * PAD_STEP,
      z: s[3] * PAD_STEP,
      halfX: s[4] * PAD_STEP,
      halfZ: s[5] * PAD_STEP,
      level: s[6] * PAD_STEP,
      blend: s[7] * PAD_STEP,
    },
    coreId: s[8],
  }));

  const buildings: Building[] = snapshot.buildings.map((b) => ({
    id: b[0],
    owner: b[1],
    settlementId: b[2],
    kind: b[3] as BuildingKindId,
    x: b[4] * PAD_STEP,
    z: b[5] * PAD_STEP,
    rot: b[6],
    built: b[7] === 1 ? 1 : 0,
    owed: b[8],
    sourceId: b[9],
    progress: b[10],
    // Copied, and padded to the current good count: a snapshot written before a good was added
    // would otherwise restore a short array that every stock read indexes past the end of.
    stock: normaliseStock(b[11]),
  }));

  const families: Family[] = snapshot.families.map((f) => ({
    id: f[0],
    owner: f[1],
    settlementId: f[2],
    homeId: f[3],
    siteId: f[4],
    phase: f[5] as BuildPhaseId,
    phaseTicks: f[6],
    job: f[7] as JobId,
    zoneId: f[8],
    targetId: f[9],
    carrying: f[10] as GoodId | typeof CARRYING_NONE,
    workCell: f[11],
    travelTicks: f[12],
    workPhase: f[13] as WorkPhaseId,
    workTicks: f[14],
    stall: f[15] as StallId,
    sourceId: f[16],
    fedTick: f[17],
  }));

  const zones: Zone[] = snapshot.zones.map((z) => {
    const kind = z[3] as ZoneKindId;
    const cells = decodeCells(z[4], size);
    return {
      id: z[0],
      owner: z[1],
      settlementId: z[2],
      kind,
      cells,
      // Reconciled against the cells rather than trusted. The parcel COUNT is a function of the cell count,
      // so a payload claiming ninety-six parcels for a three-cell zone comes out as one — the same wording
      // `plantedTick` earned, and the same class of defect the bake header's `size²` once had. The Zod bound
      // stops the array being enormous; this is what stops it being WRONG.
      ripeAt: fitParcels(kind, cells.length, z[5]),
    };
  });

  const units: Unit[] = snapshot.units.map((u) => {
    let path: readonly PathPoint[] = EMPTY_PATH;
    if (u.p.length >= 2) {
      const points: PathPoint[] = [];
      for (let k = 0; k + 1 < u.p.length; k += 2) {
        points.push({ x: unq(u.p[k]!), z: unq(u.p[k + 1]!) });
      }
      path = points;
    }
    return {
      id: u.i,
      owner: u.o,
      // Narrowed rather than trusted: the schema bounds `k` to a kind that exists, and this is where
      // an out-of-range value would have to be handled if that bound ever fell behind the enum.
      kind: u.k === UnitKind.Explorer ? UnitKind.Explorer : UnitKind.Settlers,
      x: unq(u.x),
      z: unq(u.z),
      path,
      pathSeg: u.s,
    };
  });

  // Decoded once and then trimmed together, because the two arrays must come out the same length: they are
  // index-aligned, and `decodeCells` may return fewer cells than were written (it clamps to the raster and
  // deduplicates). A tick with no cell is dropped; a cell with no tick reads as 0, which makes that tree
  // fully grown — the safe direction, since it can then be felled rather than being immortal.
  const planted = decodeCells(snapshot.planted, size);
  const plantedTick: number[] = [];
  for (let k = 0; k < planted.length; k++) plantedTick.push(snapshot.plantedTick[k] ?? 0);

  return {
    tick: snapshot.tick,
    grownTicks: snapshot.grownTicks,
    seed: snapshot.seed,
    phase: snapshot.phase === 1 ? Phase.Ended : Phase.Play,
    pause: snapshot.pause ? { by: snapshot.pause[0], sinceTick: snapshot.pause[1] } : null,
    players,
    units,
    settlements,
    buildings,
    families,
    zones,
    planted,
    plantedTick,
    // Sorted and deduplicated on the way in, because it crosses a trust boundary and every read of it is a
    // set membership test that assumes both.
    felled: normaliseKeys(snapshot.felled),
    nextUnitId: snapshot.nextUnitId,
    nextSettlementId: snapshot.nextSettlementId,
    nextBuildingId: snapshot.nextBuildingId,
    nextFamilyId: snapshot.nextFamilyId,
    nextZoneId: snapshot.nextZoneId,
  };
}

/** A stock array of exactly `GOOD_COUNT` non-negative integers. */
function normaliseStock(source: readonly number[]): number[] {
  const stock = emptyStock();
  for (let good = 0; good < stock.length && good < source.length; good++) {
    const amount = source[good]!;
    stock[good] = amount > 0 ? amount : 0;
  }
  return stock;
}

/**
 * Field names of each snapshotted type, committed so the test can compare against them.
 *
 * The cheapest possible guard against the most common desync source: add a field to
 * `GameState` and forget it here, and the suite fails immediately rather than a rejoining
 * player desyncing in a match three weeks later.
 */
export const SNAPSHOT_KEYS = {
  state: [
    "buildings",
    "families",
    "felled",
    "grownTicks",
    "nextBuildingId",
    "nextFamilyId",
    "nextSettlementId",
    "nextUnitId",
    "nextZoneId",
    "pause",
    "phase",
    "planted",
    "plantedTick",
    "players",
    "seed",
    "settlements",
    "tick",
    "units",
    "zones",
  ],
  player: ["control", "explored", "lastPauseTick", "padCount", "slot"],
  unit: ["id", "kind", "owner", "path", "pathSeg", "x", "z"],
  settlement: ["coreId", "id", "owner", "pad"],
  building: [
    "built",
    "id",
    "kind",
    "owed",
    "owner",
    "progress",
    "rot",
    "settlementId",
    "sourceId",
    "stock",
    "x",
    "z",
  ],
  family: [
    "carrying",
    // Sorted, and it was not: `fedTick` sat eight entries down for two milestones, because nothing asserted
    // this list against a real record. `jobs.test.ts` does now, and it failed on exactly this the moment it
    // was written.
    "fedTick",
    "homeId",
    "id",
    "job",
    "owner",
    "phase",
    "phaseTicks",
    "settlementId",
    "siteId",
    "sourceId",
    "stall",
    "targetId",
    "travelTicks",
    "workCell",
    "workPhase",
    "workTicks",
    "zoneId",
  ],
  zone: ["cells", "id", "kind", "owner", "ripeAt", "settlementId"],
} as const;
