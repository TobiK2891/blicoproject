/**
 * The minimap's static base image: biome colour, water depth, hillshade and rivers.
 *
 * Built once per match. 65 k pixels at cell resolution, sub-millisecond, and a new settlement stamps
 * only its own rectangle afterwards.
 *
 * ## The hillshade is not decoration
 *
 * It is about ten lines and it is the difference between a minimap you navigate by and a colour blob.
 * Flat biome colour on this terrain gives large uniform regions with no landmarks — the player cannot
 * tell a valley from a plateau, which is precisely what a minimap is for.
 */

import { normalAt, sampleHeight, type BiomeField, type Heightfield } from "@blico/shared";
import { BIOME_COLORS } from "../../render/terrain/palette";

/** Light direction for the shade, matching the scene's sun closely enough to read as the same world. */
const LIGHT = { x: -0.5, y: 0.75, z: -0.42 };

/** Shade multiplier range. Narrow on purpose: strong enough to read relief, weak enough to keep hue. */
const SHADE_MIN = 0.62;
const SHADE_MAX = 1.22;

/** Deep water tends toward this; shallow keeps more of the biome's own colour. */
const DEEP_WATER = { r: 18, g: 42, b: 78 };

export interface BitmapSource {
  field: Heightfield;
  biomeField: BiomeField;
  isWater: Uint8Array;
  /** Deepest point below sea level, for scaling the water ramp. */
  minHeight: number;
}

/**
 * Render the base image into an `ImageData`-compatible buffer at cell resolution.
 *
 * Cell resolution rather than the widget's pixel size, so it can be scaled by `drawImage` and stay
 * crisp at any panel size — and so the fog overlay, which is inherently at cell resolution, lines up
 * with it exactly.
 */
export function paintTerrainBitmap(source: BitmapSource): ImageData {
  const { field, biomeField, isWater } = source;
  const size = field.size;
  const image = new ImageData(size, size);
  const pixels = image.data;
  const normal = { x: 0, y: 1, z: 0 };
  const deepest = Math.min(-1, source.minHeight);

  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      const x = i * field.cellSize;
      const z = j * field.cellSize;
      const height = sampleHeight(field, x, z);
      const packed = BIOME_COLORS[biomeField.biome[k]!] ?? 0x808080;
      let r = (packed >> 16) & 0xff;
      let g = (packed >> 8) & 0xff;
      let b = packed & 0xff;

      if (isWater[k] === 1 || height <= 0) {
        // Depth-graded rather than flat: a coastal shelf and a deep basin look different, which is how
        // a player reads where a landing is possible.
        const depth = Math.min(1, height / deepest);
        r = Math.round(r * (1 - depth) + DEEP_WATER.r * depth);
        g = Math.round(g * (1 - depth) + DEEP_WATER.g * depth);
        b = Math.round(b * (1 - depth) + DEEP_WATER.b * depth);
      } else {
        normalAt(field, x, z, normal);
        const lit = normal.x * LIGHT.x + normal.y * LIGHT.y + normal.z * LIGHT.z;
        const shade = SHADE_MIN + (SHADE_MAX - SHADE_MIN) * Math.max(0, Math.min(1, lit));
        r = Math.min(255, Math.round(r * shade));
        g = Math.min(255, Math.round(g * shade));
        b = Math.min(255, Math.round(b * shade));
      }

      const o = k * 4;
      pixels[o] = r;
      pixels[o + 1] = g;
      pixels[o + 2] = b;
      pixels[o + 3] = 255;
    }
  }
  return image;
}

/**
 * Draw river polylines over a painted bitmap.
 *
 * Separate from the pixel loop because rivers are polylines in world space, not a per-cell field —
 * rasterising them by hand would blur the one feature the base image renders sharply.
 */
export function strokeRivers(
  context: CanvasRenderingContext2D,
  rivers: readonly { points: readonly { x: number; z: number }[] }[],
  cellSize: number,
): void {
  context.save();
  context.strokeStyle = "rgba(90, 140, 200, 0.85)";
  context.lineWidth = 1;
  for (const river of rivers) {
    if (river.points.length < 2) continue;
    context.beginPath();
    river.points.forEach((point, index) => {
      const px = point.x / cellSize;
      const py = point.z / cellSize;
      if (index === 0) context.moveTo(px, py);
      else context.lineTo(px, py);
    });
    context.stroke();
  }
  context.restore();
}
