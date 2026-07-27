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
import {
  Control,
  EMPTY_PATH,
  Phase,
  UnitKind,
  type ControlId,
  type GameState,
  type PathPoint,
  type PhaseId,
  type PlayerState,
  type Settlement,
  type Unit,
} from "./types";

/** Bumped when this layout changes in a way an older file cannot express. */
export const SNAPSHOT_FORMAT_VERSION = 1;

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
  seed: number;
  phase: PhaseId;
  /** `[by, sinceTick]`, or null. */
  pause: [number, number] | null;
  nextUnitId: number;
  nextSettlementId: number;
  players: SnapshotPlayer[];
  units: SnapshotUnit[];
  settlements: SnapshotSettlement[];
}

export function toSnapshot(state: GameState): Snapshot {
  return {
    v: SNAPSHOT_FORMAT_VERSION,
    // Taken from the masks themselves rather than passed in, so it cannot disagree with them.
    size: state.players[0]?.explored.size ?? 0,
    tick: state.tick,
    seed: state.seed,
    phase: state.phase,
    pause: state.pause ? [state.pause.by, state.pause.sinceTick] : null,
    nextUnitId: state.nextUnitId,
    nextSettlementId: state.nextSettlementId,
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
    ]),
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
  }));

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
      // The only kind there is; a future kind arrives with a `SIM_VERSION` bump, and this
      // narrowing is where an unknown value would have to be handled.
      kind: UnitKind.Settlers,
      x: unq(u.x),
      z: unq(u.z),
      path,
      pathSeg: u.s,
    };
  });

  return {
    tick: snapshot.tick,
    seed: snapshot.seed,
    phase: snapshot.phase === 1 ? Phase.Ended : Phase.Play,
    pause: snapshot.pause ? { by: snapshot.pause[0], sinceTick: snapshot.pause[1] } : null,
    players,
    units,
    settlements,
    nextUnitId: snapshot.nextUnitId,
    nextSettlementId: snapshot.nextSettlementId,
  };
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
    "nextSettlementId",
    "nextUnitId",
    "pause",
    "phase",
    "players",
    "seed",
    "settlements",
    "tick",
    "units",
  ],
  player: ["control", "explored", "lastPauseTick", "padCount", "slot"],
  unit: ["id", "kind", "owner", "path", "pathSeg", "x", "z"],
  settlement: ["id", "owner", "pad"],
} as const;
