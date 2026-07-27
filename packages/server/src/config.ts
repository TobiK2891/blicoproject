/**
 * Server configuration, entirely from the environment.
 *
 * "Local, but built deploy-capable" was a deliberate choice: nothing is hardcoded, so putting this
 * behind TLS later is a matter of setting variables rather than editing code. Verifying it in
 * production is a separate step and is not claimed here.
 */

import { MATCH_RETENTION_MS } from "@blico/shared";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got ${raw}`);
  return value;
}

function str(name: string, fallback: string): string {
  return process.env[name] ?? fallback;
}

export const CONFIG = {
  /** Port for both HTTP and the WebSocket upgrade — one listener, one origin. */
  port: num("BLICO_PORT", 8887),
  host: str("BLICO_HOST", "127.0.0.1"),
  /** Where bakes and persisted matches live. */
  dataDir: str("BLICO_DATA_DIR", ".blico-data"),
  /**
   * Origin clients are told to reach the bake routes on.
   *
   * Empty means "same origin as the socket", which is right for local play and for any deployment
   * where the server is behind one hostname.
   */
  publicUrl: str("BLICO_PUBLIC_URL", ""),
  matchRetentionMs: num("BLICO_MATCH_RETENTION_MS", MATCH_RETENTION_MS),
  /** Log level: "debug" | "info" | "warn". */
  logLevel: str("BLICO_LOG", "info"),
} as const;

export type Config = typeof CONFIG;
