/**
 * The brush stroke, and the property the whole zone command rests on: N cells travel as ONE command.
 *
 * The coalescing is pure, so it is tested directly. The part worth being careful about is that the
 * rectangles cover EXACTLY the cells that were painted — a decomposition that dropped a cell would
 * leave a hole in the zone, and one that added a cell would paint ground the player never dragged over.
 */

import { describe, expect, it } from "vitest";
import { MAX_ZONE_RECTS_PER_COMMAND, MAX_ZONE_RECT_EDGE, type ZoneRect } from "@blico/shared";
import { ZoneBrush, coalesce } from "./zoneBrush";

const SIZE = 129;

/** Every cell a rectangle list covers, as a set. */
function covered(rects: readonly ZoneRect[]): Set<number> {
  const cells = new Set<number>();
  for (const rect of rects) {
    for (let j = rect.j; j < rect.j + rect.h; j++) {
      for (let i = rect.i; i < rect.i + rect.w; i++) cells.add(j * SIZE + i);
    }
  }
  return cells;
}

function cellsOf(...pairs: [number, number][]): Set<number> {
  return new Set(pairs.map(([i, j]) => j * SIZE + i));
}

describe("coalescing a stroke into rectangles", () => {
  it("covers exactly the cells painted, and no others", () => {
    // THE assertion. Everything else here is about how FEW rectangles come out; this is about them
    // being the right ones.
    const cells = cellsOf([10, 10], [11, 10], [12, 10], [10, 11], [11, 11], [40, 40]);
    const rects = coalesce(cells, SIZE);
    expect(covered(rects)).toEqual(cells);
  });

  it("turns a solid block into a single rectangle", () => {
    const cells = new Set<number>();
    for (let j = 20; j < 26; j++) {
      for (let i = 30; i < 38; i++) cells.add(j * SIZE + i);
    }
    const rects = coalesce(cells, SIZE);
    expect(rects).toHaveLength(1);
    expect(rects[0]).toEqual({ i: 30, j: 20, w: 8, h: 6 });
  });

  it("never joins two runs across a row boundary", () => {
    // The end of row 10 and the start of row 11 are consecutive INDICES but not adjacent cells. A run
    // that spanned them would paint a rectangle reaching off the map's edge and back.
    const cells = cellsOf([SIZE - 1, 10], [0, 11]);
    const rects = coalesce(cells, SIZE);
    expect(rects).toHaveLength(2);
    expect(covered(rects)).toEqual(cells);
  });

  it("does not merge rows whose spans differ", () => {
    const cells = new Set<number>([
      ...[10, 11, 12].map((i) => 5 * SIZE + i),
      ...[10, 11].map((i) => 6 * SIZE + i),
    ]);
    const rects = coalesce(cells, SIZE);
    expect(rects).toHaveLength(2);
    expect(covered(rects)).toEqual(cells);
  });

  it("keeps a full-radius disc well inside the per-command bound", () => {
    // The number that decides whether the wire bound is generous or tight. A 250 m zone radius on a
    // 16 m grid is ~15 cells, so this is the largest zone the rules permit.
    const cells = new Set<number>();
    const r = 15;
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        if (di * di + dj * dj <= r * r) cells.add((60 + dj) * SIZE + (60 + di));
      }
    }
    const rects = coalesce(cells, SIZE);
    expect(cells.size).toBeGreaterThan(600);
    expect(rects.length).toBeLessThan(MAX_ZONE_RECTS_PER_COMMAND);
    expect(covered(rects)).toEqual(cells);
  });

  it("splits a run longer than one rectangle may be", () => {
    const cells = new Set<number>();
    const width = MAX_ZONE_RECT_EDGE + 10;
    for (let i = 0; i < width; i++) cells.add(7 * SIZE + i);
    const rects = coalesce(cells, SIZE);
    for (const rect of rects) {
      expect(rect.w).toBeLessThanOrEqual(MAX_ZONE_RECT_EDGE);
      expect(rect.h).toBeLessThanOrEqual(MAX_ZONE_RECT_EDGE);
    }
    expect(covered(rects)).toEqual(cells);
  });

  it("emits rectangles in a deterministic order", () => {
    // Two clients painting the same drag must send the same bytes, so a desync report is comparable.
    // Without the final sort this would depend on Map iteration order.
    const cells = cellsOf([5, 9], [6, 9], [5, 8], [9, 3], [1, 1]);
    const a = coalesce(cells, SIZE);
    const b = coalesce(new Set([...cells].reverse()), SIZE);
    expect(a).toEqual(b);
    for (let k = 1; k < a.length; k++) {
      const ordered = a[k]!.j > a[k - 1]!.j || (a[k]!.j === a[k - 1]!.j && a[k]!.i > a[k - 1]!.i);
      expect(ordered).toBe(true);
    }
  });

  it("returns nothing for an empty stroke", () => {
    expect(coalesce(new Set(), SIZE)).toEqual([]);
  });
});

describe("the brush", () => {
  it("paints a disc, not a square", () => {
    // A square brush makes a diagonal stroke read as a staircase.
    const brush = new ZoneBrush(SIZE);
    brush.begin();
    brush.paint(50, 50, 2);
    // The corner of the 5×5 square is at distance √8 > 2, so it must be absent.
    expect(brush.cells.has(48 * SIZE + 48)).toBe(false);
    expect(brush.cells.has(50 * SIZE + 48)).toBe(true);
  });

  it("paints exactly one cell at radius zero", () => {
    const brush = new ZoneBrush(SIZE);
    brush.begin();
    brush.paint(20, 30, 0);
    expect([...brush.cells]).toEqual([30 * SIZE + 20]);
  });

  it("accumulates a drag and sends it as ONE command", () => {
    // The milestone requirement. A drag across sixty cells is one command, not sixty.
    const brush = new ZoneBrush(SIZE);
    brush.begin();
    for (let i = 20; i < 80; i++) brush.paint(i, 40, 1);
    expect(brush.cells.size).toBeGreaterThan(60);

    const batches = brush.flush();
    expect(batches).toHaveLength(1);
    expect(batches[0]!.length).toBeLessThanOrEqual(MAX_ZONE_RECTS_PER_COMMAND);
    expect(brush.painting).toBe(false);
  });

  it("clamps to the raster rather than painting off the map", () => {
    const brush = new ZoneBrush(SIZE);
    brush.begin();
    brush.paint(0, 0, 3);
    for (const cell of brush.cells) {
      const i = cell % SIZE;
      const j = (cell - i) / SIZE;
      expect(i).toBeGreaterThanOrEqual(0);
      expect(j).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(SIZE);
      expect(j).toBeLessThan(SIZE);
    }
  });

  it("ignores paint outside a stroke", () => {
    const brush = new ZoneBrush(SIZE);
    brush.paint(10, 10, 2);
    expect(brush.cells.size).toBe(0);
    expect(brush.flush()).toEqual([]);
  });

  it("drops the stroke on cancel", () => {
    const brush = new ZoneBrush(SIZE);
    brush.begin();
    brush.paint(10, 10, 2);
    brush.cancel();
    expect(brush.cells.size).toBe(0);
    expect(brush.painting).toBe(false);
  });

  it("encloses a rectangle from the press to the release", () => {
    // The mode that exists because "this square patch of wood" is the common case and a freehand disc
    // takes a dozen careful passes to express it.
    const brush = new ZoneBrush(SIZE);
    brush.setMode("rect");
    brush.begin();
    brush.paint(10, 20, 0);
    // Dragged out and then partway back, so the rectangle tracks the CURRENT cursor rather than
    // accumulating everything the pointer passed over.
    brush.paint(19, 29, 0);
    brush.paint(15, 25, 0);
    const batches = brush.flush();
    expect(batches).toHaveLength(1);
    // One rectangle, exactly — which is the whole point of the mode.
    expect(batches[0]).toEqual([{ i: 10, j: 20, w: 6, h: 6 }]);
  });

  it("draws a rectangle the same way whichever corner it started from", () => {
    const forwards = new ZoneBrush(SIZE);
    forwards.setMode("rect");
    forwards.begin();
    forwards.paint(10, 20, 0);
    forwards.paint(14, 24, 0);

    const backwards = new ZoneBrush(SIZE);
    backwards.setMode("rect");
    backwards.begin();
    backwards.paint(14, 24, 0);
    backwards.paint(10, 20, 0);

    expect(forwards.flush()).toEqual(backwards.flush());
  });

  it("previews without committing anything to the stroke", () => {
    // The cursor has to be the same shape the stroke will be, computed by the same code — a preview
    // with its own geometry would eventually promise a shape the command does not paint.
    const brush = new ZoneBrush(SIZE);
    brush.setMode("freehand");
    brush.begin();
    const shown = brush.preview(30, 30, 2);
    expect(shown.length).toBeGreaterThan(1);
    // Nothing was painted by asking.
    expect(brush.cells.size).toBe(0);
    brush.paint(30, 30, 2);
    expect([...brush.cells].sort((a, b) => a - b)).toEqual([...shown].sort((a, b) => a - b));
  });

  it("abandons a stroke rather than reinterpreting it when the mode changes", () => {
    // Switching mid-drag would leave a rectangle anchored where a freehand stroke happened to start,
    // which is a shape the player never dragged.
    const brush = new ZoneBrush(SIZE);
    brush.setMode("freehand");
    brush.begin();
    brush.paint(10, 10, 2);
    expect(brush.cells.size).toBeGreaterThan(0);
    brush.setMode("rect");
    expect(brush.painting).toBe(false);
    expect(brush.cells.size).toBe(0);
  });

  it("splits into several commands rather than losing the tail of a huge stroke", () => {
    // A comb of isolated single cells — the worst case for coalescing, and the only realistic way to
    // exceed the bound. Truncating would leave the player with a zone that does not match what they
    // dragged over.
    //
    // Spread across BOTH axes on purpose. An earlier version marched down one column, which silently
    // stopped working when the rectangle cap rose past the raster's height: the cells beyond the edge
    // were clamped away and the stroke never reached the bound it was meant to exceed.
    const brush = new ZoneBrush(SIZE);
    brush.begin();
    const wanted = MAX_ZONE_RECTS_PER_COMMAND + 20;
    // Every other cell in both directions, so no two are adjacent and none can merge.
    const perRow = Math.floor((SIZE - 1) / 2);
    for (let k = 0; k < wanted; k++) {
      brush.paint((k % perRow) * 2, Math.floor(k / perRow) * 2, 0);
    }
    const batches = brush.flush();
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(MAX_ZONE_RECTS_PER_COMMAND);
    }
    // Nothing was lost.
    const total = batches.reduce((sum, batch) => sum + covered(batch).size, 0);
    expect(total).toBe(wanted);
  });
});
