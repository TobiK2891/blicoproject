import { Color } from "three";
import { Biome, type BiomeField, type Heightfield } from "@blico/shared";

/**
 * Terrain colours.
 *
 * Colour comes from the CPU-side biome classification and travels to the shader
 * as a vertex attribute, rather than being recomputed in GLSL. That way painted
 * overrides are automatically what gets drawn, and the shading can never disagree
 * with the biome map the simulation reads (ADR 0016).
 */

export const BIOME_COLORS: Record<number, number> = {
  [Biome.Water]: 0x6f7f6a, // only seen where a lake bed pokes through
  [Biome.Beach]: 0xd8c9a0,
  [Biome.Grass]: 0x7a9b52,
  [Biome.Forest]: 0x43703c,
  [Biome.Rock]: 0x8a857c,
  [Biome.Snow]: 0xf2f4f7,
  // Dark, desaturated and slightly blue-shifted: standing water over peat.
  [Biome.Marsh]: 0x4d6350,
  // Warm sand, distinctly lighter and yellower than the beach so the two do not
  // read as the same thing meeting the coast.
  [Biome.Desert]: 0xd9bd7f,
};

/** Shallow seabed, and the abyssal colour it fades into with depth. */
const SEABED_SHALLOW = new Color(0xa89a76);
const SEABED_DEEP = new Color(0x3f4a4f);

/** Depth in metres at which the seabed reaches its deep colour. */
const SEABED_DEPTH = 260;

/** A vertex colour provider: writes the colour for heightfield vertex (i, j). */
export type VertexColorFn = (i: number, j: number, out: Color) => void;

const _cache = new Map<number, Color>();

function biomeColor(biome: number): Color {
  let c = _cache.get(biome);
  if (!c) {
    c = new Color(BIOME_COLORS[biome] ?? 0x808080);
    _cache.set(biome, c);
  }
  return c;
}

/**
 * Natural terrain colouring: biome colour above the waterline, a depth-graded
 * seabed below it.
 *
 * Submerged ground is coloured rather than skipped, because the ocean surface is
 * translucent — leaving the seabed at a biome colour makes shallows read as
 * drowned grass.
 */
export function makeBiomeColorFn(field: Heightfield, biomeField: BiomeField): VertexColorFn {
  const { size, data } = field;
  return (i, j, out) => {
    const k = j * size + i;
    const h = data[k]!;
    if (h > 0) {
      out.copy(biomeColor(biomeField.biome[k]!));
      return;
    }
    const t = Math.min(1, -h / SEABED_DEPTH);
    out.copy(SEABED_SHALLOW).lerp(SEABED_DEEP, t * t * (3 - 2 * t));
  };
}
