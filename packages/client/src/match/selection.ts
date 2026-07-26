/**
 * Selection state and the marquee rectangle.
 *
 * Split out of the canvas component because it is plain logic with no three.js and no DOM
 * in it, so it can be reasoned about — and tested — without a WebGL context. The component
 * keeps the listeners; this keeps what they mean.
 */

/** Pixels a pointer may travel and still count as a click rather than a drag. */
export const CLICK_TOL_PX = 4;

/**
 * Smallest marquee that counts as a box select, in pixels.
 *
 * Below this a drag is treated as a click. Without it, an ordinary click with a shaky hand
 * becomes a one-pixel marquee that selects nothing and silently clears the selection.
 */
export const MARQUEE_MIN_PX = 6;

export interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Normalised rectangle from two corners, in client pixels. */
export function rectFrom(ax: number, ay: number, bx: number, by: number): Rect {
  return {
    minX: Math.min(ax, bx),
    minY: Math.min(ay, by),
    maxX: Math.max(ax, bx),
    maxY: Math.max(ay, by),
  };
}

export function rectSpan(rect: Rect): number {
  return Math.max(rect.maxX - rect.minX, rect.maxY - rect.minY);
}

/**
 * A set of selected unit ids.
 *
 * Deliberately a plain `Set` behind a small API rather than a Solid signal holding an
 * array: selection is read every frame by the renderer and written by input, and the
 * component announces changes with a revision counter — the pattern `editor/state.ts`
 * established for large mutable data ("LARGE MUTABLE BUFFERS are deliberately NOT signals,
 * with a `revision` counter announcing mutation").
 */
export class Selection {
  private readonly ids = new Set<number>();
  private version = 0;

  get revision(): number {
    return this.version;
  }

  get size(): number {
    return this.ids.size;
  }

  has(id: number): boolean {
    return this.ids.has(id);
  }

  list(): number[] {
    // Ascending, so a command's `unitIds` order is stable and a group's formation slots
    // do not shuffle between two identical selections.
    return [...this.ids].sort((a, b) => a - b);
  }

  /** Replace the selection. Returns true if anything changed. */
  set(ids: readonly number[]): boolean {
    if (ids.length === this.ids.size && ids.every((id) => this.ids.has(id))) return false;
    this.ids.clear();
    for (const id of ids) this.ids.add(id);
    this.version++;
    return true;
  }

  /** Add or remove — what shift-click does. */
  toggle(ids: readonly number[]): boolean {
    if (ids.length === 0) return false;
    for (const id of ids) {
      if (this.ids.has(id)) this.ids.delete(id);
      else this.ids.add(id);
    }
    this.version++;
    return true;
  }

  clear(): boolean {
    if (this.ids.size === 0) return false;
    this.ids.clear();
    this.version++;
    return true;
  }

  /** Drop ids that no longer exist, e.g. after a unit is removed. */
  retain(existing: ReadonlySet<number>): boolean {
    let changed = false;
    for (const id of this.ids) {
      if (!existing.has(id)) {
        this.ids.delete(id);
        changed = true;
      }
    }
    if (changed) this.version++;
    return changed;
  }
}
