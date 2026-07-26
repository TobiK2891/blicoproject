import { COLOR_PALETTE, type PlayerColor } from "@blico/shared";

/**
 * Hex values for the player colours.
 *
 * `COLOR_PALETTE` in `shared` carries NAMES only, because `shared` must stay free of any
 * rendering concern — a hex triple is a presentation decision. This is where the names
 * become pixels, and the one place to change if a colour reads badly against the terrain.
 *
 * Chosen to stay distinguishable against the biome palette rather than to be pretty:
 * the map is greens, greys and sand, so the two greens here are pushed toward the blue and
 * yellow ends, and nothing sits near beach or rock.
 */
export const PLAYER_HEX: Record<PlayerColor, number> = {
  blue: 0x3f7fd6,
  red: 0xd6493f,
  green: 0x46a04a,
  gold: 0xd8b02e,
  purple: 0x8a5cc4,
  cyan: 0x35b3b0,
  orange: 0xdd7a2a,
  magenta: 0xc44b96,
};

/** Colour for a slot, by its position in the palette. Wraps rather than throwing. */
export function hexForSlot(slot: number): number {
  const name = COLOR_PALETTE[slot % COLOR_PALETTE.length]!;
  return PLAYER_HEX[name];
}

/** Slot-to-hex map for the whole roster, in the shape `UnitLayer` wants. */
export function coloursForSlots(slots: readonly number[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const slot of slots) out.set(slot, hexForSlot(slot));
  return out;
}

/** The colour selection rings and order markers are drawn in. */
export const SELECTION_HEX = 0xf2f6d0;
