/**
 * The fog mask: the texture upload ranges, and the one pass that writes a minimap pixel.
 *
 * ## Why this file exists at all
 *
 * `fogMask.ts` has cited it since fog was written — "easy to get wrong, so `fogMask.test.ts` asserts no
 * emitted range ever crosses a row" — and the file was never there. Two rules with real consequences were
 * therefore load-bearing on a comment:
 *
 * 1. **Update ranges must be single-row.** three r184 uploads each as `texSubImage2D(x, y, count, 1)`
 *    with UNPACK_SKIP_PIXELS/ROWS, so a multi-row range becomes one wide upload and throws
 *    `GL_INVALID_VALUE` for `width + x > texture width`.
 * 2. **The fog is the last word on every minimap pixel.** Both writers — a fog change and a zone change —
 *    come through `writeMinimapPixel`, which is what makes invariant 12 structural rather than tested-for.
 *    A zone overlay composited separately in the minimap widget could draw over ground the 3-D view
 *    conceals; this asserts the arrangement that makes that impossible.
 */

import { describe, expect, it } from "vitest";
import {
  createExploredMask,
  createVisionField,
  setExplored,
  STRENGTH_MAX,
  VISIBLE_THRESHOLD,
  type ExploredMask,
  type VisionField,
} from "@blico/shared";
import { FOG_DIM, FOG_MASK_COLOUR, FogMask } from "./fogMask";

const SIZE = 17;

function make(): { fog: FogMask; explored: ExploredMask; vision: VisionField } {
  return {
    fog: new FogMask({ size: SIZE, extent: SIZE * 16, colour: FOG_MASK_COLOUR, dim: FOG_DIM }),
    explored: createExploredMask(SIZE),
    vision: createVisionField(SIZE),
  };
}

/** Alpha of a minimap pixel — the fog veil, or a zone tint where one shows through. */
function alphaAt(fog: FogMask, i: number, j: number): number {
  return fog.minimapPixels[(j * SIZE + i) * 4 + 3]!;
}

function rgbAt(fog: FogMask, i: number, j: number): [number, number, number] {
  const o = (j * SIZE + i) * 4;
  return [fog.minimapPixels[o]!, fog.minimapPixels[o + 1]!, fog.minimapPixels[o + 2]!];
}

/**
 * See one cell, the way `stampVision` would.
 *
 * Both halves, because they are separate facts: `vision` is what is visible NOW and `explored` is what
 * has ever been seen. Setting only the strength made two tests here fail for the right reason — a cell
 * whose strength then dropped to zero became unknown again, because nothing had recorded that it had once
 * been looked at.
 */
function reveal(explored: ExploredMask, vision: VisionField, i: number, j: number): void {
  const k = j * SIZE + i;
  vision.cells[k] = STRENGTH_MAX;
  setExplored(explored, k);
}

describe("texture update ranges", () => {
  it("never emits a range that crosses a row", () => {
    // THE rule. A range spanning two rows is uploaded as one wide `texSubImage2D` and throws.
    const { fog, explored, vision } = make();
    const ranges: { start: number; count: number }[] = [];
    const texture = fog.texture as unknown as {
      addUpdateRange: (start: number, count: number) => void;
    };
    const original = texture.addUpdateRange.bind(fog.texture);
    texture.addUpdateRange = (start: number, count: number) => {
      ranges.push({ start, count });
      original(start, count);
    };

    fog.apply(explored, vision, { minI: 3, minJ: 2, maxI: 12, maxJ: 9 });

    expect(ranges.length).toBe(8);
    for (const range of ranges) {
      // Four bytes per texel, so a row is `SIZE * 4` bytes and a range must fit inside one.
      const rowStart = Math.floor(range.start / (SIZE * 4));
      const rowEnd = Math.floor((range.start + range.count - 1) / (SIZE * 4));
      expect(rowEnd, `range ${range.start}+${range.count} crossed a row`).toBe(rowStart);
    }
  });

  it("does nothing at all for a null rectangle", () => {
    const { fog, explored, vision } = make();
    const before = fog.revision;
    fog.apply(explored, vision, null);
    expect(fog.revision).toBe(before);
  });

  it("clips a rectangle that reaches past the raster", () => {
    const { fog, explored, vision } = make();
    // Would read out of bounds without the clamp, which on a typed array is silently `undefined`.
    fog.apply(explored, vision, { minI: -5, minJ: -5, maxI: SIZE + 5, maxJ: SIZE + 5 });
    expect(fog.minimapDirty).toEqual({ minI: 0, minJ: 0, maxI: SIZE - 1, maxJ: SIZE - 1 });
  });
});

describe("the minimap overlay", () => {
  it("veils unexplored ground opaquely and clears what is well seen", () => {
    const { fog, explored, vision } = make();
    reveal(explored, vision, 4, 4);
    fog.applyAll(explored, vision);
    expect(alphaAt(fog, 4, 4)).toBe(0);
    expect(alphaAt(fog, 10, 10)).toBe(255);
  });

  it("veils remembered ground partially rather than hiding or clearing it", () => {
    const { fog, explored, vision } = make();
    reveal(explored, vision, 4, 4);
    fog.applyAll(explored, vision);
    // Seen once, then walked away from: strength back to zero, but explored.
    vision.cells[4 * SIZE + 4] = 0;
    fog.applyAll(explored, vision);
    const veil = alphaAt(fog, 4, 4);
    expect(veil).toBeGreaterThan(0);
    expect(veil).toBeLessThan(255);
  });

  it("shows a zone tint on ground the player has seen", () => {
    const { fog, explored, vision } = make();
    reveal(explored, vision, 4, 4);
    fog.applyAll(explored, vision);
    fog.setZones([{ cell: 4 * SIZE + 4, colour: 0x2f8f4f }]);
    fog.apply(explored, vision, fog.consumeZoneDirty());
    expect(rgbAt(fog, 4, 4)).toEqual([0x2f, 0x8f, 0x4f]);
    expect(alphaAt(fog, 4, 4)).toBeGreaterThan(0);
  });

  it("never lets a zone tint show through unexplored fog", () => {
    // The assertion invariant 12 is about. A zone cannot leak anything — it is the player's own —
    // but the arrangement has to hold structurally, or the next overlay added here is the one that does.
    const { fog, explored, vision } = make();
    fog.applyAll(explored, vision);
    fog.setZones([{ cell: 10 * SIZE + 10, colour: 0xc4614a }]);
    fog.apply(explored, vision, fog.consumeZoneDirty());
    expect(alphaAt(fog, 10, 10)).toBe(255);
    expect(rgbAt(fog, 10, 10)).toEqual([0, 0, 0]);
  });

  it("takes a tint away again when the zone is rubbed out", () => {
    const { fog, explored, vision } = make();
    reveal(explored, vision, 4, 4);
    fog.applyAll(explored, vision);
    fog.setZones([{ cell: 4 * SIZE + 4, colour: 0x2f8f4f }]);
    fog.apply(explored, vision, fog.consumeZoneDirty());
    expect(rgbAt(fog, 4, 4)).not.toEqual([0, 0, 0]);

    fog.setZones([]);
    const rect = fog.consumeZoneDirty();
    // The previous set is cleared exactly rather than the whole array being zeroed, so the rectangle
    // has to cover the cell that lost its tint or the pixel would never be rewritten.
    expect(rect).toEqual({ minI: 4, minJ: 4, maxI: 4, maxJ: 4 });
    fog.apply(explored, vision, rect);
    expect(rgbAt(fog, 4, 4)).toEqual([0, 0, 0]);
    expect(alphaAt(fog, 4, 4)).toBe(0);
  });

  it("reports one rectangle covering both the old and the new zone", () => {
    const { fog } = make();
    fog.setZones([{ cell: 2 * SIZE + 2, colour: 1 }]);
    fog.consumeZoneDirty();
    fog.setZones([{ cell: 9 * SIZE + 7, colour: 1 }]);
    expect(fog.consumeZoneDirty()).toEqual({ minI: 2, minJ: 2, maxI: 7, maxJ: 9 });
  });

  it("clears the dirty rectangle when it is consumed", () => {
    const { fog } = make();
    fog.setZones([{ cell: 5, colour: 1 }]);
    expect(fog.consumeZoneDirty()).not.toBeNull();
    expect(fog.consumeZoneDirty()).toBeNull();
  });

  it("reports nothing when there were no zones and still are none", () => {
    const { fog } = make();
    fog.setZones([]);
    expect(fog.consumeZoneDirty()).toBeNull();
  });
});

describe("what the gameplay predicates answer", () => {
  it("separates remembered from currently visible", () => {
    const { fog, explored, vision } = make();
    reveal(explored, vision, 4, 4);
    fog.applyAll(explored, vision);
    vision.cells[4 * SIZE + 4] = 0;
    fog.applyAll(explored, vision);
    // A scouted settlement stays on the map; a unit standing there does not.
    expect(fog.isKnown(4, 4)).toBe(true);
    expect(fog.isVisible(4, 4)).toBe(false);
  });

  it("holds units behind a ridge, where the ground is only dimly seen", () => {
    // Partial visibility past a rise brightens the ground without revealing what stands on it — the
    // reason `isVisible` is a threshold rather than "greater than zero".
    const { fog, explored, vision } = make();
    const dim = Math.floor(VISIBLE_THRESHOLD * STRENGTH_MAX) - 1;
    vision.cells[6 * SIZE + 6] = dim;
    fog.applyAll(explored, vision);
    expect(fog.strengthAt(6, 6)).toBe(dim);
    expect(fog.isVisible(6, 6)).toBe(false);
  });
});
