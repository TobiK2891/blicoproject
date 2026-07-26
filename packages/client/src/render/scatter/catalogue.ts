import type { ScatterKind } from "@blico/shared";

/**
 * The model catalogue for scattered vegetation and rock.
 *
 * Sizes are real METRES. The predecessor's numbers (25-unit trees, 15-unit rocks)
 * were tuned for its 10 000-pixel maps where a "unit" meant nothing in particular;
 * carried over literally they would put five-storey boulders on the map.
 *
 * Grass tufts were a third kind and were removed: at the few metres of spacing that
 * reads as ground cover they cost hundreds of thousands of instances for detail only
 * visible from a few metres away, and the biome colour already carries the meadow.
 * Dropping them is also what freed the budget to draw trees much further out.
 */

export interface VariantDef {
  /** Public URL of the binary glTF. */
  url: string;
  /** Desired world height in metres at scale 1. */
  height: number;
}

export interface KindDef {
  variants: VariantDef[];
  /** Vertical offset after seating on the ground — negative sinks the model in. */
  groundOffset: number;
  /** Height-only squash; lets ground cover sit lower without shrinking its footprint. */
  heightSquash: number;
  /** Beyond this camera distance in metres, do not build this kind at all. */
  maxDistance: number;
  /** Whether instances of this kind cast shadows. */
  shadows: boolean;
}

function v(dir: string, name: string, height: number): VariantDef {
  return { url: `/models/${dir}/${name}.glb`, height };
}

export const CATALOGUE: Record<ScatterKind, KindDef> = {
  tree: {
    variants: [
      // Conifers: tall and narrow.
      v("forest", "pine1", 22),
      v("forest", "pine2", 24),
      v("forest", "pine3", 20),
      v("forest", "pine4", 23),
      v("forest", "pine5", 21),
      // Broadleaves: shorter and broader.
      v("forest", "tree1", 16),
      v("forest", "tree2", 15),
      v("forest", "tree3", 17),
      v("forest", "tree4", 14),
      v("forest", "tree5", 16),
    ],
    groundOffset: -0.5, // bed the trunk slightly into the ground
    heightSquash: 1,
    maxDistance: Infinity, // clamped by the quality preset
    shadows: true,
  },

  rock: {
    variants: [
      v("stone", "rock1", 2.8),
      v("stone", "rock2", 3.4),
      v("stone", "rock3", 2.2),
      v("stone", "rock4", 4.1),
      v("stone", "rock5", 3.0),
    ],
    // Boulders sit IN the ground, not on it — a rock resting exactly on the
    // surface reads as a prop dropped onto the terrain.
    groundOffset: -0.6,
    heightSquash: 1,
    maxDistance: Infinity,
    shadows: true,
  },

};

export const SCATTER_KINDS: ScatterKind[] = ["tree", "rock"];

/** Every model URL in the catalogue, for preloading. */
export const ALL_MODEL_URLS: string[] = SCATTER_KINDS.flatMap((k) =>
  CATALOGUE[k].variants.map((variant) => variant.url),
);

/** Variant for an index from `scatterChunk`, wrapping defensively. */
export function variantOf(kind: ScatterKind, index: number): VariantDef {
  const list = CATALOGUE[kind].variants;
  return list[index % list.length]!;
}
