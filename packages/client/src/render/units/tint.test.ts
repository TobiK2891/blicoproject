/**
 * The retint maths.
 *
 * This module had no coverage at all until both halves of the palette started carrying the player's colour,
 * and the thing worth pinning is the RATIO rather than any particular hex: the whole claim is that every
 * player's pair keeps the tonal split the assets were authored at, and that is one number.
 *
 * Synthetic colours here, not the real palette — `render/` deliberately knows nothing about
 * `match/palette.ts` (the hex table is injected through `BuildingLayerOpts.colours`), and importing it here
 * would be the first edge from the renderer back into the match. The sweep over the real eight lives in
 * `match/palette.test.ts`, which is the direction the production code already allows.
 */

import { describe, expect, it } from "vitest";
import { Color, SRGBColorSpace } from "three";
import {
  AUTHORED_DARK_LINEAR,
  AUTHORED_LIGHT_LINEAR,
  DARK_MATERIAL,
  DARK_RATIO,
  LIGHT_MATERIAL,
  paletteName,
  playerDark,
  playerLight,
  playerPair,
} from "./tint";

/** Relative luminance in the LINEAR space `Color` stores, which is what "twice as bright" means. */
export function luminance(colour: Color): number {
  return 0.2126 * colour.r + 0.7152 * colour.g + 0.0722 * colour.b;
}

/** Four colours spanning the awkward cases: mid, very dark, very bright, and fully desaturated. */
const CASES = [0xc0392b, 0x101c4a, 0xf1e40f, 0x808080];

describe("the two halves of a player's pair", () => {
  it("sit at exactly the ratio the assets were authored at", () => {
    // The one assertion the whole design rests on. Tolerant to 1e-9 rather than exact: the ratio is applied
    // per CHANNEL, so the luminance of the result is the same scale of a weighted sum rather than a
    // bit-identical product.
    expect(DARK_RATIO).toBeCloseTo(AUTHORED_DARK_LINEAR / AUTHORED_LIGHT_LINEAR, 12);
    for (const hex of CASES) {
      const light = luminance(playerLight(hex));
      const dark = luminance(playerDark(hex));
      expect(dark / light, `ratio for ${hex.toString(16)}`).toBeCloseTo(DARK_RATIO, 9);
    }
  });

  it("keeps the same hue in both halves", () => {
    // Not "because the scale is uniform in sRGB" — it is not. A common LINEAR scale maps the encoded triple
    // affinely, and HSL hue is invariant under an affine map because both the channel differences and
    // max − min scale by the same factor. Measured drift is under 1e-12 degrees, so 1e-6 is generous.
    const a = { h: 0, s: 0, l: 0 };
    const b = { h: 0, s: 0, l: 0 };
    for (const hex of CASES) {
      playerLight(hex).getHSL(a, SRGBColorSpace);
      playerDark(hex).getHSL(b, SRGBColorSpace);
      // Grey has no meaningful hue, so it is exempt from this one and covered by the ratio above.
      if (a.s < 0.01) continue;
      expect(b.h, `hue for ${hex.toString(16)}`).toBeCloseTo(a.h, 6);
    }
  });

  it("never renders the dark half as a hole", () => {
    // A floor rather than a fixed value, because the point is only that a very dark player colour still
    // reads as a surface. The palette's own darkest entry lands near 0.108, so 0.01 is a wide margin that
    // would still catch somebody scaling by 0.05 "to make roofs darker".
    for (const hex of CASES) {
      expect(luminance(playerDark(hex)), `floor for ${hex.toString(16)}`).toBeGreaterThan(0.01);
    }
  });

  it("mixes toward linen rather than using the raw colour", () => {
    // Fully saturated at 1.60 m reads as plastic, which is what `TINT_STRENGTH` exists to avoid. Asserted
    // through saturation because that is the property being traded away.
    const raw = { h: 0, s: 0, l: 0 };
    const mixed = { h: 0, s: 0, l: 0 };
    new Color().setHex(0xc0392b).getHSL(raw, SRGBColorSpace);
    playerLight(0xc0392b).getHSL(mixed, SRGBColorSpace);
    expect(mixed.s).toBeLessThan(raw.s);
  });
});

describe("a constructed pair", () => {
  it("names both halves after the palette, so the layers can bind by name", () => {
    const pair = playerPair(3, 0x3f7fd6);
    expect(pair.light.name).toBe(`${LIGHT_MATERIAL}#3`);
    expect(pair.dark.name).toBe(`${DARK_MATERIAL}#3`);
  });

  it("holds the surface values the style spec binds the whole set to", () => {
    // `metalness` must stay 0: at 0.4 a directly lit dark face picks up enough specular to render BRIGHTER
    // than the light one, and the split disappears at some sun angles.
    const pair = playerPair(0, 0x46a04a);
    for (const material of [pair.light, pair.dark]) {
      expect(material.metalness).toBe(0);
      expect(material.roughness).toBeCloseTo(0.55, 6);
    }
  });
});

describe("the exporter's dedup suffix", () => {
  it("is stripped, so a suffixed name still finds its half of the palette", () => {
    // The Explorer really ships as `GrayDark.013` / `GrayLight.011`. Unstripped, every one of its surfaces
    // would miss the dark branch and the figure would come out as one flat silhouette.
    expect(paletteName("GrayDark.013")).toBe(DARK_MATERIAL);
    expect(paletteName("GrayLight.011")).toBe(LIGHT_MATERIAL);
    expect(paletteName("GrayDark")).toBe(DARK_MATERIAL);
  });

  it("leaves a genuinely different name alone", () => {
    // Anchored at the END and digits only, so a third material stays a third material rather than being
    // silently folded into the palette.
    expect(paletteName("GrayLightBlue")).toBe("GrayLightBlue");
    expect(paletteName("Gray.013Dark")).toBe("Gray.013Dark");
    expect(paletteName("White")).toBe("White");
  });
});
