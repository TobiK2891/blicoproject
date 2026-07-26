/**
 * Base elevation: the first pass of the generator, before erosion.
 *
 * KEY CONVENTION — the finished field always has SEA LEVEL AT y = 0. The
 * `seaLevel` parameter is a global offset subtracted here, so raising it sinks
 * the land. Everything downstream therefore tests `h > 0` for land, the ocean
 * plane renders at y = 0, and the snow line is a plain absolute altitude.
 *
 * The continental field is NORMALIZED against its own distribution before the
 * height profile is applied. That costs a second pass but earns something worth
 * far more than self-similarity: the sea-level slider behaves the same way on
 * every seed and every map size. Without it, a 4 km map whose whole extent
 * happens to fall in one trough of the continental noise comes out as open ocean
 * at default settings — which is exactly what the first version did.
 *
 * Feature sizes are given in metres AND capped against the map extent, so a
 * small map still gets a coastline and a bay rather than one flat sample of a
 * continent-sized wave.
 */

import { createHeightfield, extentOf, MAP_SIZES, type Heightfield } from "./field";
import {
  domainWarp,
  fbm2D,
  ridgedMultifractal2D,
  smoothRamp,
  FBM_DEFAULTS,
  RIDGED_DEFAULTS,
} from "./noise";
import { SALT_CONTINENT, SALT_DETAIL, SALT_RIDGES, SALT_WARP, streamSeed } from "./rng";
import type { GeneratorParams } from "./params";

/**
 * Feature length scales in metres, plus the fraction of the map extent each is
 * capped at so small maps still show structure.
 */
const FEATURE = {
  /** Continental mask wavelength at continentScale 0 … 1. */
  continentLong: 9000,
  continentShort: 1800,
  /**
   * At 0.6 only a single continental lobe fits inside a small map's usable
   * interior, so the land came out as one fragment in a corner. A third of the
   * extent leaves room for two lobes, which is what produces an actual coastline
   * with bays rather than a single blob.
   */
  continentMaxOfExtent: 0.35,
  /** Mountain-range wavelength. */
  ridge: 2500,
  ridgeMaxOfExtent: 0.4,
  /** Surface detail wavelength. */
  detail: 320,
  /** Domain-warp wavelength and its maximum displacement. */
  warp: 3500,
  warpMaxOfExtent: 0.5,
  warpAmplitude: 900,
} as const;

/**
 * The shortest wavelength worth generating, as a multiple of the cell size.
 *
 * Anything finer than a few cells cannot be represented by the raster: it does
 * not add visible shape, it only adds SLOPE — and slope is what decides
 * walkability and the rock biome. Unbounded octaves are why the first tuning
 * pass classified more than half of all land as bare cliff.
 */
const MIN_WAVELENGTH_CELLS = 4;

/**
 * Octave count for a given wavelength, capped so the finest octave still spans
 * `MIN_WAVELENGTH_CELLS` cells. Integer loop rather than `Math.log2` so the
 * result cannot sit on a floating-point boundary.
 */
function octavesFor(wavelength: number, cellSize: number, requested: number): number {
  const minWavelength = cellSize * MIN_WAVELENGTH_CELLS;
  let n = 1;
  let w = wavelength;
  while (n < requested && w / 2 >= minWavelength) {
    w /= 2;
    n++;
  }
  return n;
}

/** How deep the open ocean floor drops below sea level, in metres. */
const OCEAN_DEPTH = 450;

/**
 * Clamp bounds of the normalized continental field. The map border is blended
 * all the way to `FIELD_MIN`, which is below every value `waterLine` may take —
 * so an ocean frame is guaranteed at any setting.
 */
const FIELD_MIN = -1.25;
const FIELD_MAX = 1.25;

/** Histogram resolution for the percentile normalization. */
const HIST_BUCKETS = 512;

/**
 * Percentile clipped off each tail before normalizing. Using 1/99 rather than
 * min/max keeps a single freak spike from squashing the whole field.
 */
const CLIP_FRACTION = 0.01;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Box distance to the nearest map edge, normalized so 0 is the edge and 0.5 the
 * centre. Box rather than radial: a radial falloff would make every map a disc,
 * which reads as "island map" even when the user wants a continuous landscape.
 */
function edgeDistance01(x: number, z: number, extent: number): number {
  const dx = x < extent - x ? x : extent - x;
  const dz = z < extent - z ? z : extent - z;
  return (dx < dz ? dx : dz) / extent;
}

/**
 * Remap so the 1st..99th percentile of `values` spans [-1, 1] and the median
 * sits near 0. Returns the affine coefficients rather than mutating, so the
 * caller can apply them inside its own loop.
 */
function normalizationOf(values: Float32Array): { mid: number; halfSpan: number } {
  let min = Infinity;
  let max = -Infinity;
  for (let k = 0; k < values.length; k++) {
    const v = values[k]!;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!(max > min)) return { mid: min, halfSpan: 1 };

  const hist = new Int32Array(HIST_BUCKETS);
  const scale = (HIST_BUCKETS - 1) / (max - min);
  for (let k = 0; k < values.length; k++) {
    hist[Math.round((values[k]! - min) * scale)]!++;
  }

  const cut = Math.floor(values.length * CLIP_FRACTION);
  let acc = 0;
  let loBucket = 0;
  for (let b = 0; b < HIST_BUCKETS; b++) {
    acc += hist[b]!;
    if (acc > cut) {
      loBucket = b;
      break;
    }
  }
  acc = 0;
  let hiBucket = HIST_BUCKETS - 1;
  for (let b = HIST_BUCKETS - 1; b >= 0; b--) {
    acc += hist[b]!;
    if (acc > cut) {
      hiBucket = b;
      break;
    }
  }

  const lo = min + loBucket / scale;
  const hi = min + hiBucket / scale;
  const halfSpan = (hi - lo) / 2;
  return { mid: (lo + hi) / 2, halfSpan: halfSpan > 1e-6 ? halfSpan : 1 };
}

export interface BaseProgress {
  /** 0..1 within this pass. */
  (fraction: number): void;
}

/**
 * Build the pre-erosion elevation field.
 *
 * Pass 1 evaluates the warped continental field and caches the warped
 * coordinates (the ridge layer needs the same warp, and recomputing it would
 * cost more than the 8 MB the cache takes on the largest map).
 *
 * Pass 2, per vertex:
 *  1. normalize the continental value against the map's own distribution
 *  2. apply the border ramp, pushing the map frame into open ocean
 *  3. a lowland-biased height profile on land, a linear shelf-to-abyss below
 *  4. ridged multifractal mountains, gated so they only rise on continental
 *     interiors — that gate is what keeps ranges off the beaches
 *  5. high-frequency detail, damped underwater where nothing can see it
 *  6. subtract the sea level, putting the waterline at y = 0
 */
export function generateBaseElevation(
  params: GeneratorParams,
  onProgress?: BaseProgress,
): Heightfield {
  const def = MAP_SIZES[params.sizeKey];
  const field = createHeightfield(def.size);
  const { size, cellSize, data } = field;
  const extent = extentOf(field);
  const s = params.shape;
  const n = size * size;

  const contWanted = lerp(FEATURE.continentLong, FEATURE.continentShort, s.continentScale);
  const contLen = Math.min(contWanted, extent * FEATURE.continentMaxOfExtent);
  const ridgeLen = Math.min(FEATURE.ridge, extent * FEATURE.ridgeMaxOfExtent);
  const warpLen = Math.min(FEATURE.warp, extent * FEATURE.warpMaxOfExtent);

  /**
   * When a wavelength has to be capped to fit a small map, its amplitude is
   * scaled by the same factor.
   *
   * Slope is amplitude over wavelength, and slope is what decides walkability and
   * the rock biome. Squeezing a 2.5 km mountain range into 1.6 km at full height
   * makes it 1.5× steeper — which is why the small footprint came out with less
   * than half its land walkable while the medium one was fine. Scaling together
   * keeps the terrain's steepness an invariant across every map size.
   */
  const ridgeAmpScale = ridgeLen / FEATURE.ridge;
  /**
   * The continental plain gets only HALF the invariance treatment (sqrt of the
   * ratio). Full scaling is right for mountains, whose whole contribution is
   * steepness — but the plain also has to give the landmass some body, and at
   * full scaling a small map ends up with 46 m of relief, i.e. a mudflat that
   * erosion then grinds straight back into the sea. The square root keeps slopes
   * within a comfortable band (0.07 … 0.14) while the land keeps its substance.
   */
  const contAmpScale = Math.sqrt(contLen / contWanted);

  const contOpts = {
    seed: streamSeed(params.seed, SALT_CONTINENT),
    octaves: octavesFor(contLen, cellSize, 5),
    baseFreq: 1 / contLen,
    lacunarity: FBM_DEFAULTS.lacunarity,
    persistence: 0.52,
  };
  const ridgeOpts = {
    seed: streamSeed(params.seed, SALT_RIDGES),
    octaves: octavesFor(ridgeLen, cellSize, RIDGED_DEFAULTS.octaves),
    baseFreq: 1 / ridgeLen,
    lacunarity: RIDGED_DEFAULTS.lacunarity,
    persistence: RIDGED_DEFAULTS.persistence,
    sharpness: RIDGED_DEFAULTS.sharpness,
    gain: RIDGED_DEFAULTS.gain,
  };
  const detailOpts = {
    seed: streamSeed(params.seed, SALT_DETAIL),
    octaves: octavesFor(FEATURE.detail, cellSize, 4),
    baseFreq: 1 / FEATURE.detail,
    lacunarity: FBM_DEFAULTS.lacunarity,
    persistence: 0.5,
  };
  const warpOpts = {
    seed: streamSeed(params.seed, SALT_WARP),
    // Scaled with its own wavelength for the same reason as the other layers:
    // a 405 m displacement is a gentle bend at 3.5 km but folds features over
    // on top of each other at 2 km.
    amplitude: s.warp * FEATURE.warpAmplitude * (warpLen / FEATURE.warp),
    freq: 1 / warpLen,
    octaves: 3,
  };

  // ---- pass 1: warped continental field ------------------------------------
  const raw = new Float32Array(n);
  const warpX = new Float32Array(n);
  const warpZ = new Float32Array(n);
  const warped = { x: 0, y: 0 };
  const reportEvery = Math.max(1, size >> 4);

  for (let j = 0; j < size; j++) {
    const z = j * cellSize;
    for (let i = 0; i < size; i++) {
      const x = i * cellSize;
      domainWarp(x, z, warpOpts, warped);
      const k = j * size + i;
      warpX[k] = warped.x;
      warpZ[k] = warped.y;
      raw[k] = fbm2D(warped.x, warped.y, contOpts);
    }
    if (onProgress && j % reportEvery === 0) onProgress((j / size) * 0.6);
  }

  const { mid, halfSpan } = normalizationOf(raw);

  // ---- pass 2: height profile, ridges, detail ------------------------------
  const borderRamp = 0.02 + s.borderFalloff * 0.23;
  const relief = s.reliefHeight;
  const detailAmp = s.roughness * relief * 0.02;
  /**
   * The continental form is deliberately GENTLE. Its job is to say where land is,
   * not to make mountains — all the steep terrain comes from the gated ridge
   * layer below. Letting the landmass itself climb to `reliefHeight` produces a
   * map where nearly every land cell is too steep to walk on, because on a 4 km
   * map the continental wavelength is only ~2.5 km wide.
   */
  const plainAmp = relief * 0.3 * contAmpScale;
  const ridgeAmp = s.mountainous * relief * ridgeAmpScale;

  const waterLine = s.waterLine;
  const landSpan = FIELD_MAX - waterLine;
  const deepSpan = waterLine - FIELD_MIN;

  for (let j = 0; j < size; j++) {
    const z = j * cellSize;
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      const x = i * cellSize;

      // 1. normalized continental value, clamped with a little headroom so the
      //    clipped tails still read as "very high" / "very deep".
      let c = (raw[k]! - mid) / halfSpan;
      if (c < FIELD_MIN) c = FIELD_MIN;
      else if (c > FIELD_MAX) c = FIELD_MAX;

      // 2. border frame: blend all the way to the field floor, which is below
      //    every possible waterline, so the map edge is always open ocean.
      const mask = smoothRamp(0, borderRamp, edgeDistance01(x, z, extent));
      c = c * mask + (1 - mask) * FIELD_MIN;

      // 3. height profile. `landT` is how far inland from the waterline we are,
      //    on 0..1 — so the shape of the land does not change when the waterline
      //    moves, only how much of it is above water.
      let h: number;
      let landT = 0;
      if (c > waterLine) {
        landT = landSpan > 0 ? (c - waterLine) / landSpan : 0;
        // Quadratic: the coast stays nearly level and walkable, the interior rises.
        h = plainAmp * landT * landT;
      } else {
        const t = deepSpan > 0 ? (waterLine - c) / deepSpan : 0;
        h = -OCEAN_DEPTH * t;
      }

      // 4. mountain ranges. Gated WELL inland so ranges never run into the surf —
      //    a coastline made of cliffs leaves nowhere to land.
      if (ridgeAmp > 0 && landT > 0.2) {
        const gate = smoothRamp(0.2, 0.7, landT);
        h += ridgeAmp * gate * ridgedMultifractal2D(warpX[k]!, warpZ[k]!, ridgeOpts);
      }

      // 5. Surface detail — faded out at the waterline from BOTH sides.
      //
      //    Detail is texture, not a landmass definition. Applied at full strength
      //    it floods the coast: the continental profile is only a few metres high
      //    near the waterline, so ±detail sinks half of the coastal band and the
      //    land fraction collapses (6 % instead of ~33 % on a small map). Fading
      //    it in over the first few metres of elevation leaves the coastline
      //    decided purely by the continental field, where it belongs.
      if (detailAmp > 0) {
        const damp =
          h > 0
            ? smoothRamp(0, detailAmp * 3, h)
            : smoothRamp(-120, -detailAmp * 3, h) * 0.35 + 0.05;
        if (damp > 0) h += fbm2D(x, z, detailOpts) * detailAmp * damp;
      }

      data[k] = h;
    }
    if (onProgress && j % reportEvery === 0) onProgress(0.6 + (j / size) * 0.4);
  }

  if (onProgress) onProgress(1);
  return field;
}
