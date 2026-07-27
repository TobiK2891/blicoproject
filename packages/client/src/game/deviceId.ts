/**
 * A stable per-browser id, used for ONE thing: listing the matches this browser holds a seat in.
 *
 * It is deliberately not a credential. The resume token is what authorises a rejoin; this only scopes
 * the "my games" listing. Keeping them apart is what stops a listing key from being a way into
 * somebody else's match — if this were the authoriser, anybody who learned it would inherit the seat.
 *
 * Consequence, stated rather than hidden: clearing site data loses the listing. The token itself is
 * stored alongside the saved game and is what actually gets you back in.
 */

const KEY = "blico-device-id";

/**
 * A UUIDv4 string, `randomUUID` when available and hand-assembled when not.
 *
 * The shape matters: `HelloSchema` types this field as `z.string().uuid()`, and Zod rejects the WHOLE
 * frame on a bad field rather than dropping it — so an ad-hoc `dev-1a2b3c` would have made the
 * handshake fail outright in any browser without `crypto.randomUUID`, which is a broken game rather
 * than a missing games list.
 */
function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // `randomUUID` needs a secure context; `getRandomValues` does not. Version and variant bits are set
    // by hand so the result is a valid v4 and passes the same schema.
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}

export function deviceId(): string {
  try {
    const existing = localStorage.getItem(KEY);
    if (existing) return existing;
    const fresh = newId();
    localStorage.setItem(KEY, fresh);
    return fresh;
  } catch {
    // Private mode with storage blocked. A per-session id still works for this tab's lifetime; only
    // the cross-restart listing is lost.
    return newId();
  }
}
