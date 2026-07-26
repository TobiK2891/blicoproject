import { Color } from "three";
import {
  BIOME_COLORS,
  type VertexColorFn,
} from "./palette";
import {
  MAX_WALK_SLOPE,
  riverThresholdCells,
  type BiomeField,
  type Heightfield,
  type NavField,
} from "@blico/shared";
import type { ViewHydrology } from "../types";

/**
 * Analysis overlays.
 *
 * These are not a nicety. Erosion strength, river density and the biome
 * thresholds cannot be tuned by looking at the 3-D view — you cannot see why a
 * river formed where it did, or that a plausible-looking valley is too steep to
 * walk. Each overlay renders one input of that reasoning directly.
 *
 * They render with an unlit material (see `createOverlayMaterial`): shading a
 * moisture map would make a dry south slope indistinguishable from a wet one in
 * shadow.
 */

export type OverlayMode =
  | "terrain"
  | "elevation"
  | "slope"
  | "moisture"
  | "flow"
  | "biome"
  | "vegetation"
  | "walkable";

export const OVERLAY_MODES: OverlayMode[] = [
  "terrain",
  "elevation",
  "slope",
  "moisture",
  "flow",
  "biome",
  "vegetation",
  "walkable",
];

export interface OverlayContext {
  field: Heightfield;
  hydrology: ViewHydrology;
  biomeField: BiomeField;
  nav: NavField;
  minHeight: number;
  maxHeight: number;
  riverDensity: number;
}

/** Sample a colour ramp given as stops at increasing positions in 0..1. */
function ramp(stops: readonly [number, number][], t: number, out: Color): void {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  for (let s = 1; s < stops.length; s++) {
    const [p1, c1] = stops[s]!;
    if (clamped <= p1 || s === stops.length - 1) {
      const [p0, c0] = stops[s - 1]!;
      const span = p1 - p0 || 1;
      out.set(c0).lerp(new Color(c1), (clamped - p0) / span);
      return;
    }
  }
  out.set(stops[0]![1]);
}

/** Bathymetric below the waterline, hypsometric above it. */
const ELEVATION_LAND: [number, number][] = [
  [0, 0x2f6b3a],
  [0.25, 0x7fa04a],
  [0.5, 0xd9c37a],
  [0.75, 0x9b6b4a],
  [1, 0xffffff],
];
const ELEVATION_SEA: [number, number][] = [
  [0, 0x0b1e3a],
  [1, 0x5fa8c8],
];

const MOISTURE_RAMP: [number, number][] = [
  [0, 0xb08a4a],
  [0.5, 0xd8d07a],
  [1, 0x2f6fa8],
];

const SLOPE_RAMP: [number, number][] = [
  [0, 0x1f4f8f],
  [0.5, 0x59b356],
  [0.8, 0xd8c04a],
  [1, 0xc0392b],
];

const FLOW_RAMP: [number, number][] = [
  [0, 0x1c2530],
  [0.35, 0x2f6fa8],
  [0.7, 0x5fc8e8],
  [1, 0xffffff],
];

/** Distinct hues for connected walkable regions; index 0 is reserved for "blocked". */
const REGION_COLORS = [
  0x4f8fd8, 0x59b356, 0xd8a34a, 0xb05fc0, 0x4fc0b0, 0xd85f5f, 0x8fb04a, 0xc07fa8,
];

/**
 * Build the colour provider for an overlay mode.
 *
 * `terrain` returns null, meaning "use the natural biome colouring and the shaded
 * material".
 */
export function makeOverlayColorFn(
  mode: OverlayMode,
  ctx: OverlayContext,
): VertexColorFn | null {
  if (mode === "terrain") return null;
  const { field, hydrology, biomeField, nav } = ctx;
  const { size, data } = field;

  switch (mode) {
    case "elevation": {
      // Contour lines every 50 m, so absolute altitude is readable and not just
      // relative — the snow line and the beach height are absolute numbers.
      const top = Math.max(1, ctx.maxHeight);
      const bottom = Math.min(-1, ctx.minHeight);
      return (i, j, out) => {
        const h = data[j * size + i]!;
        if (h <= 0) {
          ramp(ELEVATION_SEA, 1 - h / bottom, out);
          return;
        }
        ramp(ELEVATION_LAND, h / top, out);
        const band = Math.abs((h % 50) - 25);
        if (band > 23) out.multiplyScalar(0.75);
      };
    }

    case "slope": {
      // Normalized against the walkability limit, so the point where terrain
      // becomes impassable is the point where the ramp turns red.
      return (i, j, out) => {
        ramp(SLOPE_RAMP, biomeField.slope[j * size + i]! / MAX_WALK_SLOPE, out);
      };
    }

    case "moisture": {
      return (i, j, out) => {
        const k = j * size + i;
        if (data[k]! <= 0) out.set(0x16324a);
        else ramp(MOISTURE_RAMP, hydrology.moisture[k]!, out);
      };
    }

    case "flow": {
      // Saturating rather than linear: catchments span four orders of magnitude,
      // and a linear ramp shows only the trunk. The river threshold is marked so
      // the density slider can be read off directly.
      const threshold = riverThresholdCells(ctx.riverDensity);
      const half = Math.max(1, threshold);
      return (i, j, out) => {
        const k = j * size + i;
        if (data[k]! <= 0) {
          out.set(0x101820);
          return;
        }
        const a = hydrology.acc[k]!;
        ramp(FLOW_RAMP, a / (a + half), out);
        if (a >= threshold) out.lerp(new Color(0xffffff), 0.35);
      };
    }

    case "biome": {
      return (i, j, out) => out.set(BIOME_COLORS[biomeField.biome[j * size + i]!] ?? 0x808080);
    }

    case "vegetation": {
      // Green channel is trees, grey is rock cover, so the two read apart.
      return (i, j, out) => {
        const k = j * size + i;
        const tree = biomeField.treeDensity[k]! / 255;
        const rock = biomeField.rockDensity[k]! / 255;
        out.setRGB(0.1 + rock * 0.6, 0.12 + tree * 0.85, 0.1 + rock * 0.55);
      };
    }

    case "walkable": {
      // A distinct hue per connected region: two areas in different colours cannot
      // be walked between, which is the fastest way to spot an unplayable map.
      return (i, j, out) => {
        const k = j * size + i;
        if (nav.walkable[k] !== 1) {
          out.set(data[k]! > 0 ? 0x503a3a : 0x1a2430);
          return;
        }
        const region = nav.region[k]!;
        const base = REGION_COLORS[region % REGION_COLORS.length]!;
        out.set(base);
        // Dim everything that is not the main landmass.
        if (region !== nav.largestRegion) out.multiplyScalar(0.45);
      };
    }

    default:
      return null;
  }
}
