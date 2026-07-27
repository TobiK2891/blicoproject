/**
 * Entry point.
 *
 * Shuts down cleanly on a signal rather than dropping sockets: clients are told the server is going
 * away, so they show that instead of a bare disconnect they cannot explain.
 */

import { log } from "./log";
import { startServer } from "./net/server";

const server = await startServer();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    log.info(`${signal} — shutting down`);
    void server.close().then(() => process.exit(0));
  });
}
