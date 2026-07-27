/**
 * Getting a map's bytes: from this browser's cache, or from the server, or up to it.
 *
 * Three properties worth stating, because each one removes a whole class of bug:
 *
 * 1. **The hash is verified after every download.** A bake is binary, so for this boundary the digest
 *    IS the schema: `hashBakeBuffer(bytes) === hash` says "these are exactly the bytes that produced
 *    this identity", which no structural check can say. `decodeBake` still runs afterwards, because a
 *    hostile server could serve bytes that hash correctly and are still not a map.
 * 2. **A cache hit transfers nothing.** The URL contains the content hash and the server marks it
 *    immutable, so a rematch on the same map is free. The predecessor shipped its whole 5.2 MB map
 *    three times per match (ADR 0005).
 * 3. **Upload is HEAD-then-PUT.** The host asks first, so a map the server already holds — the common
 *    case for a rematch or a shared pool — costs one small request rather than half a megabyte.
 */

import { decodeBake, hashBakeBuffer, MAX_BAKE_BYTES } from "@blico/shared";
import { getBake, putBake } from "../game/bakeStore";
import { bakeUrl } from "./config";

export type TransferPhase = "cached" | "downloading" | "verifying" | "uploading" | "done";

export interface TransferProgress {
  phase: TransferPhase;
  /** 0..1, or -1 when the server sends no length. */
  fraction: number;
}

/**
 * Fetch a bake, preferring the local cache.
 *
 * Throws on a digest mismatch or a body that is not a bake, because continuing would mean deriving a
 * world from bytes nobody can vouch for — and every peer must derive the SAME world.
 */
export async function fetchBake(
  hash: string,
  onProgress?: (p: TransferProgress) => void,
): Promise<ArrayBuffer> {
  const cached = await getBake(hash);
  if (cached) {
    onProgress?.({ phase: "cached", fraction: 1 });
    return cached;
  }

  onProgress?.({ phase: "downloading", fraction: 0 });
  const response = await fetch(bakeUrl(hash));
  if (!response.ok) throw new Error(`bake ${hash.slice(0, 12)}…: HTTP ${response.status}`);

  const bytes = await readWithProgress(response, onProgress);
  if (bytes.byteLength > MAX_BAKE_BYTES) {
    throw new Error(`bake ${hash.slice(0, 12)}…: ${bytes.byteLength} bytes exceeds the limit`);
  }

  onProgress?.({ phase: "verifying", fraction: 1 });
  const digest = await hashBakeBuffer(bytes);
  if (digest !== hash) {
    throw new Error(`bake ${hash.slice(0, 12)}…: digest mismatch (got ${digest.slice(0, 12)}…)`);
  }
  // Structural check on top of the digest: correct bytes for the wrong kind of file are still wrong.
  decodeBake(bytes);

  await putBake(hash, bytes);
  onProgress?.({ phase: "done", fraction: 1 });
  return bytes;
}

/**
 * Read a response body, reporting progress when the length is known.
 *
 * `content-length` is absent for the deflate-encoded response the server sends, so the fraction is
 * usually -1. Reported honestly rather than faked with a fabricated total — a progress bar that
 * invents its own denominator is worse than one that admits it does not know.
 */
async function readWithProgress(
  response: Response,
  onProgress?: (p: TransferProgress) => void,
): Promise<ArrayBuffer> {
  const declared = Number(response.headers.get("content-length") ?? "");
  const total = Number.isFinite(declared) && declared > 0 ? declared : -1;
  const body = response.body;
  if (!body) return await response.arrayBuffer();

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    read += value.byteLength;
    if (read > MAX_BAKE_BYTES) {
      await reader.cancel();
      throw new Error("bake: body exceeds the limit");
    }
    onProgress?.({ phase: "downloading", fraction: total > 0 ? read / total : -1 });
  }

  const out = new Uint8Array(read);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

/** True if the server already holds these bytes. */
export async function serverHasBake(hash: string): Promise<boolean> {
  try {
    const response = await fetch(bakeUrl(hash), { method: "HEAD" });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Make sure the server holds this map, uploading only if it does not.
 *
 * Also writes to the local cache, so the host — who has the bytes in memory already — does not
 * download its own map back on the next match.
 */
export async function ensureBakeUploaded(
  hash: string,
  bytes: ArrayBuffer,
  onProgress?: (p: TransferProgress) => void,
): Promise<void> {
  await putBake(hash, bytes);
  if (await serverHasBake(hash)) {
    onProgress?.({ phase: "done", fraction: 1 });
    return;
  }
  onProgress?.({ phase: "uploading", fraction: -1 });
  const response = await fetch(bakeUrl(hash), { method: "PUT", body: bytes });
  if (!response.ok) {
    throw new Error(
      `upload ${hash.slice(0, 12)}…: HTTP ${response.status} ${await response.text()}`,
    );
  }
  onProgress?.({ phase: "done", fraction: 1 });
}
