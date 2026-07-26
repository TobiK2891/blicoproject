/**
 * Adaptive render-quality tiers.
 *
 * `detect-gpu` seeds an automatic tier; a manual Low/Med/High override wins. What
 * scales is everything whose cost grows with map size: shadow resolution, pixel
 * ratio, wave count, ocean tessellation, fog, and — new here — the terrain
 * chunk LOD distances and how far scatter is built.
 *
 * The predecessor scaled `terrainCell`, the terrain grid resolution. That knob is
 * gone: the heightfield is fixed at 16 m and IS the simulation's truth
 * (ADR 0009), so quality can only change how much of it a chunk draws, never what
 * the terrain is.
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
  /**
   * Camera distances in METRES at which a terrain chunk drops to the next LOD.
   * Absolute rather than map-relative, so a chunk of given size looks the same
   * on a 4 km map and a 16 km one.
   */
  lodDistances: [number, number, number];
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
    lodDistances: [500, 1200, 2600],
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
    lodDistances: [900, 2200, 5000],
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
    lodDistances: [1400, 3400, 7500],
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
