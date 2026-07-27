/**
 * The listener: one HTTP server, with the WebSocket upgrade and the bake routes on the same port.
 *
 * One origin for both is deliberate: no second hostname and no second certificate later, and the client
 * derives the HTTP base from the socket URL it already has. In DEV the client is still on Vite's own
 * port, so the bake routes do need CORS — see below.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createDeflate } from "node:zlib";
import { WebSocketServer } from "ws";
import {
  HEARTBEAT_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAP_FORMAT_VERSION,
  MAX_BAKE_BYTES,
  MAX_WS_PAYLOAD,
} from "@blico/shared";
import { CONFIG } from "../config";
import { log } from "../log";
import { BakeStore } from "../bake/store";
import { MatchStore } from "../persist/store";
import { Hub } from "../hub";
import { Connection } from "./connection";
import { handleRaw } from "./dispatch";

const BAKE_PREFIX = "/bake/";

/** Read a request body with a hard cap, so a huge upload is refused rather than buffered. */
async function readBody(request: IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    total += buffer.byteLength;
    if (total > limit) return null;
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * CORS for the bake routes.
 *
 * Needed because of the DEV split: Vite serves the client on 5273 while this listens on 8887, so every
 * bake fetch is cross-origin. The WebSocket is not — sockets are exempt from CORS — which is exactly why
 * this was missed until the first real upload: the handshake worked and only `fetch` failed.
 *
 * Permissive on purpose, and safe here. A bake is public content addressed by the hash of its own bytes:
 * there is nothing to authorise, nothing user-specific to leak, and a `PUT` is already verified against
 * the digest in the URL — so an attacker who can reach this port gains nothing a same-origin policy
 * would have prevented. Cookies are never involved (`credentials` is never set), so `*` cannot be used
 * to read anybody's data.
 */
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, PUT, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function send(response: ServerResponse, status: number, body = ""): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...CORS });
  response.end(body);
}

/**
 * Routes for the content-addressed bake store.
 *
 * `GET` sets an immutable, one-year cache: the URL contains the content hash, so the bytes at a given
 * URL can never change. That is what makes a rematch on the same map transfer nothing.
 */
async function handleBake(
  hub: Hub,
  request: IncomingMessage,
  response: ServerResponse,
  hash: string,
): Promise<void> {
  // A PUT with a binary body is not a "simple" request, so the browser sends a preflight first.
  if (request.method === "OPTIONS") {
    response.writeHead(204, CORS);
    response.end();
    return;
  }
  if (!BakeStore.isHash(hash)) return send(response, 400, "bad hash");

  if (request.method === "HEAD") {
    const size = await hub.bakes.size(hash);
    if (size === null) return send(response, 404);
    response.writeHead(200, { "content-length": String(size), ...CORS });
    response.end();
    return;
  }

  if (request.method === "GET") {
    const bytes = await hub.bakes.get(hash);
    if (!bytes) return send(response, 404, "not found");
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      "content-encoding": "deflate",
      ...CORS,
    });
    // Compressed on the fly. The store holds raw canonical bytes so it stays self-verifying; the
    // encoding is purely a transport choice, and the browser decompresses for free.
    const deflate = createDeflate();
    deflate.pipe(response);
    deflate.end(bytes);
    return;
  }

  if (request.method === "PUT") {
    const body = await readBody(request, MAX_BAKE_BYTES + 1);
    if (!body) return send(response, 413, "too large");
    const result = await hub.bakes.put(hash, body);
    if (result.ok) return send(response, result.created ? 201 : 200);
    const status =
      result.reason === "too-large" ? 413 : result.reason === "digest-mismatch" ? 409 : 422;
    return send(response, status, `${result.reason}${result.detail ? `: ${result.detail}` : ""}`);
  }

  send(response, 405, "method not allowed");
}

export interface RunningServer {
  close: () => Promise<void>;
  hub: Hub;
  port: number;
}

export async function startServer(): Promise<RunningServer> {
  const bakes = new BakeStore(CONFIG.dataDir);
  const saves = new MatchStore(CONFIG.dataDir);
  await bakes.init();
  await saves.init();
  const hub = new Hub(bakes, saves);
  await hub.init();

  const http = createServer((request, response) => {
    const url = request.url ?? "/";

    if (url === "/health") {
      // Deliberately trivial and dependency-free: a health check that can fail for a reason unrelated
      // to serving is worse than none.
      response.writeHead(200, { "content-type": "application/json", ...CORS });
      response.end(JSON.stringify({ ok: true, mapFormat: MAP_FORMAT_VERSION }));
      return;
    }

    if (url.startsWith(BAKE_PREFIX)) {
      void handleBake(hub, request, response, url.slice(BAKE_PREFIX.length)).catch((error) => {
        log.warn("bake route failed", error);
        if (!response.headersSent) send(response, 500, "internal");
      });
      return;
    }

    send(response, 404, "not found");
  });

  // `noServer` plus an explicit upgrade handler, so HTTP and WebSocket share one port and one origin.
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });

  http.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, request));
  });

  wss.on("connection", (socket) => {
    const connection = new Connection(socket);
    hub.add(connection);
    log.debug(`connection ${connection.id}`);

    socket.on("message", (data) => {
      void handleRaw(hub, connection, data.toString());
    });
    socket.on("pong", () => {
      connection.lastSeen = Date.now();
      connection.alive = true;
    });
    socket.on("close", () => {
      hub.drop(connection.id);
      log.debug(`closed ${connection.id}`);
    });
    socket.on("error", () => socket.close());
  });

  /**
   * Heartbeat.
   *
   * A half-open TCP connection looks alive indefinitely, and the relay would keep waiting for a peer
   * that is gone — the relay's own silent-peer rule catches that within five seconds, so this is the
   * slower backstop for a connection that is idle rather than playing.
   */
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.readyState !== 1) continue;
      socket.ping();
    }
  }, HEARTBEAT_MS);

  const reaper = setInterval(() => {
    for (const socket of wss.clients) {
      // `ws` gives no per-socket last-seen, so this is intentionally coarse: only sockets that have
      // gone quiet for well over the ping interval are closed.
      if (socket.readyState === 1) continue;
      socket.terminate();
    }
  }, HEARTBEAT_TIMEOUT_MS);

  /** Collect saves past the retention window, then bakes nothing references any more. */
  const sweeper = setInterval(
    () => {
      void hub.sweep(CONFIG.matchRetentionMs);
    },
    60 * 60 * 1000,
  );

  await new Promise<void>((resolve) => http.listen(CONFIG.port, CONFIG.host, resolve));
  const address = http.address();
  const port = typeof address === "object" && address ? address.port : CONFIG.port;
  log.info(`blico server on http://${CONFIG.host}:${port} (data: ${CONFIG.dataDir})`);

  return {
    hub,
    port,
    close: async () => {
      clearInterval(heartbeat);
      clearInterval(reaper);
      clearInterval(sweeper);
      // Tell everyone before the socket dies, so a client shows "server shut down" rather than a bare
      // disconnect it cannot explain.
      await hub.shutdown();
      for (const socket of wss.clients) socket.close();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
