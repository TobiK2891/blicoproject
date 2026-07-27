/**
 * Saved matches on disk, one JSON file per lobby code.
 *
 * ## Restore is lazy, and that is the whole design
 *
 * The predecessor built a full match — `SimContext`, hydrology and all — for every persisted file at
 * boot. With fifty large maps that is around a minute of erosion and flow accumulation before the
 * first socket is accepted, for matches nobody may ever rejoin. Here booting only READS and validates:
 * the code is claimed, the roster is known, `myGames` can answer. The expensive derivation waits for
 * the first `rejoinByCode`, which is exactly the same code path the dormant-match wake-up uses, so
 * there is one restore routine instead of two.
 *
 * ## The file name is the code
 *
 * `isCode` gates every path, so a name that is not five characters from the lobby alphabet cannot
 * contain a separator or a dot — path traversal is structurally impossible, the same argument the bake
 * store makes for its digests.
 */

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LOBBY_CODE_LENGTH } from "@blico/shared";
import { log } from "../log";
import { StoredMatchSchema, type StoredMatch } from "./schema";

const CODE_RE = /^[A-HJKMNP-Z2-9]{5}$/;

export class MatchStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "matches");
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }

  static isCode(value: string): boolean {
    return value.length === LOBBY_CODE_LENGTH && CODE_RE.test(value);
  }

  private pathFor(code: string): string {
    return join(this.dir, `${code}.json`);
  }

  /**
   * Write atomically: beside the target, then rename.
   *
   * A reader must never see half a file, because the reader is a rejoin — a truncated snapshot would
   * surface as a Zod error on a match the player was entitled to return to.
   */
  async save(stored: StoredMatch): Promise<void> {
    if (!MatchStore.isCode(stored.code)) return;
    const target = this.pathFor(stored.code);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(stored), "utf8");
    await rename(temporary, target);
  }

  /** Read and validate. Returns null for anything unreadable, unparseable or invalid. */
  async load(code: string): Promise<StoredMatch | null> {
    if (!MatchStore.isCode(code)) return null;
    let text: string;
    try {
      text = await readFile(this.pathFor(code), "utf8");
    } catch {
      return null;
    }
    return this.parse(code, text);
  }

  private parse(code: string, text: string): StoredMatch | null {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      log.warn(`match ${code}: not valid JSON, ignoring`);
      return null;
    }
    const result = StoredMatchSchema.safeParse(json);
    if (!result.success) {
      // Kept rather than deleted: a schema change is a bug in this build, not a reason to destroy
      // somebody's save. The retention sweep will collect it eventually.
      log.warn(`match ${code}: rejected by schema, ignoring`, {
        issue: result.error.issues[0]?.message ?? "unknown",
      });
      return null;
    }
    if (result.data.code !== code) {
      log.warn(`match ${code}: file claims code ${result.data.code}, ignoring`);
      return null;
    }
    return result.data;
  }

  /**
   * Every valid saved match.
   *
   * This is the boot cost, and it is bounded by parsing: a large snapshot is a few hundred kilobytes
   * of run-length pairs, not a heightfield.
   */
  async loadAll(): Promise<StoredMatch[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const found: StoredMatch[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const code = name.slice(0, -".json".length);
      const stored = await this.load(code);
      if (stored) found.push(stored);
    }
    return found;
  }

  async remove(code: string): Promise<void> {
    if (!MatchStore.isCode(code)) return;
    try {
      await unlink(this.pathFor(code));
    } catch {
      // Already gone.
    }
  }

  /**
   * Delete saves older than the retention window.
   *
   * This — not a timeout — is what ever removes a match, because a seat is never given up (see
   * `seats.ts`). The bake sweep hangs off the same reference counting: a collected match stops
   * referencing its map.
   */
  async sweep(olderThanMs: number): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return [];
    }
    const cutoff = Date.now() - olderThanMs;
    const removed: string[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const code = name.slice(0, -".json".length);
      if (!MatchStore.isCode(code)) continue;
      try {
        const info = await stat(join(this.dir, name));
        if (info.mtimeMs > cutoff) continue;
        await unlink(join(this.dir, name));
        removed.push(code);
      } catch {
        // Raced with another sweep.
      }
    }
    if (removed.length > 0) log.info(`match sweep removed ${removed.length}`);
    return removed;
  }
}
