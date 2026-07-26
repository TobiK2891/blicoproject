/**
 * Deterministic 2-D noise primitives for terrain generation. Pure and
 * framework-free; only integer-bitwise mixing plus `+ - * /`.
 *
 * Two noise bases, deliberately:
 *  - `gradientNoise2D` — Perlin-style gradient noise with a quintic fade. C²
 *    continuous, so derived normals and erosion gradients stay smooth. This is
 *    the base for elevation.
 *  - `valueNoise2D` — cheaper smoothstep value noise. Fine for masks, humidity
 *    and per-instance jitter where grid artifacts do not show.
 *
 * The predecessor project used value noise for elevation, and its own ADR 0013
 * recorded the axis-aligned streaking that caused. Gradient noise fixes it at
 * the source. See ADR 0013 here for the generator pipeline as a whole.
 */

/** Hash an integer 2-D lattice cell + seed to a 32-bit unsigned integer. */
function hash2i(ix: number, iy: number, seed: number): number {
  let a = (Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x85ebca6b) ^ (seed | 0)) >>> 0;
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
}

/** Hash a lattice cell + seed to a uniform value in [0, 1). */
export function hash2(ix: number, iy: number, seed: number): number {
  return hash2i(ix, iy, seed) / 4294967296;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function quintic(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Smooth 2-D value noise in [0, 1). `x`/`y` are in lattice units — multiply
 * world coordinates by a frequency before calling.
 */
export function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smoothstep(x - ix);
  const fy = smoothstep(y - iy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  const ab = a + (b - a) * fx;
  const cd = c + (d - c) * fx;
  return ab + (cd - ab) * fy;
}

// Eight unit gradients (4 axis-aligned, 4 diagonal). Normalizing the diagonals
// keeps the noise isotropic — unnormalized ±1/±1 gradients make diagonal
// features measurably stronger, which reads as a visible plaid pattern.
const D = 0.7071067811865476; // 1 / sqrt(2)
const GRAD_X = [1, -1, 0, 0, D, -D, D, -D];
const GRAD_Y = [0, 0, 1, -1, D, D, -D, -D];

/** Perlin-style gradient noise in roughly [-1, 1]. Lattice units, C² continuous. */
export function gradientNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = quintic(fx);
  const v = quintic(fy);

  const dot = (cx: number, cy: number): number => {
    const g = hash2i(cx, cy, seed) & 7;
    return GRAD_X[g]! * (x - cx) + GRAD_Y[g]! * (y - cy);
  };

  const n00 = dot(ix, iy);
  const n10 = dot(ix + 1, iy);
  const n01 = dot(ix, iy + 1);
  const n11 = dot(ix + 1, iy + 1);
  const a = n00 + (n10 - n00) * u;
  const b = n01 + (n11 - n01) * u;
  // The ×1.4 restores roughly unit range; raw 2-D Perlin peaks near 1/sqrt(2).
  return (a + (b - a) * v) * 1.4;
}

export interface FbmOpts {
  seed: number;
  /** Number of octaves (>= 1). */
  octaves: number;
  /** Lattice cells per unit at octave 0. */
  baseFreq: number;
  /** Frequency multiplier per octave. */
  lacunarity: number;
  /** Amplitude multiplier per octave (0..1). */
  persistence: number;
}

export const FBM_DEFAULTS = {
  octaves: 6,
  lacunarity: 2,
  persistence: 0.5,
} as const;

/**
 * Fractal Brownian motion over gradient noise, normalized to roughly [-1, 1].
 * Each octave gets its own derived seed so octaves do not correlate.
 */
export function fbm2D(x: number, y: number, o: FbmOpts): number {
  let freq = o.baseFreq;
  let amp = 1;
  let sum = 0;
  let norm = 0;
  const octaves = Math.max(1, Math.floor(o.octaves));
  for (let k = 0; k < octaves; k++) {
    sum += gradientNoise2D(x * freq, y * freq, (o.seed + k * 0x9e3779b1) >>> 0) * amp;
    norm += amp;
    amp *= o.persistence;
    freq *= o.lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Same as `fbm2D` but over value noise and normalized to [0, 1]. Cheaper. */
export function fbmValue2D(x: number, y: number, o: FbmOpts): number {
  let freq = o.baseFreq;
  let amp = 1;
  let sum = 0;
  let norm = 0;
  const octaves = Math.max(1, Math.floor(o.octaves));
  for (let k = 0; k < octaves; k++) {
    sum += valueNoise2D(x * freq, y * freq, (o.seed + k * 0x9e3779b1) >>> 0) * amp;
    norm += amp;
    amp *= o.persistence;
    freq *= o.lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

export interface RidgedOpts extends FbmOpts {
  /**
   * Sharpens the ridge crests. 1 leaves the plain absolute-value fold; higher
   * values narrow the crests into distinct aretes. Implemented by repeated
   * multiplication, never `Math.pow` (which is not bit-identical across engines).
   */
  sharpness?: number;
  /**
   * How strongly a high previous octave amplifies the next one (0..1). This is
   * what turns a stack of folded octaves into connected mountain RANGES rather
   * than isolated bumps.
   */
  gain?: number;
}

export const RIDGED_DEFAULTS = {
  octaves: 6,
  lacunarity: 2,
  persistence: 0.5,
  sharpness: 2,
  gain: 0.85,
} as const;

/**
 * Ridged multifractal in [0, 1]: each octave is folded to `1 - |n|` so zero
 * crossings become sharp crests, then weighted by the running value of the
 * previous octaves. Produces ridgelines and connected ranges — the shape that
 * makes mountains read as mountains rather than as lumpy noise.
 */
export function ridgedMultifractal2D(x: number, y: number, o: RidgedOpts): number {
  const sharpness = Math.max(1, Math.floor(o.sharpness ?? RIDGED_DEFAULTS.sharpness));
  const gain = o.gain ?? RIDGED_DEFAULTS.gain;
  const octaves = Math.max(1, Math.floor(o.octaves));
  let freq = o.baseFreq;
  let amp = 1;
  let sum = 0;
  let norm = 0;
  let weight = 1;
  for (let k = 0; k < octaves; k++) {
    const n = gradientNoise2D(x * freq, y * freq, (o.seed + k * 0x9e3779b1) >>> 0);
    let ridge = 1 - (n < 0 ? -n : n);
    if (ridge < 0) ridge = 0;
    else if (ridge > 1) ridge = 1;
    // Integer-exponent sharpening via repeated multiplication (no Math.pow).
    let sharp = ridge;
    for (let s = 1; s < sharpness; s++) sharp *= ridge;
    // Previous octaves gate this one: low ground stays low, crests keep building.
    const contrib = sharp * weight;
    weight = gain * contrib + (1 - gain);
    if (weight > 1) weight = 1;
    else if (weight < 0) weight = 0;
    sum += contrib * amp;
    norm += amp;
    amp *= o.persistence;
    freq *= o.lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}

export interface WarpOpts {
  seed: number;
  /** Displacement amplitude in the SAME units as the sampled coordinates. */
  amplitude: number;
  /** Lattice cells per unit for the displacement field. */
  freq: number;
  octaves?: number;
}

/**
 * Domain warping: offset the sample position by a second noise field before
 * evaluating the first. This is the cheapest, highest-impact trick against the
 * "cloudy fBm" look — it bends features into curved valleys and folded ridges
 * instead of blobs. Writes into `out` to stay allocation-free in hot loops.
 */
export function domainWarp(x: number, y: number, o: WarpOpts, out: { x: number; y: number }): void {
  if (o.amplitude === 0) {
    out.x = x;
    out.y = y;
    return;
  }
  const octaves = o.octaves ?? 3;
  const ox = fbm2D(x, y, {
    seed: o.seed,
    octaves,
    baseFreq: o.freq,
    lacunarity: FBM_DEFAULTS.lacunarity,
    persistence: FBM_DEFAULTS.persistence,
  });
  const oy = fbm2D(x, y, {
    seed: (o.seed ^ 0x5bd1e995) >>> 0,
    octaves,
    baseFreq: o.freq,
    lacunarity: FBM_DEFAULTS.lacunarity,
    persistence: FBM_DEFAULTS.persistence,
  });
  out.x = x + ox * o.amplitude;
  out.y = y + oy * o.amplitude;
}

/** Clamped linear remap of `v` from [inLo, inHi] to [0, 1]. */
export function normalize01(v: number, inLo: number, inHi: number): number {
  const span = inHi - inLo;
  if (span === 0) return 0;
  const t = (v - inLo) / span;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** Smooth clamped remap of `v` from [e0, e1] to [0, 1]. */
export function smoothRamp(e0: number, e1: number, v: number): number {
  const span = e1 - e0;
  if (span === 0) return v < e0 ? 0 : 1;
  let t = (v - e0) / span;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}
