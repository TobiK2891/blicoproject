/**
 * Resume tokens, kept in this browser.
 *
 * The token is the ONLY thing that gets a player back into a match, so it has to survive a reload. The
 * server's "my games" listing is scoped by device id and is a convenience for finding the code; it
 * deliberately does not authorise anything. That split means losing this list costs the player their
 * way back in even though the seat is still theirs — which is why it is written the moment a match
 * starts rather than when it ends.
 *
 * `localStorage` rather than IndexedDB: a handful of short strings, and a synchronous read at startup is
 * worth more here than the extra capacity. Each token ALSO goes into `sessionStorage`, which is scoped to
 * one tab — see `rememberGame`.
 */

const KEY = "blico-saved-games";
const MAX_ENTRIES = 32;

export interface SavedGame {
  code: string;
  /** 192-bit resume token, base64url. Never logged. */
  token: string;
  mapName: string;
  slot: number;
  /** Wall clock of the last update, for ordering the list. */
  savedAt: number;
}

function isSaved(value: unknown): value is SavedGame {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Partial<SavedGame>;
  return (
    typeof entry.code === "string" &&
    typeof entry.token === "string" &&
    typeof entry.mapName === "string" &&
    typeof entry.slot === "number" &&
    typeof entry.savedAt === "number"
  );
}

export function loadSavedGames(): SavedGame[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Filtered rather than trusted: this is a file a user can edit, and a malformed entry would
    // otherwise surface as an undefined code in a rejoin request.
    return parsed.filter(isSaved).sort((a, b) => b.savedAt - a.savedAt);
  } catch {
    return [];
  }
}

export function rememberGame(entry: Omit<SavedGame, "savedAt">): void {
  try {
    // Per TAB as well as per browser. `sessionStorage` is scoped to one tab, so two windows can hold
    // two different seats in the same match — which is the only way to play-test locally, and would
    // otherwise fail in a way that looks like a server bug: the second window's token would overwrite
    // the first's in `localStorage`, and the first window would then rejoin as the second player and
    // evict it.
    sessionStorage.setItem(`${KEY}:${entry.code}`, entry.token);
  } catch {
    /* per-tab convenience only */
  }
  try {
    const existing = loadSavedGames().filter((saved) => saved.code !== entry.code);
    const next = [{ ...entry, savedAt: Date.now() }, ...existing].slice(0, MAX_ENTRIES);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked. The match is still playable; only the way back after a reload is lost.
  }
}

export function forgetGame(code: string): void {
  try {
    sessionStorage.removeItem(`${KEY}:${code}`);
  } catch {
    /* ignore */
  }
  try {
    const next = loadSavedGames().filter((saved) => saved.code !== code);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

/**
 * This tab's token for a match.
 *
 * Tab-scoped first, browser-scoped second. That order is what lets one browser play two seats: the tab
 * that joined a seat keeps its own token, while `localStorage` holds whichever was written last and
 * serves the "resume after a restart" case.
 */
export function tokenFor(code: string): string | null {
  try {
    const mine = sessionStorage.getItem(`${KEY}:${code}`);
    if (mine) return mine;
  } catch {
    /* fall through to the shared list */
  }
  return loadSavedGames().find((saved) => saved.code === code)?.token ?? null;
}
