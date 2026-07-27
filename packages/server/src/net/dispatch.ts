/**
 * One of exactly TWO places the wire is validated. The other is `client/net/socket.ts`.
 *
 * Everything downstream of this function receives a parsed, typed message and never re-checks or
 * casts. That is CLAUDE.md convention 6, and having precisely two call sites is what makes it
 * verifiable rather than aspirational.
 *
 * A malformed frame is answered and dropped, never thrown: a client sending junk should learn that it
 * did, and must not be able to take a handler down.
 */

import { C2SSchema } from "@blico/shared";
import { log } from "../log";
import type { Hub } from "../hub";
import type { Connection } from "./connection";

export async function handleRaw(hub: Hub, connection: Connection, raw: string): Promise<void> {
  connection.lastSeen = Date.now();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    connection.fail("bad-message", "not JSON");
    return;
  }

  const result = C2SSchema.safeParse(parsed);
  if (!result.success) {
    // The message name if it had one, so a log line is useful without echoing the payload back.
    const kind =
      typeof parsed === "object" && parsed !== null && "t" in parsed
        ? String((parsed as { t: unknown }).t)
        : "?";
    connection.fail("bad-message", `rejected ${kind}`);
    log.debug(`bad message from ${connection.id}: ${kind}`, result.error.issues[0]?.message);
    return;
  }

  try {
    await hub.handle(connection, result.data);
  } catch (error) {
    // A handler fault must cost that message, not the connection and not the server.
    log.warn(`handler failed for ${result.data.t}`, error);
    connection.fail("internal", "the server could not handle that");
  }
}
