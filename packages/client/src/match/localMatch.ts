import {
  createInitialState,
  runtimeFor,
  step,
  syncTerrain,
  DEFAULT_GAME_CONFIG,
  type Command,
  type GameConfig,
  type GameState,
  type MatchPlayerSetup,
  type SimContext,
  type SimEvent,
  type SimRuntime,
} from "@blico/shared";
import type { MatchDriver } from "./driver";

/**
 * A match running entirely in this tab: no server, no relay, no other peers.
 *
 * It exists so the gameplay layer can be built and played before the netcode lands. The shape
 * is deliberately the same one the networked driver will have — commands are QUEUED for a
 * future tick and applied as a batch, never applied the moment they are issued — so moving to
 * lockstep replaces where the batch comes from and nothing else.
 *
 * ## Two states, because rendering lags one tick
 *
 * `previous` is kept so the renderer can interpolate. The alternative, storing a render
 * position on the unit, would put a presentation concern into simulation state and break the
 * rule that everything in `GameState` feeds the checksum.
 */
export class LocalMatch implements MatchDriver {
  readonly config: GameConfig = DEFAULT_GAME_CONFIG;
  readonly events: SimEvent[] = [];
  readonly runtime: SimRuntime;
  readonly localSlot: number;

  private current: GameState;
  private previous: GameState;
  private pending: Command[] = [];
  /** Bumped whenever the derived terrain changes, so the renderer knows to rebuild. */
  private terrainRevision = 0;
  /** Total events produced, including trimmed ones. See `MatchDriver.eventSerial`. */
  private serial = 0;

  constructor(ctx: SimContext, players: readonly MatchPlayerSetup[], localSlot = 0) {
    this.localSlot = localSlot;
    this.runtime = runtimeFor(ctx);
    this.current = createInitialState(ctx, players);
    this.previous = this.current;
    syncTerrain(this.runtime, this.current);
  }

  get state(): GameState {
    return this.current;
  }

  /** State one tick ago, for interpolation. Equals `state` before the first tick. */
  get prevState(): GameState {
    return this.previous;
  }

  get context(): SimContext {
    return this.runtime.ctx;
  }

  /** Increments when settlements change the terrain. The renderer polls this. */
  get terrainVersion(): number {
    return this.terrainRevision;
  }

  get eventSerial(): number {
    return this.serial;
  }

  /**
   * Queue a command for the next tick.
   *
   * Not applied immediately, even though nothing here would stop it: a local match that applied
   * commands out of band would let the UI develop habits the networked one cannot honour, and
   * the resulting bugs would only appear once a second player joined.
   */
  submit(command: Command): void {
    this.pending.push(command);
  }

  /** `MatchDriver.pump`: locally, exactly one tick per call. */
  pump(): void {
    this.tick();
  }

  /** Advance one tick, consuming whatever was queued. */
  tick(): void {
    const batch = this.pending;
    this.pending = [];
    this.previous = this.current;
    const padsBefore = this.runtime.terrain.padCount;
    const held = this.events.length;
    this.current = step(this.current, batch, this.config, this.runtime, this.events);
    // `step` rebuilds the derived terrain itself when a settlement is founded; comparing the pad
    // count afterwards is how the renderer learns about it without diffing state.
    if (this.runtime.terrain.padCount !== padsBefore) this.terrainRevision++;
    // The collector is unbounded otherwise; the HUD only ever shows the last few. `eventSerial`
    // counts what was produced rather than what is still held, because a consumer watching
    // `events.length` stops seeing new events the moment the cap is reached.
    this.serial += this.events.length - held;
    if (this.events.length > 64) this.events.splice(0, this.events.length - 64);
  }
}
