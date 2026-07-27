/**
 * The server's own copy of the simulation.
 *
 * ## Why the server steps at all
 *
 * It could be a pure relay: forward batches, keep nothing, let clients vote on desyncs. That costs
 * ~0 MB per match instead of ~6 MB plus a ~33 MB analysis peak. What the authoritative copy buys is
 * a rejoin that hands over a snapshot instead of replaying tens of thousands of ticks, a ground truth
 * to compare checksums against rather than a majority vote, and resistance to a client that lies.
 *
 * It is deliberately the only thing in this file, so a headless-relay mode would be a matter of not
 * constructing it rather than a rewrite.
 *
 * ## It steps the batch it BROADCAST
 *
 * Not the batch it assembled — the same object, after the same ordering. If the server stepped
 * anything else, its checksum would be authoritative about a tick nobody else played.
 */

import {
  checksumState,
  createInitialState,
  createPathScratchFor,
  DEFAULT_GAME_CONFIG,
  fromSnapshot,
  isChecksumTick,
  runtimeFor,
  step,
  toSnapshot,
  buildSimContext,
  contextFingerprint,
  SIM_VERSION,
  SYSTEM_SLOT,
  type Command,
  type GameState,
  type SimRuntime,
  type SimTerrain,
  type Snapshot,
} from "@blico/shared";
import type { TickBatch } from "./relay";

export interface AuthorityPlayer {
  slot: number;
  spawnIndex: number;
}

export class Authority {
  private readonly runtime: SimRuntime;
  private current: GameState;
  /** Checksums the server computed, by tick, for comparison against clients'. */
  private readonly digests = new Map<number, string>();

  constructor(
    terrain: SimTerrain,
    bakeHash: string,
    players: readonly AuthorityPlayer[],
    restore?: Snapshot,
  ) {
    const ctx = buildSimContext(terrain, bakeHash);
    // One scratch per match here rather than per process. A server may run several matches, and while
    // `findPath` is synchronous so they never overlap, sharing one buffer across matches would couple
    // their lifetimes for a 6 MB saving that only matters at scale.
    this.runtime = runtimeFor(ctx, createPathScratchFor(terrain.size));
    // A restored state must be rebuilt against a context derived from the SAME bake, which is why the
    // raster size is passed: a snapshot whose masks were sized for another map would give bit k a
    // different meaning than every peer's, and that presents as a fog bug rather than a desync.
    this.current = restore
      ? fromSnapshot(restore, ctx.size)
      : createInitialState(
          ctx,
          players.map((p) => ({ slot: p.slot, spawnIndex: p.spawnIndex })),
        );
  }

  get state(): GameState {
    return this.current;
  }

  get tick(): number {
    return this.current.tick;
  }

  /**
   * The digest a joining peer must match.
   *
   * Worth more than the bake hash. That proves two peers hold the same BYTES; this proves they
   * derived the same walkability from them — the one assumption ADR 0004 states and nothing else
   * tests, since `analyseBake` has never been run on two different browser engines side by side. A
   * violation becomes a clean refusal at tick 0 instead of a mystery desync a hundred ticks in.
   */
  get contextHash(): string {
    return contextFingerprint(this.runtime.ctx);
  }

  get rasterSize(): number {
    return this.runtime.ctx.size;
  }

  /** Apply one broadcast batch. Returns the checksum on the ticks peers compare. */
  apply(batch: TickBatch): string | null {
    const commands: Command[] = [];

    // System first, then slots ascending — the order the relay produced and the order every peer
    // steps. `step` does not re-sort.
    for (const system of batch.system) {
      commands.push({
        type: "setControl",
        owner: SYSTEM_SLOT,
        slot: system.slot,
        control: system.control,
      });
    }
    for (const entry of batch.perPlayer) {
      for (const command of entry.commands) {
        // Re-stamp `owner` from the authoritative slot. The relay already filtered forged owners; this
        // is the same guard on the other side of the wire, and the client does it too — three cheap
        // checks against one class of cheat.
        commands.push({ ...command, owner: entry.slot } as Command);
      }
    }

    this.current = step(this.current, commands, DEFAULT_GAME_CONFIG, this.runtime);

    if (!isChecksumTick(this.current.tick)) return null;
    const digest = checksumState(this.current, this.runtime.ctx, SIM_VERSION);
    this.digests.set(this.current.tick, digest);
    // Keep only a short window: a client more than this far behind is not comparing, it is catching up.
    for (const tick of this.digests.keys()) {
      if (this.current.tick - tick > 2000) this.digests.delete(tick);
    }
    return digest;
  }

  digestAt(tick: number): string | undefined {
    return this.digests.get(tick);
  }

  snapshot(): Snapshot {
    return toSnapshot(this.current);
  }
}
