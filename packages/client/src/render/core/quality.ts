/**
 * Adaptive render-quality tiers.
 *
 * `detect-gpu` seeds an automatic tier; a manual Low/Med/High override wins. What
 * scales is shadow resolution, pixel ratio, wave count, ocean tessellation, fog,
 * and how far vegetation is built.
 *
 * Two knobs are deliberately absent. The predecessor scaled `terrainCell`, its
 * terrain grid resolution — gone, because the heightfield is fixed at 16 m and IS
 * the simulation's truth (ADR 0009). And there are no terrain LOD distances: LOD
 * changed with camera distance, so orbiting visibly altered the terrain silhouette
 * and the faceted rock shading while nothing about the scene had changed. Terrain
 * now always draws at full raster resolution.
 */

export type QualityTier = "auto" | "low" | "med" | "high";
export type ResolvedTier = "low" | "med" | "high";

export const QUALITY_TIERS: QualityTier[] = ["auto", "low", "med", "high"];

export interface QualityPreset {
  /** Cast and receive shadows at all. */
  shadows: boolean;
  /** Shadow map resolution (0 when shadows are off). */
  shadowMap: number;
  /** devicePixelRatio cap. */
  pixelRatio: number;
  /** Gerstner waves the water shader sums. */
  waves: number;
  /** Ocean plane segments per axis. */
  oceanSegments: number;
  /** FogExp2 density, tuned for a 2000 m span and rescaled to the actual map. */
  fog: number;
  /** Beyond this distance in metres, scatter instances are not built at all. */
  scatterDistance: number;
  /** Multiplier on scatter spacing; > 1 thins vegetation out. */
  scatterSpacing: number;
}

export const QUALITY: Record<ResolvedTier, QualityPreset> = {
  low: {
    shadows: false,
    shadowMap: 0,
    pixelRatio: 1,
    waves: 2,
    oceanSegments: 64,
    fog: 0.00018,
    scatterDistance: 1800,
    scatterSpacing: 1.6,
  },
  med: {
    shadows: true,
    shadowMap: 2048,
    pixelRatio: 1.5,
    waves: 3,
    oceanSegments: 128,
    fog: 0.00012,
    // 2200 m at FULL density measured ~35 000 trees and 7.6 M triangles per frame.
    // The four distance bands in ScatterLayer cut that by roughly an order of
    // magnitude, so the horizon can go further out than the cost alone suggests —
    // a forest that stops 1 km away is far more noticeable than one that thins.
    scatterDistance: 4000,
    scatterSpacing: 1.15,
  },
  high: {
    shadows: true,
    shadowMap: 4096,
    pixelRatio: 2,
    waves: 4,
    oceanSegments: 256,
    fog: 0.00009,
    scatterDistance: 6500,
    scatterSpacing: 1,
  },
};

/** Resolve a tier selection (with an auto fallback) to a concrete preset. */
export function resolveQuality(tier: QualityTier, autoTier: ResolvedTier): QualityPreset {
  return QUALITY[tier === "auto" ? autoTier : tier];
}

/**
 * Non-blocking GPU tier detection. `detect-gpu` is imported lazily because its
 * dataset is fetched at runtime; never throws, and falls back to "med" offline.
 */
export async function detectAutoTier(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
): Promise<ResolvedTier> {
  try {
    const { getGPUTier } = await import("detect-gpu");
    const g = await getGPUTier({ glContext: gl, failIfMajorPerformanceCaveat: false });
    if (g.tier >= 3 && !g.isMobile) return "high";
    if (g.tier >= 2) return "med";
    return "low";
  } catch {
    return "med";
  }
}
