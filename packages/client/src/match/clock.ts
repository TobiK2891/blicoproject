/**
 * Render-time clock: turns discrete 20 Hz ticks into smooth motion.
 *
 * ## Lag behind, never extrapolate
 *
 * A unit is drawn at `prev + (cur - prev) * alpha`, so the picture is always up to one
 * tick BEHIND the simulation. That is deliberate and it is the right failure mode for
 * lockstep: when the next tick is late, units freeze in place instead of sliding somewhere
 * the simulation will then contradict. Extrapolation would look smoother for 50 ms and
 * then snap, and in a game where the next tick is authoritative a snap is a lie that has
 * to be taken back.
 *
 * ## The interval is measured, not assumed
 *
 * Ticks nominally arrive every 50 ms, but a relay under load, a browser timer and a
 * network jitter buffer all conspire against that. `alpha` divides by an EMA of the
 * OBSERVED interval, so a match running slightly slow interpolates slightly slower rather
 * than reaching `alpha = 1` early and stuttering at every tick boundary.
 *
 * A class rather than the predecessor's module-level `lastTickAt`/`tickIntervalMs`
 * globals: this is testable without a running match, and two matches in one tab cannot
 * fight over it.
 */

/** Weight of the existing average when a new interval arrives. */
const EMA_KEEP = 0.8;

/** Beyond this many milliseconds without a tick, the match is visibly stalled. */
export const STALL_MS = 1500;

export class MatchClock {
  private readonly nominalMs: number;
  private intervalMs: number;
  private lastTickAt: number;
  private ticksApplied = 0;

  constructor(tickRate: number, now: number) {
    this.nominalMs = 1000 / tickRate;
    this.intervalMs = this.nominalMs;
    this.lastTickAt = now;
  }

  /**
   * Record that a tick was APPLIED — not that one arrived.
   *
   * The distinction matters when catching up: a client that receives five buffered ticks
   * at once applies them back to back, and timing the interval from arrival would collapse
   * the EMA to near zero and make interpolation jump.
   */
  onTick(now: number): void {
    const delta = now - this.lastTickAt;
    this.lastTickAt = now;
    this.ticksApplied++;
    // Ignore the catch-up burst: an interval far below nominal is not the match running
    // fast, it is several ticks being applied in one frame.
    if (delta > this.nominalMs * 0.25) {
      this.intervalMs = this.intervalMs * EMA_KEEP + delta * (1 - EMA_KEEP);
    }
  }

  /** Interpolation factor for the current frame, clamped to [0, 1]. */
  alpha(now: number): number {
    const t = (now - this.lastTickAt) / this.intervalMs;
    return t < 0 ? 0 : t > 1 ? 1 : t;
  }

  /** Smoothed observed tick interval in milliseconds. */
  get observedIntervalMs(): number {
    return this.intervalMs;
  }

  get nominalIntervalMs(): number {
    return this.nominalMs;
  }

  get appliedTicks(): number {
    return this.ticksApplied;
  }

  /** Milliseconds since the last applied tick. Past `STALL_MS` the HUD says so. */
  stalledFor(now: number): number {
    return now - this.lastTickAt;
  }
}
