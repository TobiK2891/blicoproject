import {
  createInitialState,
  createPathScratchFor,
  DEFAULT_GAME_CONFIG,
  step,
  type Command,
  type GameConfig,
  type GameState,
  type MatchPlayerSetup,
  type PathScratch,
  type SimContext,
  type SimEvent,
} from "@blico/shared";

/**
 * A match running entirely in this tab: no server, no relay, no other peers.
 *
 * It exists so the gameplay layer can be built and played before the netcode lands. The
 * shape is deliberately the same one the networked driver will have — commands are QUEUED
 * for a future tick and applied as a batch, never applied the moment they are issued —
 * so moving to lockstep replaces where the batch comes from and nothing else.
 *
 * ## Two states, because rendering lags one tick
 *
 * `previous` is kept so the renderer can interpolate. The alternative, storing a render
 * position on the unit, would put a presentation concern into simulation state and break
 * the rule that everything in `GameState` feeds the checksum.
 */
export class LocalMatch {
  readonly config: GameConfig = DEFAULT_GAME_CONFIG;
  readonly events: SimEvent[] = [];

  private current: GameState;
  private previous: GameState;
  private pending: Command[] = [];
  private readonly scratch: PathScratch;

  constructor(
    private readonly ctx: SimContext,
    players: readonly MatchPlayerSetup[],
  ) {
    this.current = createInitialState(ctx, players);
    this.previous = this.current;
    // One scratch per driver, sized for this map. In the real client this is per TAB, not
    // per match — `findPath` is synchronous, so two matches can never search at once.
    this.scratch = createPathScratchFor(ctx.size);
  }

  get state(): GameState {
    return this.current;
  }

  /** State one tick ago, for interpolation. Equals `state` before the first tick. */
  get prevState(): GameState {
    return this.previous;
  }

  get context(): SimContext {
    return this.ctx;
  }

  /**
   * Queue a command for the next tick.
   *
   * Not applied immediately, even though nothing here would stop it: a local match that
   * applied commands out of band would let the UI develop habits the networked one cannot
   * honour, and the resulting bugs would only appear once a second player joined.
   */
  submit(command: Command): void {
    this.pending.push(command);
  }

  /** Advance one tick, consuming whatever was queued. */
  tick(): void {
    const batch = this.pending;
    this.pending = [];
    this.previous = this.current;
    this.current = step(this.current, batch, this.config, this.ctx, this.scratch, this.events);
    // The collector is unbounded otherwise; the HUD only ever shows the last few.
    if (this.events.length > 64) this.events.splice(0, this.events.length - 64);
  }
}
