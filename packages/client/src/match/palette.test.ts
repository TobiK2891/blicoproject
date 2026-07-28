/**
 * The eight player colours, put through the retint.
 *
 * Here rather than in `render/units/tint.test.ts` because of the dependency direction: `render/` contains no
 * import of `match/` at all, and that is on purpose — the hex table is INJECTED, through
 * `BuildingLayerOpts.colours` and `CharacterLayerOpts.colours`, precisely so the renderer never learns it.
 * A test importing the palette from inside `render/` would be the first edge the other way, and no lint rule
 * would catch it. Importing `DARK_RATIO` from the renderer is the direction production code already permits.
 *
 * What this asserts is a property of the PALETTE, not of the maths: that every colour a player can be given
 * still reads as itself, and as distinct from every other, once both halves of a figure carry it.
 */

import { describe, expect, it } from "vitest";
import { Color, SRGBColorSpace } from "three";
import { COLOR_PALETTE } from "@blico/shared";
import { DARK_RATIO, playerDark, playerLight } from "../render/units/tint";
import { luminance } from "../render/units/tint.test";
import { hexForSlot, PLAYER_HEX } from "./palette";

describe("every player colour", () => {
  it("keeps the authored tonal split", () => {
    for (const [name, hex] of Object.entries(PLAYER_HEX)) {
      const ratio = luminance(playerDark(hex)) / luminance(playerLight(hex));
      expect(ratio, `${name} split`).toBeCloseTo(DARK_RATIO, 9);
    }
  });

  it("stays distinguishable from every other player's, half for half", () => {
    // The property that matters in play: two settlements side by side must not read as one. Compared on HUE
    // rather than on distance, because the two halves of a pair differ only in lightness — so if two players
    // shared a hue, no amount of tonal split would separate them.
    const hsl = { h: 0, s: 0, l: 0 };
    const hues = Object.values(PLAYER_HEX).map((hex) => {
      new Color().setHex(hex, SRGBColorSpace).getHSL(hsl, SRGBColorSpace);
      return hsl.h;
    });
    for (let a = 0; a < hues.length; a++) {
      for (let b = a + 1; b < hues.length; b++) {
        const apart = Math.abs(hues[a]! - hues[b]!);
        // Around the wheel, so red at 0.99 and red at 0.01 are two degrees apart rather than ninety-eight.
        const gap = Math.min(apart, 1 - apart);
        expect(gap, `${a} vs ${b}`).toBeGreaterThan(0.03);
      }
    }
  });

  it("never produces a dark half that reads as black", () => {
    // The palette entry closest to this is purple, at ~0.108. Asserted so a future colour that is too dark
    // to survive being scaled by 0.389 fails here rather than being noticed in a screenshot.
    for (const [name, hex] of Object.entries(PLAYER_HEX)) {
      expect(luminance(playerDark(hex)), `${name} floor`).toBeGreaterThan(0.05);
    }
  });

  it("has a hex for every name the shared palette offers", () => {
    // `COLOR_PALETTE` lives in `shared` and carries names only; this file is where they become pixels. A name
    // added there without a hex here would render every unit of that slot in the fallback grey.
    for (const name of COLOR_PALETTE) expect(PLAYER_HEX[name]).toBeGreaterThan(0);
    for (let slot = 0; slot < COLOR_PALETTE.length * 2; slot++) {
      expect(hexForSlot(slot), `slot ${slot} wraps`).toBeGreaterThan(0);
    }
  });
});
