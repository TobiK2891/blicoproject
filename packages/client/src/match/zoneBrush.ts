/**
 * Accumulating a brush stroke and coalescing it into rectangles.
 *
 * ## One command per stroke, not one per cell
 *
 * A drag across a settlement touches hundreds of navigation cells. Sending a command per cell would
 * blow the 16-commands-per-tick cap instantly and put a stroke's worth of latency between the pointer
 * and the paint. So the stroke is accumulated locally and sent ONCE, on pointer-up.
 *
 * Nothing is painted optimistically. The cells only become a zone when the command comes back inside
 * `tickCommands` (invariant 11), which is why the brush keeps its own set of pending cells for the
 * cursor to draw — that preview is a local hint, not a prediction the simulation is obliged to honour.
 *
 * ## Rows first, then columns
 *
 * Coalescing is two passes and deliberately simple. Consecutive cells in a raster row become one
 * rectangle of height 1; then vertically adjacent rectangles with the same span merge into taller ones.
 * A brushed disc comes out as a handful of rectangles — one per row at worst, far fewer once the
 * straight-sided middle merges — against the ~770 cells it covers.
 *
 * A greedy maximal-rectangle decomposition would emit slightly fewer, and is not worth it: the wire
 * bound is 64 rectangles and a full-radius zone needs about half that, so the cheap algorithm already
 * has the headroom that matters.
 */

import { MAX_ZONE_RECTS_PER_COMMAND, MAX_ZONE_RECT_EDGE, type ZoneRect } from "@blico/shared";

export interface BrushStroke {
  /** Cells touched so far, as global cell indices. */
  readonly cells: ReadonlySet<number>;
  /** True between pointer-down and pointer-up. */
  readonly painting: boolean;
}

/**
 * A brush that gathers cells while the pointer is down.
 *
 * Holds no opinion about zone kinds or validity — the caller owns which kind is armed, and the
 * simulation owns whether a cell may take it. This is only the geometry.
 */
export class ZoneBrush {
  private readonly touched = new Set<number>();
  private active = false;
  private readonly size: number;

  constructor(rasterSize: number) {
    this.size = rasterSize;
  }

  get cells(): ReadonlySet<number> {
    return this.touched;
  }

  get painting(): boolean {
    return this.active;
  }

  begin(): void {
    this.active = true;
    this.touched.clear();
  }

  cancel(): void {
    this.active = false;
    this.touched.clear();
  }

  /**
   * Add every cell within `radius` cells of `(i, j)`.
   *
   * A disc rather than a square, because a square brush makes diagonal strokes read as a staircase.
   * Measured in CELLS rather than metres: the player is painting on the navigation grid and the cursor
   * shows cells, so a radius in metres would round to a different number of cells at different places
   * on the map for no visible reason.
   */
  paint(i: number, j: number, radius: number): void {
    if (!this.active) return;
    const last = this.size - 1;
    const r = radius < 0 ? 0 : radius;
    const r2 = r * r;
    for (let dj = -r; dj <= r; dj++) {
      const nj = j + dj;
      if (nj < 0 || nj > last) continue;
      for (let di = -r; di <= r; di++) {
        const ni = i + di;
        if (ni < 0 || ni > last) continue;
        // `<=` so a radius of 0 paints the single cell under the cursor rather than nothing.
        if (di * di + dj * dj > r2) continue;
        this.touched.add(nj * this.size + ni);
      }
    }
  }

  /**
   * End the stroke and return the rectangles it covers, ready to send.
   *
   * Returns one batch per command: normally a single entry, and more only if the stroke coalesced past
   * the per-command rectangle bound. Splitting rather than truncating, because a stroke that silently
   * lost its tail would leave the player with a zone that does not match what they dragged over.
   */
  flush(): ZoneRect[][] {
    this.active = false;
    if (this.touched.size === 0) return [];
    const batches = rectsForCells(this.touched, this.size);
    this.touched.clear();
    return batches;
  }
}

/**
 * Coalesce a cell set and split it into per-command batches.
 *
 * Shared by the brush and by "rub out this whole zone", which is the same operation over a cell set
 * that came from the state rather than from the pointer. One code path for both is easier to trust
 * than a delete-by-id command that would have to agree with the brush about what erasing means.
 */
export function rectsForCells(
  cells: ReadonlySet<number> | readonly number[],
  size: number,
): ZoneRect[][] {
  const set = cells instanceof Set ? cells : new Set(cells);
  if (set.size === 0) return [];
  const rects = coalesce(set, size);
  const batches: ZoneRect[][] = [];
  for (let k = 0; k < rects.length; k += MAX_ZONE_RECTS_PER_COMMAND) {
    batches.push(rects.slice(k, k + MAX_ZONE_RECTS_PER_COMMAND));
  }
  return batches;
}

/**
 * Largest brush radius, in cells.
 *
 * Eight cells is a 128 m disc — half a settlement's working radius, so one stroke can rough in a zone
 * and a smaller brush trims it. Larger would mostly paint outside the radius and be trimmed away by the
 * validator, which reads as the brush not working.
 */
export const MAX_BRUSH_RADIUS = 8;

/**
 * Turn a cell set into rectangles: consecutive runs per row, then merged down columns.
 *
 * Exported for its own test. Pure, and the only place the stroke's geometry is decided.
 */
export function coalesce(cells: ReadonlySet<number>, size: number): ZoneRect[] {
  // Row runs first. Sorting the indices puts cells in raster order, so a run is a stretch of
  // consecutive indices that does not cross a row boundary.
  const sorted = [...cells].sort((a, b) => a - b);
  const runs: ZoneRect[] = [];
  let start = -1;
  let previous = -2;
  let row = -1;

  const close = (): void => {
    if (start < 0) return;
    const i = start % size;
    runs.push({ i, j: row, w: (previous % size) - i + 1, h: 1 });
  };

  for (const cell of sorted) {
    const j = Math.floor(cell / size);
    if (cell !== previous + 1 || j !== row) {
      close();
      start = cell;
      row = j;
    }
    previous = cell;
  }
  close();

  return mergeRows(splitWide(runs));
}

/** Break any run longer than the wire allows into pieces that fit. */
function splitWide(runs: readonly ZoneRect[]): ZoneRect[] {
  const out: ZoneRect[] = [];
  for (const rect of runs) {
    for (let offset = 0; offset < rect.w; offset += MAX_ZONE_RECT_EDGE) {
      const w = Math.min(MAX_ZONE_RECT_EDGE, rect.w - offset);
      out.push({ i: rect.i + offset, j: rect.j, w, h: 1 });
    }
  }
  return out;
}

/**
 * Merge vertically adjacent runs that share a span.
 *
 * Keyed on `(i, w)` so only runs that line up exactly merge — a disc's rows differ in span, so only its
 * straight-sided middle collapses, which is the honest saving rather than an approximate one.
 */
function mergeRows(runs: readonly ZoneRect[]): ZoneRect[] {
  const bySpan = new Map<string, ZoneRect[]>();
  for (const rect of runs) {
    const key = `${rect.i}:${rect.w}`;
    const list = bySpan.get(key);
    if (list) list.push(rect);
    else bySpan.set(key, [rect]);
  }

  const out: ZoneRect[] = [];
  for (const list of bySpan.values()) {
    list.sort((a, b) => a.j - b.j);
    let current: ZoneRect | undefined;
    for (const rect of list) {
      if (
        current !== undefined &&
        rect.j === current.j + current.h &&
        current.h + 1 <= MAX_ZONE_RECT_EDGE
      ) {
        current = { i: current.i, j: current.j, w: current.w, h: current.h + 1 };
        continue;
      }
      if (current !== undefined) out.push(current);
      current = rect;
    }
    if (current !== undefined) out.push(current);
  }

  // Ascending by row then column, so a stroke's command is a deterministic function of the cells it
  // covered rather than of Map iteration order. Two clients painting the same drag then send the same
  // bytes, which makes a desync report comparable.
  out.sort((a, b) => (a.j === b.j ? a.i - b.i : a.j - b.j));
  return out;
}
