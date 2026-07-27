/**
 * Content-addressed bake store.
 *
 * ## Raw bytes on disk, compression on the wire
 *
 * `compressBake` silently returns UNCOMPRESSED bytes when `CompressionStream` is unavailable, so a
 * store built on it would hold a mixture of encodings with no way to tell which is which. Storing
 * the canonical bytes makes the store self-verifying instead: `hash(readFile(f)) === basename(f)`,
 * always, forever. Compression is then purely a transport concern.
 *
 * ## The hash IS the schema
 *
 * For a binary boundary, checking that the digest matches the name the caller asked for is a
 * stronger guarantee than any structural validation — it says "these are exactly the bytes that
 * produced this identity". `decodeBake` runs afterwards anyway, because a client uploading its FIRST
 * copy of a map has no independent hash to check against.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeBake, MAX_BAKE_BYTES } from "@blico/shared";
import { log } from "../log";
import { toArrayBuffer } from "./bytes";

const HASH_RE = /^[0-9a-f]{64}$/;

export type PutResult =
  | { ok: true; created: boolean }
  | { ok: false; reason: "too-large" | "digest-mismatch" | "not-a-bake"; detail?: string };

export class BakeStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "bakes");
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  /** Reject anything that is not a lowercase 64-hex digest before it can touch a path. */
  static isHash(value: string): boolean {
    return HASH_RE.test(value);
  }

  private pathFor(hash: string): string {
    // Safe because every caller goes through `isHash` first — a name that is not 64 hex characters
    // cannot contain a separator or a dot, so path traversal is structurally impossible.
    return join(this.dir, hash);
  }

  async has(hash: string): Promise<boolean> {
    if (!BakeStore.isHash(hash)) return false;
    try {
      await stat(this.pathFor(hash));
      return true;
    } catch {
      return false;
    }
  }

  async size(hash: string): Promise<number | null> {
    if (!BakeStore.isHash(hash)) return null;
    try {
      return (await stat(this.pathFor(hash))).size;
    } catch {
      return null;
    }
  }

  async get(hash: string): Promise<Buffer | null> {
    if (!BakeStore.isHash(hash)) return null;
    try {
      return await readFile(this.pathFor(hash));
    } catch {
      return null;
    }
  }

  /**
   * Store bytes under their own digest. Idempotent.
   *
   * Validation order is cheapest-first and deliberate: size, then digest, then structure. Checking
   * the digest before decoding means a corrupt upload is rejected without ever allocating for its
   * claimed dimensions.
   */
  async put(hash: string, bytes: Buffer): Promise<PutResult> {
    if (!BakeStore.isHash(hash)) return { ok: false, reason: "digest-mismatch" };
    if (bytes.byteLength > MAX_BAKE_BYTES) return { ok: false, reason: "too-large" };

    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== hash) {
      return { ok: false, reason: "digest-mismatch", detail: `computed ${digest}` };
    }

    try {
      // The Zod-guarded decode. Bounds every allocation-driving field and rejects trailing bytes, so
      // a map claiming a 100 000² raster cannot ask for 20 GB.
      decodeBake(toArrayBuffer(bytes));
    } catch (error) {
      return {
        ok: false,
        reason: "not-a-bake",
        detail: error instanceof Error ? error.message : String(error),
      };
    }

    if (await this.has(hash)) return { ok: true, created: false };

    // Atomic: write beside the target, then rename. A reader can never observe a partial bake, which
    // matters because the store's whole guarantee is that a file's name is its digest.
    const target = this.pathFor(hash);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, bytes);
    await rename(temporary, target);
    log.info(`bake stored ${hash.slice(0, 12)}… (${bytes.byteLength} B)`);
    return { ok: true, created: true };
  }

  /**
   * Delete bakes nothing references and older than the retention window.
   *
   * ADR 0005 lists collection as a known limitation; wiring it here means the store cannot grow
   * without bound from abandoned lobbies. Referenced hashes come from the caller because only it
   * knows about live lobbies and stored matches.
   */
  async sweep(referenced: ReadonlySet<string>, olderThanMs: number): Promise<number> {
    let removed = 0;
    const cutoff = Date.now() - olderThanMs;
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!BakeStore.isHash(name) || referenced.has(name)) continue;
      try {
        const info = await stat(join(this.dir, name));
        if (info.mtimeMs > cutoff) continue;
        await unlink(join(this.dir, name));
        removed++;
      } catch {
        // Raced with another sweep or a delete. Nothing to do.
      }
    }
    if (removed > 0) log.info(`bake sweep removed ${removed}`);
    return removed;
  }
}
