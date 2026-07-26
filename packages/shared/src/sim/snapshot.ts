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

import { CHECKSUM_STEP } from "./checksum";
import {
  Control,
  EMPTY_PATH,
  Phase,
  UnitKind,
  type GameState,
  type PathPoint,
  type PlayerState,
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
  c: number;
  lp: number;
}

export interface Snapshot {
  v: number;
  tick: number;
  seed: number;
  phase: number;
  /** `[by, sinceTick]`, or null. */
  pause: [number, number] | null;
  nextUnitId: number;
  players: SnapshotPlayer[];
  units: SnapshotUnit[];
}

export function toSnapshot(state: GameState): Snapshot {
  return {
    v: SNAPSHOT_FORMAT_VERSION,
    tick: state.tick,
    seed: state.seed,
    phase: state.phase,
    pause: state.pause ? [state.pause.by, state.pause.sinceTick] : null,
    nextUnitId: state.nextUnitId,
    players: state.players.map((p) => ({ s: p.slot, c: p.control, lp: p.lastPauseTick })),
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
export function fromSnapshot(snapshot: Snapshot): GameState {
  if (snapshot.v !== SNAPSHOT_FORMAT_VERSION) {
    throw new Error(`snapshot: unsupported version ${snapshot.v}`);
  }

  const players: PlayerState[] = snapshot.players.map((p) => ({
    slot: p.s,
    control: p.c === 1 ? Control.Away : Control.Human,
    lastPauseTick: p.lp,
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
    nextUnitId: snapshot.nextUnitId,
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
  state: ["nextUnitId", "pause", "phase", "players", "seed", "tick", "units"],
  player: ["control", "lastPauseTick", "slot"],
  unit: ["id", "kind", "owner", "path", "pathSeg", "x", "z"],
} as const;
