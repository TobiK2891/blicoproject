import { DataTexture, LinearFilter, RGBAFormat, UnsignedByteType, Vector3 } from "three";
import type { CellRect, ExploredMask, VisionField } from "@blico/shared";
import { isExploredIndex, STRENGTH_MAX, VISIBLE_THRESHOLD } from "@blico/shared";

/**
 * The fog mask: one texture the world's materials sample to darken themselves.
 *
 * ## Channel layout, and why RGBA
 *
 * `R` = explored (0 or 255), `G` = visible, `B` reserved for shared/allied vision, `A` unused.
 *
 * RG8 would halve the memory and is the obvious choice — and it does not work. three r184's
 * partial-upload path hard-codes `const componentStride = 4; // only RGBA supported`
 * (`WebGLTextures.js`), so `addUpdateRange` on a two-byte texture computes the wrong pixel
 * offsets and uploads garbage at an offset. A second reason three stays pinned (ADR 0002).
 *
 * ## Resolution: the terrain raster, exactly
 *
 * 16 m cells, `size²`, index `k = j * size + i`. Same indexing as the heightfield, so
 * `data[j*size+i]` ↔ `uv = (i,j)/(size−1)` is an identity with no half-cell offset to get wrong —
 * the mirror-bug class `coords.ts` warns about. r184's `DataTexture` already defaults to
 * `flipY = false`, `generateMipmaps = false` and `unpackAlignment = 1`, all three of which are
 * what this wants; the filters default to NEAREST, so `LinearFilter` is set explicitly. That
 * filter IS the soft 16 m fog edge, for free.
 *
 * ## Upload cost
 *
 * Only the dirty rectangle, one `addUpdateRange` PER ROW. Ranges must be single-row: r184 uploads
 * each as `texSubImage2D(x, y, count, 1)` with UNPACK_SKIP_PIXELS/ROWS, and a multi-row range
 * produces `width + x > texture width` → `GL_INVALID_VALUE`. Easy to get wrong, so
 * `fogMask.test.ts` asserts no emitted range ever crosses a row.
 *
 * A settler moves ~2 m per 100 ms, so a 16 m texel changes at most every ~800 ms: most ticks upload
 * nothing at all.
 */

/** Byte written for "yes" in a channel. */
const ON = 255;

/** Strength at or above which a cell counts as observed. Mirrors the simulation's threshold. */
const SEEN_BYTE = VISIBLE_THRESHOLD * STRENGTH_MAX;

export interface FogUniforms {
  uFogMask: { value: DataTexture };
  uFogExtent: { value: number };
  /**
   * Fog colour in OUTPUT (sRGB) space, as a plain vector.
   *
   * NOT a three `Color`. The shader patch lands after `<colorspace_fragment>`, so `gl_FragColor` is
   * already sRGB-encoded; a `Color` uniform stores LINEAR components (ColorManagement is on by
   * default) and would render the fog visibly too dark. three does this same conversion for its own
   * scene fog in `WebGLMaterials.js`.
   */
  uFogColor: { value: Vector3 };
  /** Brightness multiplier for explored-but-not-visible ground. */
  uFogDim: { value: number };
}

export interface FogMaskOpts {
  /** Raster size — the heightfield's, exactly. */
  size: number;
  /** Map extent in metres, for the world-XZ to UV mapping. */
  extent: number;
  /** sRGB fog colour, matching the scene's own so unexplored land merges with the haze. */
  colour: number;
  /** Brightness of remembered ground. */
  dim: number;
}

export class FogMask {
  readonly texture: DataTexture;
  readonly uniforms: FogUniforms;
  readonly size: number;
  /**
   * RGBA at cell resolution for the minimap, filled in the SAME pass as the texture.
   *
   * One loop, two write targets — so the minimap physically cannot disagree with what the 3-D view
   * hides. That single choice closes the whole class of "the minimap leaks what the fog conceals",
   * which is otherwise a bug waiting to be written.
   */
  readonly minimapPixels: Uint8ClampedArray;
  /** Cells the minimap has yet to redraw; the caller clears it after consuming. */
  minimapDirty: CellRect | null = null;

  private readonly data: Uint8Array;
  /**
   * Packed `0xRRGGBB` per cell for the local player's zones, or 0 for none.
   *
   * Allocated on the first zone, so a match with none pays nothing. Lives HERE rather than in the
   * minimap widget for the reason invariant 12 exists: `writeMinimapPixel` below is the one and only
   * place a minimap pixel is decided, and it applies the fog unconditionally. A zone overlay composited
   * separately in the widget would be a second writer, free to draw over ground the 3-D view conceals —
   * which is the whole class of bug the single-pass rule closes. That a player's own zones could not
   * actually leak anything is beside the point: the property has to hold structurally, or the next
   * overlay somebody adds here will be the one that does leak.
   */
  private zoneTint: Uint32Array | null = null;
  /** Cell indices `zoneTint` currently holds, so the previous set can be cleared exactly. */
  private zoneCells: number[] = [];
  /** Cells whose zone tint changed and whose pixels have not been rewritten yet. */
  private zoneDirtyRect: CellRect | null = null;
  /**
   * Bumped on every `apply` that changed something.
   *
   * A counter rather than the dirty rectangle, because the minimap redraws at 10 Hz and would otherwise
   * have to either clear the rectangle — stealing it from anyone else who wanted it — or track its own
   * high-water mark. A monotone number both can read costs nothing.
   */
  private revisionCount = 0;

  constructor(opts: FogMaskOpts) {
    this.size = opts.size;
    this.data = new Uint8Array(opts.size * opts.size * 4);
    this.minimapPixels = new Uint8ClampedArray(opts.size * opts.size * 4);

    this.texture = new DataTexture(this.data, opts.size, opts.size, RGBAFormat, UnsignedByteType);
    this.texture.minFilter = LinearFilter;
    this.texture.magFilter = LinearFilter;
    this.texture.needsUpdate = true;

    this.uniforms = {
      uFogMask: { value: this.texture },
      uFogExtent: { value: opts.extent },
      uFogColor: {
        value: new Vector3(
          ((opts.colour >> 16) & 0xff) / 255,
          ((opts.colour >> 8) & 0xff) / 255,
          (opts.colour & 0xff) / 255,
        ),
      },
      uFogDim: { value: opts.dim },
    };
  }

  /**
   * Copy the simulation's masks into the texture and the minimap overlay.
   *
   * `dirty` is the rectangle the simulation says changed; null means nothing did, and this returns
   * immediately. Pass the whole map once at match start.
   */
  apply(explored: ExploredMask, vision: VisionField, dirty: CellRect | null): void {
    if (!dirty) return;
    const size = this.size;
    const minI = Math.max(0, dirty.minI);
    const maxI = Math.min(size - 1, dirty.maxI);
    const minJ = Math.max(0, dirty.minJ);
    const maxJ = Math.min(size - 1, dirty.maxJ);
    if (maxI < minI || maxJ < minJ) return;

    for (let j = minJ; j <= maxJ; j++) {
      const row = j * size;
      for (let i = minI; i <= maxI; i++) {
        const k = row + i;
        // Visibility is a STRENGTH, not a flag: a hill dims what is behind it while only a mountain
        // hides it, so the channel carries the whole gradient straight through to the shader.
        const strength = vision.cells[k]!;
        const known = strength >= SEEN_BYTE || isExploredIndex(explored, k);
        const o = k * 4;
        this.data[o] = known ? ON : 0;
        this.data[o + 1] = strength;
        this.data[o + 2] = 0;
        this.data[o + 3] = ON;

        this.writeMinimapPixel(k, known, strength);
      }
      // One range per row. A multi-row range would be uploaded as a single wide `texSubImage2D`
      // and blow past the texture width.
      this.texture.addUpdateRange((row + minI) * 4, (maxI - minI + 1) * 4);
    }
    this.texture.needsUpdate = true;

    this.minimapDirty = this.minimapDirty
      ? {
          minI: Math.min(this.minimapDirty.minI, minI),
          minJ: Math.min(this.minimapDirty.minJ, minJ),
          maxI: Math.max(this.minimapDirty.maxI, maxI),
          maxJ: Math.max(this.minimapDirty.maxJ, maxJ),
        }
      : { minI, minJ, maxI, maxJ };
    this.revisionCount++;
  }

  /**
   * The one place a minimap pixel is decided.
   *
   * Both writers — a fog change and a zone change — come through here, so the fog is applied to every
   * minimap pixel that exists. Unexplored ground is opaque fog whatever else is true of it; remembered
   * ground carries a partial veil that fades with the same gradient the shader uses, so the panel and the
   * world agree by construction; and a zone tint only ever appears where the veil is lighter than the
   * tint. The fog can therefore never LOSE to an overlay, which is the property rather than a happy
   * accident of the numbers.
   */
  private writeMinimapPixel(k: number, known: boolean, strength: number): void {
    const o = k * 4;
    const veil = known ? Math.round(FOG_VEIL_MAX * (1 - strength / ON)) : ON;
    const zone = known ? (this.zoneTint?.[k] ?? 0) : 0;
    if (zone !== 0 && ZONE_VEIL >= veil) {
      this.minimapPixels[o] = (zone >> 16) & 0xff;
      this.minimapPixels[o + 1] = (zone >> 8) & 0xff;
      this.minimapPixels[o + 2] = zone & 0xff;
      this.minimapPixels[o + 3] = ZONE_VEIL;
      return;
    }
    this.minimapPixels[o] = 0;
    this.minimapPixels[o + 1] = 0;
    this.minimapPixels[o + 2] = 0;
    this.minimapPixels[o + 3] = veil;
  }

  /**
   * Replace the local player's zone tint.
   *
   * Takes cells and colours rather than an array, so the caller does not have to own a `size²` buffer for
   * a feature that is off most of the time. The previous set is cleared exactly rather than the whole
   * array being zeroed: a rub-out has to remove its tint, and clearing 1 M cells per brush stroke to
   * achieve it would be work for nothing.
   *
   * The pixels are not rewritten here. It reports a dirty rectangle instead, which the frame driver
   * folds into the fog's own — because rewriting them needs `explored` and the vision field, and those
   * belong to the caller that already has them. One `apply`, one pass, one writer.
   */
  setZones(cells: readonly { cell: number; colour: number }[]): void {
    if (cells.length === 0 && this.zoneCells.length === 0) return;
    if (cells.length > 0) this.zoneTint ??= new Uint32Array(this.size * this.size);
    const tint = this.zoneTint;
    if (!tint) return;

    let minI = this.size;
    let minJ = this.size;
    let maxI = -1;
    let maxJ = -1;
    const touch = (k: number): void => {
      const i = k % this.size;
      const j = (k - i) / this.size;
      if (i < minI) minI = i;
      if (i > maxI) maxI = i;
      if (j < minJ) minJ = j;
      if (j > maxJ) maxJ = j;
    };

    for (const k of this.zoneCells) {
      tint[k] = 0;
      touch(k);
    }
    this.zoneCells = [];
    for (const entry of cells) {
      if (entry.cell < 0 || entry.cell >= tint.length) continue;
      tint[entry.cell] = entry.colour;
      this.zoneCells.push(entry.cell);
      touch(entry.cell);
    }
    if (maxI < minI || maxJ < minJ) return;

    this.zoneDirtyRect = this.zoneDirtyRect
      ? {
          minI: Math.min(this.zoneDirtyRect.minI, minI),
          minJ: Math.min(this.zoneDirtyRect.minJ, minJ),
          maxI: Math.max(this.zoneDirtyRect.maxI, maxI),
          maxJ: Math.max(this.zoneDirtyRect.maxJ, maxJ),
        }
      : { minI, minJ, maxI, maxJ };
  }

  /** The rectangle whose zone tint changed since the last call, and clear it. */
  consumeZoneDirty(): CellRect | null {
    const rect = this.zoneDirtyRect;
    this.zoneDirtyRect = null;
    return rect;
  }

  /** Monotone counter, for anything that wants to redraw only when the fog moved. */
  get revision(): number {
    return this.revisionCount;
  }

  /** The whole map, for the first upload. */
  applyAll(explored: ExploredMask, vision: VisionField): void {
    this.apply(explored, vision, {
      minI: 0,
      minJ: 0,
      maxI: this.size - 1,
      maxJ: this.size - 1,
    });
  }

  /** True where the local player has seen the ground. Used to filter units and log entries. */
  isKnown(i: number, j: number): boolean {
    const o = (j * this.size + i) * 4;
    return this.data[o] === ON;
  }

  /**
   * True where the local player sees WELL ENOUGH for gameplay right now.
   *
   * A threshold rather than "greater than zero": partial visibility past a ridge dims the ground but
   * must not reveal what is standing on it, or a player could spot units through a hill.
   */
  isVisible(i: number, j: number): boolean {
    const o = (j * this.size + i) * 4;
    return this.data[o + 1]! >= SEEN_BYTE;
  }

  /** Raw visibility strength, 0..255. For the minimap and the debug overlay. */
  strengthAt(i: number, j: number): number {
    return this.data[(j * this.size + i) * 4 + 1]!;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/**
 * Heaviest veil the minimap draws over remembered-but-unseen ground, 0–255.
 *
 * Not opaque: remembered terrain has to stay readable, or a player loses the map of their own
 * surroundings the moment a scout walks away.
 */
const FOG_VEIL_MAX = 115;

/**
 * Alpha a zone tint is drawn at on the minimap.
 *
 * Below `FOG_VEIL_MAX` on purpose, which is what makes the fog win where the veil is heaviest — see
 * `writeMinimapPixel`. Strong enough to read against the shaded terrain underneath at one pixel per
 * 16 m, which is all the room a zone gets on this panel.
 */
const ZONE_VEIL = 96;

/** Colour matching the scene's atmospheric haze — see `fogShader.ts` for why it matters. */
export const FOG_MASK_COLOUR = 0xdce9f2;

/** Brightness of explored-but-unseen ground. Dimmed deliberately, not merely tinted. */
export const FOG_DIM = 0.62;
