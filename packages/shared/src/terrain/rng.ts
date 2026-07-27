/**
 * Deterministic seeded randomness. Pure integer-bitwise mixing (`Math.imul`,
 * `^`, `>>>`, `|0`) so every JS engine produces identical streams — no
 * `Math.random`, no `Date`.
 *
 * Streams are DERIVED, never stored: `streamSeed(seed, SALT_X, a, b)` mixes the
 * master seed with a subsystem salt and up to two indices. That way a pass can
 * be re-run in isolation (a single chunk's tree scatter, one erosion batch)
 * without threading PRNG state through the whole pipeline.
 */

/** Mulberry32: integer seed in, a `() => number` in [0, 1) out. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randRange(rng: () => number, lo: number, hi: number): number {
  return lo + (hi - lo) * rng();
}

/** Inclusive on both ends. */
export function randInt(rng: () => number, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/** Golden-ratio step — spreads consecutive indices across the 32-bit space. */
const SEED_STEP = 0x9e3779b1;

/**
 * Derive an independent stream seed from `(seed, salt, a, b)`. Distinct salts
 * or indices give uncorrelated streams; identical inputs always give the same
 * stream.
 */
export function streamSeed(seed: number, salt: number, a = 0, b = 0): number {
  const mixed =
    ((((seed ^ salt) >>> 0) + Math.imul(a + 1, SEED_STEP)) ^ Math.imul(b + 1, 0x85ebca6b)) >>> 0;
  // One extra avalanche round so small index changes scramble the low bits too.
  let h = mixed;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Convenience: a fresh RNG for a derived stream. */
export function streamRng(seed: number, salt: number, a = 0, b = 0): () => number {
  return makeRng(streamSeed(seed, salt, a, b));
}

/** FNV-1a over a string — for turning names/keys into stable seeds. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  }
  return h >>> 0;
}

// Subsystem salts. Each generation pass owns one so that changing, say, the
// erosion droplet count cannot shift the tree scatter.
export const SALT_CONTINENT = 0x1a2b3c4d;
export const SALT_RIDGES = 0x2b3c4d5e;
export const SALT_DETAIL = 0x3c4d5e6f;
export const SALT_WARP = 0x4d5e6f70;
export const SALT_HUMIDITY = 0x5e6f7081;
export const SALT_EROSION = 0x6f708192;
export const SALT_SCATTER = 0x708192a3;
export const SALT_SPAWN = 0x8192a3b4;
export const SALT_MARSH = 0x92a3b4c5;
/**
 * The simulation's own salt, for the saplings a reforestation zone plants.
 *
 * The one entry here that is not a generation pass, and it belongs here anyway: the whole point of the
 * list is that no two streams can collide, and a salt kept somewhere else is a salt nobody checks
 * against these. Mixing runs the same way, so a planting stream is bit-identical on every peer — which
 * it has to be, because both derive it from the bake independently (invariant 4).
 */
export const SALT_PLANTING = 0xa3b4c5d6;
