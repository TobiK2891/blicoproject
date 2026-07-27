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
    // Halved again, so about 5–9 m — roughly half a terrain cell rather than a full one.
    //
    // Twice now the first guess has been too large, and the reason is a scale illusion rather than
    // bad arithmetic: these are believable tree heights in isolation, but a 16 m cell is the unit
    // the eye actually calibrates against, and a tree as tall as a cell is wide reads as a
    // redwood. What settles it is the ratio to the grid, not the number in metres.
    variants: [
      // Conifers: tall and narrow.
      v("forest", "pine1", 8.25),
      v("forest", "pine2", 9),
      v("forest", "pine3", 7.5),
      v("forest", "pine4", 8.6),
      v("forest", "pine5", 7.9),
      // Broadleaves: shorter and broader.
      v("forest", "tree1", 6),
      v("forest", "tree2", 5.6),
      v("forest", "tree3", 6.4),
      v("forest", "tree4", 5.25),
      v("forest", "tree5", 6),
    ],
    // Halved with the models: the previous bedding was tuned to trunks twice this size and would
    // now swallow an eighth of the tree.
    groundOffset: -0.25,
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

/**
 * Kinds actually built. Rocks are switched off for now — their catalogue entry and
 * models stay, so re-enabling them is adding `"rock"` back to this list.
 */
export const SCATTER_KINDS: ScatterKind[] = ["tree"];

/** Every model URL that will actually be built, for preloading. */
export const ALL_MODEL_URLS: string[] = SCATTER_KINDS.flatMap((k) =>
  CATALOGUE[k].variants.map((variant) => variant.url),
);

/**
 * Density layers the brush may paint, derived from the kinds actually built.
 *
 * Derived rather than listed separately so the two cannot drift: with rocks off,
 * offering a rock-density brush would let the author paint something that has no
 * visible effect.
 */
export const DENSITY_TARGETS = SCATTER_KINDS.map((kind) =>
  kind === "tree" ? ("treeDensity" as const) : ("rockDensity" as const),
);

/** Variant for an index from `scatterChunk`, wrapping defensively. */
export function variantOf(kind: ScatterKind, index: number): VariantDef {
  const list = CATALOGUE[kind].variants;
  return list[index % list.length]!;
}

/**
 * How many models a kind has.
 *
 * Exported so a caller that GROUPS by variant can fold its indices into the real range first. `variantOf`
 * takes the modulo itself, which is safe for a lookup and wrong for a key: grouping on unfolded indices
 * would make one `InstancedMesh` per instance.
 */
export function variantCount(kind: ScatterKind): number {
  return CATALOGUE[kind].variants.length;
}
