/**
 * A metronome in a worker.
 *
 * The whole file exists because of one browser behaviour: a hidden page's `setInterval` is throttled —
 * once a second, and under Chrome's intensive throttling once a MINUTE after five minutes hidden. A
 * lockstep client whose pump stops does not merely render less; it stops submitting, which puts every
 * other player on the relay's deadline path once per tick for as long as the tab stays hidden.
 *
 * A dedicated worker's timers are throttled far less aggressively, and it never competes with layout or
 * rendering for the main thread. It carries no state and does no work: one `postMessage` per tick, and
 * the main thread decides what a tick means.
 *
 * Measured, not assumed: in this project's own preview pane `document.hidden` is permanently true and a
 * 50 ms page interval fires roughly twice a second. That is what sent this file from "nice to have" to
 * "the netcode cannot be tested without it".
 */

/// <reference lib="webworker" />

type Command = { t: "start"; ms: number } | { t: "stop" };

let handle: ReturnType<typeof setInterval> | undefined;

self.onmessage = (event: MessageEvent<Command>) => {
  const command = event.data;
  if (command.t === "start") {
    if (handle !== undefined) clearInterval(handle);
    handle = setInterval(() => self.postMessage(0), command.ms);
    return;
  }
  if (handle !== undefined) {
    clearInterval(handle);
    handle = undefined;
  }
};
