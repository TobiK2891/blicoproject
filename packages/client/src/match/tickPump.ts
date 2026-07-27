/**
 * The 20 Hz heartbeat, driven from a worker where possible.
 *
 * `setInterval` on the page is the obvious choice and the wrong one: a hidden tab throttles it to once a
 * second, and to once a minute after five minutes hidden. For a lockstep client that is not a cosmetic
 * problem — it stops submitting, and every other player then waits out the relay's 250 ms deadline once
 * per tick until the tab comes back.
 *
 * So the worker is the primary driver and the page interval is the fallback, for the case where a worker
 * cannot be constructed at all (a restrictive CSP, or a test environment without `Worker`). The fallback
 * is honest about being worse rather than silently pretending to be the same thing.
 */

export class TickPump {
  private worker: Worker | null = null;
  private interval: number | null = null;
  private readonly onTick: () => void;
  private readonly ms: number;

  constructor(hz: number, onTick: () => void) {
    this.ms = 1000 / hz;
    this.onTick = onTick;
  }

  /** True when the worker is driving. False means page timers, and a hidden tab will fall behind. */
  get usingWorker(): boolean {
    return this.worker !== null;
  }

  start(): void {
    if (this.worker || this.interval !== null) return;
    try {
      // `import.meta.url` plus `type: module` is Vite's supported form; it bundles the worker as its own
      // chunk in a build and serves it directly in dev.
      this.worker = new Worker(new URL("../net/pump.worker.ts", import.meta.url), {
        type: "module",
      });
      this.worker.onmessage = () => this.onTick();
      this.worker.postMessage({ t: "start", ms: this.ms });
      return;
    } catch {
      this.worker = null;
    }
    this.interval = window.setInterval(this.onTick, this.ms);
  }

  stop(): void {
    if (this.worker) {
      this.worker.postMessage({ t: "stop" });
      this.worker.terminate();
      this.worker = null;
    }
    if (this.interval !== null) {
      window.clearInterval(this.interval);
      this.interval = null;
    }
  }
}
