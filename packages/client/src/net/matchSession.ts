/**
 * Joining a networked match: one entry path for starting, reloading and rejoining.
 *
 * `rejoinByCode` is used for ALL THREE. A fresh start could take a shortcut through `gameStarting`,
 * which already carries the config and the roster — but then a first join and a rejoin would be two
 * code paths, and the rejoin one would be the one nobody exercises until something has already gone
 * wrong. The server's `rejoin` handles a seat that is still present (latest-wins rebind), so the
 * shortcut buys nothing.
 *
 * The sequence, and why it is in this order:
 *
 *   rejoinByCode(code, token) → resumeState → fetch the bake → derive → COMPARE the context hash
 *   → build the driver from the snapshot → simReady
 *
 * `simReady` last is the load-bearing part. The server does not count a seat in `mustSubmit` until it
 * arrives, so a three-second download does not force the relay onto its deadline path sixty times
 * over. And comparing `contextFingerprint` against the server's hash before that turns a derivation
 * disagreement into a clean refusal at the join instead of a mystery desync a hundred ticks in — the
 * one assumption ADR 0004 states and nothing else checks.
 */

import {
  analyseBake,
  buildSimContext,
  contextFingerprint,
  decodeBake,
  type BakeProgress,
  type MatchPlayer,
  type S2C,
  type SimContext,
  type SimTerrain,
  type Snapshot,
} from "@blico/shared";
import { NetMatch } from "./netMatch";
import { fetchBake } from "./bakeTransfer";
import type { Session } from "./session";
import type { MatchSetup, SetupProgress } from "../match/setup";
import { tokenFor } from "../game/savedGames";

/** Live status the HUD shows, pushed from the network rather than polled. */
export interface NetStatus {
  awaySlots: number[];
  desync: { tick: number; server: string } | null;
  ended: string | null;
  resends: number;
}

export interface NetworkSetup extends MatchSetup {
  /** Read by the HUD each tick. Mutated in place, so no signal churn per frame. */
  readonly status: NetStatus;
  readonly driver: NetMatch;
}

/** How long to wait for the server's answer before giving up with a readable message. */
const JOIN_TIMEOUT_MS = 20_000;

export async function joinMatch(
  code: string,
  session: Session,
  onProgress?: (progress: SetupProgress) => void,
): Promise<NetworkSetup> {
  const token = tokenFor(code);
  if (!token) throw new Error("match.join.noToken");

  /**
   * Buffer every frame from before the driver exists.
   *
   * Subscribed BEFORE the rejoin is even sent, because the gap is real and it is fatal. The server
   * arms a drain the moment it rebinds the seat — the `setControl` it injects must not wait — so it can
   * broadcast the first tick while this client is still downloading a bake and deriving a world, which
   * takes hundreds of milliseconds. Miss that one tick and the client waits forever for a tick that has
   * already gone out: its inbox fills with later ticks and it never applies any of them. Which is
   * exactly what happened the first time a match was woken from disk.
   */
  const buffered: S2C[] = [];
  let live: NetMatch | null = null;
  const status: NetStatus = { awaySlots: [], desync: null, ended: null, resends: 0 };
  const off = session.on((message) => {
    if (live) {
      route(message, live, status);
      return;
    }
    // Bounded: a very slow derive on a very busy match must not grow without limit. Dropping the OLDEST
    // is wrong here — a gap at the front is the thing that deadlocks — so this drops nothing and instead
    // relies on the driver's own gap recovery if the cap is ever hit.
    if (buffered.length < 4096) buffered.push(message);
  });

  onProgress?.({ phase: "joining", fraction: -1 });
  let resume: Extract<S2C, { t: "resumeState" }>;
  try {
    resume = await awaitResume(code, token, session);
  } catch (error) {
    off();
    throw error;
  }

  onProgress?.({ phase: "downloading", fraction: 0 });
  const tFetch = performance.now();
  const bytes = await fetchBake(resume.config.map.bakeHash, (transfer) =>
    onProgress?.({ phase: transfer.phase, fraction: transfer.fraction }),
  );
  const fetchMs = performance.now() - tFetch;

  const tDerive = performance.now();
  const decoded = decodeBake(bytes);
  const analysis = analyseBake(decoded, (progress: BakeProgress) =>
    onProgress?.({ phase: "deriving", fraction: progress.overall }),
  );
  const deriveMs = performance.now() - tDerive;

  const terrain: SimTerrain = {
    size: analysis.size,
    cellSize: analysis.cellSize,
    seed: analysis.seed,
    field: analysis.field,
    walkable: analysis.nav.walkable,
    isWater: analysis.hydrology.isWater,
    biome: analysis.biomeField.biome,
    treeDensity: analysis.biomeField.treeDensity,
    spawns: analysis.spawns,
  };
  const ctx: SimContext = buildSimContext(terrain, resume.config.map.bakeHash);

  const derived = contextFingerprint(ctx);
  if (derived !== resume.contextHash) {
    // Same bytes, different walkability. Refusing here is the whole point of the handshake: playing on
    // would desync at some unrelated tick and look like a simulation bug.
    throw new Error(`match.join.contextMismatch:${derived}:${resume.contextHash}`);
  }

  status.awaySlots = [...resume.awaySlots];

  const driver = new NetMatch({
    ctx,
    players: resume.players.map((player) => ({
      slot: player.slot,
      spawnIndex: player.spawnIndex,
    })),
    localSlot: resume.mySlot,
    inputDelay: resume.config.inputDelayTicks,
    restore: resume.snapshot,
    hooks: {
      send: (forTick, commands) => session.send({ t: "submitCommands", forTick, commands }),
      reportChecksum: (tick, hash) => session.send({ t: "checksum", tick, hash }),
      onResend: (count) => {
        status.resends += count;
      },
      // Last resort, for a gap this join could not prevent — a frame lost to a reconnect mid-match. The
      // server answers with a fresh snapshot, which the driver adopts.
      requestResync: () => session.send({ t: "requestResync" }),
    },
  });

  // Hand over everything that arrived while the world was being derived, then go live. `receive` drops
  // batches at or before the restored tick, so replaying is safe and order is preserved.
  live = driver;
  for (const message of buffered) route(message, driver, status);
  buffered.length = 0;

  onProgress?.({ phase: "ready", fraction: 1 });
  // Last. See the file header: the seat joins `mustSubmit` only now.
  session.send({ t: "simReady", contextHash: derived, fromTick: driver.state.tick });

  return {
    bakeHash: resume.config.map.bakeHash,
    analysis,
    world: {
      field: analysis.field,
      biomeField: analysis.biomeField,
      hydrology: {
        rivers: analysis.hydrology.rivers,
        lakes: analysis.hydrology.lakes,
        isWater: analysis.hydrology.isWater,
        maxLandHeight: analysis.hydrology.maxLandHeight,
      },
    },
    driver,
    players: resume.players as MatchPlayer[],
    // The bake carries exactly the generator settings that are not derivable from the heightfield —
    // which is why `riverDensity` and `rockSlope` are in it at all. Everything else the renderer needs
    // comes out of `analysis`.
    render: {
      seed: decoded.seed,
      riverDensity: decoded.hydrology.riverDensity,
      rockSlope: decoded.biome.rockSlope,
    },
    code,
    // `generateMs` is zero because this peer generated nothing — it downloaded. Reported as the real
    // number rather than folded into the derive cost, so the status strip does not imply work that
    // never happened.
    measurements: {
      generateMs: 0,
      bakeMs: fetchMs,
      deriveMs,
      bakeBytes: bytes.byteLength,
    },
    status,
    dispose: off,
  };
}

/** Send the rejoin and wait for the answer, with a timeout so a lost frame is not an infinite wait. */
function awaitResume(
  code: string,
  token: string,
  session: Session,
): Promise<Extract<S2C, { t: "resumeState" }>> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      off();
      reject(new Error("match.join.timeout"));
    }, JOIN_TIMEOUT_MS);

    const off = session.on((message) => {
      if (message.t === "resumeState" && message.code === code) {
        window.clearTimeout(timer);
        off();
        resolve(message);
        return;
      }
      if (message.t === "rejoinError") {
        window.clearTimeout(timer);
        off();
        reject(new Error(`match.join.${message.reason}`));
      }
    });

    session.send({ t: "rejoinByCode", code, token });
  });
}

/**
 * Feed network frames into the driver and the status block.
 *
 * `tickCommands` is the only one on the hot path. It goes straight into the driver's inbox and never
 * through a Solid signal, because a signal write per tick at 20 Hz would re-run every memo that reads
 * it — sixty times a second of framework work for data only the simulation reads.
 */
function route(message: S2C, driver: NetMatch, status: NetStatus): void {
  switch (message.t) {
    case "tickCommands":
      driver.receive(message);
      return;
    case "resumeState":
      // A resync mid-match: the server has decided our state is not usable.
      driver.resync(message.snapshot as Snapshot);
      status.awaySlots = [...message.awaySlots];
      return;
    case "playerAway":
      if (!status.awaySlots.includes(message.slot)) status.awaySlots.push(message.slot);
      return;
    case "playerBack":
      status.awaySlots = status.awaySlots.filter((slot) => slot !== message.slot);
      return;
    case "desyncWarning":
      status.desync = { tick: message.tick, server: message.server };
      return;
    case "matchEnded":
      status.ended = message.reason;
      return;
    default:
      return;
  }
}
