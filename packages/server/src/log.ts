/** Minimal levelled logging. A real logger is a deployment concern, not a gameplay one. */

import { CONFIG } from "./config";

const ORDER = { debug: 0, info: 1, warn: 2 } as const;
const threshold = ORDER[CONFIG.logLevel as keyof typeof ORDER] ?? ORDER.info;

function emit(level: keyof typeof ORDER, message: string, extra?: unknown): void {
  if (ORDER[level] < threshold) return;
  // Timestamped here rather than left to the reader: a relay bug is almost always a question about
  // ORDER, and a log without times cannot answer it.
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} ${message}`;
  if (extra === undefined) console.log(line);
  else console.log(line, extra);
}

export const log = {
  debug: (message: string, extra?: unknown) => emit("debug", message, extra),
  info: (message: string, extra?: unknown) => emit("info", message, extra),
  warn: (message: string, extra?: unknown) => emit("warn", message, extra),
};
