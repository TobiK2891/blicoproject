/**
 * Where the server is, derived rather than written down.
 *
 * `wss://` when the page is on `https://`, `ws://` otherwise. Hardcoding the scheme is how a project
 * ends up with a working local build and a mixed-content error the first time it is deployed, and it
 * costs one line to avoid.
 *
 * The HTTP base for bake transfers comes from the SAME origin as the socket, because the server puts
 * both on one listener. That is what makes a map fetch need no CORS setup and no second certificate.
 */

/** Vite dev default. Overridable at build time for a deployment on another host. */
const DEFAULT_PORT = 8887;

function serverOrigin(): string {
  const configured = import.meta.env.VITE_BLICO_SERVER as string | undefined;
  if (configured) return configured.replace(/\/$/, "");
  const { protocol, hostname, port } = window.location;
  // In dev the client is on 5273 and the server on 8887, so same-host-different-port. In a deployment
  // they share an origin and `VITE_BLICO_SERVER` is not needed at all.
  const target = port === String(DEFAULT_PORT) ? port : String(DEFAULT_PORT);
  return `${protocol}//${hostname}:${target}`;
}

export function socketUrl(): string {
  const origin = serverOrigin();
  return `${origin.startsWith("https:") ? "wss:" : "ws:"}${origin.slice(origin.indexOf("//"))}`;
}

export function bakeUrl(hash: string): string {
  return `${serverOrigin()}/bake/${hash}`;
}

export function healthUrl(): string {
  return `${serverOrigin()}/health`;
}
