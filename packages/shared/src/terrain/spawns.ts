/**
 * Player start positions, proposed by the generator and scored so the author can
 * see WHY one is better than another.
 *
 * The landscape is deliberately asymmetric — that is the whole point of running
 * erosion (ADR 0007). Fairness therefore is not enforced geometrically; it is
 * made VISIBLE. Every spawn reports how much buildable land, forest and rock it
 * has in reach and how far it is from water, so an outlier is obvious and can be
 * moved or rerolled.
 *
 * Scoring uses summed-area tables: building them is O(cells) once, and each
 * candidate is then four array reads instead of a disc scan. That is what keeps
 * re-scoring interactive while a spawn is being dragged on a 1025² map.
 */

import { Biome } from "./biome";
import type { BiomeField } from "./biome";
import type { Heightfield } from "./field";
import type { NavField } from "./nav";
import type { SpawnParams } from "./params";

export interface SpawnScore {
  /** 0..1 — fraction of the evaluated window that is flat enough to build on. */
  buildable: number;
  /** 0..1 — forest cover in reach, saturating at a comfortable supply. */
  forest: number;
  /** 0..1 — exposed rock in reach, saturating likewise. */
  rock: number;
  /** 0..1 — water access; peaks for coastal or riverside, falls off inland. */
  water: number;
  /** 0..1 — weighted total. */
  total: number;
}

export interface Spawn {
  x: number;
  z: number;
  score: SpawnScore;
}

export type SpawnIssueCode =
  | "underwater"
  | "too-steep"
  | "off-main-landmass"
  | "too-close"
  | "no-buildable-land";

export interface SpawnIssue {
  code: SpawnIssueCode;
  /** Index of the other spawn involved, for "too-close". */
  other?: number;
}

export interface SpawnAnalysis {
  spawns: Spawn[];
  /**
   * Separation actually achieved, in metres. Lower than `params.minSeparation`
   * means the map could not hold the requested spacing and it was relaxed —
   * worth surfacing rather than silently accepting.
   */
  separationUsed: number;
  /** True when fewer spawns than requested could be placed at all. */
  incomplete: boolean;
}

/** Weights of the four score components. Buildable land dominates: without it nothing else matters. */
const WEIGHTS = { buildable: 0.45, forest: 0.2, rock: 0.15, water: 0.2 } as const;

/** Fraction of the window that counts as a full supply of forest / rock. */
const FOREST_SATURATION = 0.28;
const ROCK_SATURATION = 0.12;

/** Water cover fraction that reads as ideal access; more than this is a swamp. */
const WATER_IDEAL = 0.1;

/** Minimum buildable share for a position to be considered at all. */
const CANDIDATE_MIN_BUILDABLE = 0.08;

/** Summed-area table over a 0/1 mask. `(size + 1)²`, so queries need no bounds logic. */
function buildSat(mask: Uint8Array, size: number): Int32Array {
  const w = size + 1;
  const sat = new Int32Array(w * w);
  for (let j = 0; j < size; j++) {
    let rowSum = 0;
    for (let i = 0; i < size; i++) {
      rowSum += mask[j * size + i]!;
      sat[(j + 1) * w + (i + 1)] = sat[j * w + (i + 1)]! + rowSum;
    }
  }
  return sat;
}

/** Inclusive box sum over cell coordinates, clamped to the field. */
function satSum(
  sat: Int32Array,
  size: number,
  i0: number,
  j0: number,
  i1: number,
  j1: number,
): number {
  const w = size + 1;
  const a0 = i0 < 0 ? 0 : i0;
  const b0 = j0 < 0 ? 0 : j0;
  const a1 = i1 > size - 1 ? size - 1 : i1;
  const b1 = j1 > size - 1 ? size - 1 : j1;
  if (a1 < a0 || b1 < b0) return 0;
  return (
    sat[(b1 + 1) * w + (a1 + 1)]! -
    sat[b0 * w + (a1 + 1)]! -
    sat[(b1 + 1) * w + a0]! +
    sat[b0 * w + a0]!
  );
}

/**
 * Everything the spawn scorer needs. Bundled so a drag can re-score without
 * rebuilding the tables on every mouse move.
 */
export interface SpawnContext {
  field: Heightfield;
  biomeField: BiomeField;
  nav: NavField;
  isWater: Uint8Array;
  buildableSat: Int32Array;
  forestSat: Int32Array;
  rockSat: Int32Array;
  waterSat: Int32Array;
}

export function buildSpawnContext(
  field: Heightfield,
  biomeField: BiomeField,
  nav: NavField,
  isWater: Uint8Array,
  params: SpawnParams,
): SpawnContext {
  const { size } = field;
  const n = size * size;
  const buildable = new Uint8Array(n);
  const forest = new Uint8Array(n);
  const rock = new Uint8Array(n);
  const water = new Uint8Array(n);

  for (let k = 0; k < n; k++) {
    if (nav.walkable[k] === 1 && biomeField.slope[k]! <= params.buildableSlope) buildable[k] = 1;
    const b = biomeField.biome[k]!;
    if (b === Biome.Forest) forest[k] = 1;
    else if (b === Biome.Rock) rock[k] = 1;
    if (isWater[k] === 1) water[k] = 1;
  }

  return {
    field,
    biomeField,
    nav,
    isWater,
    buildableSat: buildSat(buildable, size),
    forestSat: buildSat(forest, size),
    rockSat: buildSat(rock, size),
    waterSat: buildSat(water, size),
  };
}

function saturate(v: number, at: number): number {
  const t = v / at;
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** Score a world position. Cheap enough to call on every frame of a drag. */
export function scoreAt(ctx: SpawnContext, params: SpawnParams, x: number, z: number): SpawnScore {
  const { size, cellSize } = ctx.field;
  const r = Math.round(params.evaluationRadius / cellSize);
  const ci = Math.round(x / cellSize);
  const cj = Math.round(z / cellSize);
  const i0 = ci - r;
  const j0 = cj - r;
  const i1 = ci + r;
  const j1 = cj + r;

  // Window area clamped the same way the sums are, so ratios stay in 0..1 even
  // for a spawn near the map edge.
  const a0 = i0 < 0 ? 0 : i0;
  const b0 = j0 < 0 ? 0 : j0;
  const a1 = i1 > size - 1 ? size - 1 : i1;
  const b1 = j1 > size - 1 ? size - 1 : j1;
  const area = (a1 - a0 + 1) * (b1 - b0 + 1);
  if (area <= 0) {
    return { buildable: 0, forest: 0, rock: 0, water: 0, total: 0 };
  }

  const buildable = satSum(ctx.buildableSat, size, i0, j0, i1, j1) / area;
  const forest = saturate(satSum(ctx.forestSat, size, i0, j0, i1, j1) / area, FOREST_SATURATION);
  const rock = saturate(satSum(ctx.rockSat, size, i0, j0, i1, j1) / area, ROCK_SATURATION);
  const waterFrac = satSum(ctx.waterSat, size, i0, j0, i1, j1) / area;
  // Peaks at WATER_IDEAL and falls off on both sides: no water is bad, all water
  // is worse.
  const water =
    waterFrac <= WATER_IDEAL
      ? waterFrac / WATER_IDEAL
      : 1 - saturate(waterFrac - WATER_IDEAL, 1 - WATER_IDEAL);

  const total =
    buildable * WEIGHTS.buildable +
    forest * WEIGHTS.forest +
    rock * WEIGHTS.rock +
    water * WEIGHTS.water;

  return { buildable, forest, rock, water, total };
}

/** Reasons a position is unusable as a start, in the order a user cares about. */
export function validateSpawn(
  ctx: SpawnContext,
  params: SpawnParams,
  x: number,
  z: number,
  others: Spawn[],
  selfIndex = -1,
): SpawnIssue[] {
  const { size, cellSize, data } = ctx.field;
  const issues: SpawnIssue[] = [];
  const ci = Math.round(x / cellSize);
  const cj = Math.round(z / cellSize);
  if (ci < 0 || cj < 0 || ci >= size || cj >= size) {
    issues.push({ code: "underwater" });
    return issues;
  }
  const k = cj * size + ci;
  if (data[k]! <= 0 || ctx.isWater[k] === 1) issues.push({ code: "underwater" });
  else if (ctx.biomeField.slope[k]! > params.buildableSlope) issues.push({ code: "too-steep" });
  else if (ctx.nav.region[k]! !== ctx.nav.largestRegion) issues.push({ code: "off-main-landmass" });

  const score = scoreAt(ctx, params, x, z);
  if (score.buildable < 0.05) issues.push({ code: "no-buildable-land" });

  for (let o = 0; o < others.length; o++) {
    if (o === selfIndex) continue;
    const other = others[o]!;
    const dx = other.x - x;
    const dz = other.z - z;
    if (Math.sqrt(dx * dx + dz * dz) < params.minSeparation) {
      issues.push({ code: "too-close", other: o });
    }
  }
  return issues;
}

interface Candidate {
  x: number;
  z: number;
  score: SpawnScore;
}

/** Candidate positions on the main landmass, on a coarse stride. */
function collectCandidates(ctx: SpawnContext, params: SpawnParams): Candidate[] {
  const { size, cellSize } = ctx.field;
  // Cap the candidate grid at roughly 64² so the cost is independent of map size.
  const stride = Math.max(2, Math.floor(size / 64));
  const out: Candidate[] = [];
  for (let j = 0; j < size; j += stride) {
    for (let i = 0; i < size; i += stride) {
      const k = j * size + i;
      if (ctx.nav.walkable[k] !== 1) continue;
      if (ctx.nav.region[k]! !== ctx.nav.largestRegion) continue;
      if (ctx.biomeField.slope[k]! > params.buildableSlope) continue;
      const x = i * cellSize;
      const z = j * cellSize;
      const score = scoreAt(ctx, params, x, z);
      // Deliberately permissive: `validateSpawn` and the score readout are what
      // tell the author a start is weak. Rejecting hard here just produces "no
      // spawns found" on a coastal map, which is far less useful than a scored
      // proposal the author can judge.
      if (score.buildable < CANDIDATE_MIN_BUILDABLE) continue;
      out.push({ x, z, score });
    }
  }
  out.sort((a, b) => b.score.total - a.score.total);
  return out;
}

/**
 * Propose `playerCount` spawns: greedily take the best-scoring candidate that
 * still respects the separation, relaxing the separation in 20 % steps only if
 * the map genuinely cannot hold the requested spacing. The separation actually
 * used is reported so the editor can say so instead of pretending.
 */
export function proposeSpawns(ctx: SpawnContext, params: SpawnParams): SpawnAnalysis {
  const candidates = collectCandidates(ctx, params);
  const want = params.playerCount;
  if (candidates.length === 0) {
    return { spawns: [], separationUsed: 0, incomplete: want > 0 };
  }

  let separation = params.minSeparation;
  for (let attempt = 0; attempt < 12; attempt++) {
    const chosen: Candidate[] = [];
    const sep2 = separation * separation;
    for (const c of candidates) {
      let ok = true;
      for (const s of chosen) {
        const dx = s.x - c.x;
        const dz = s.z - c.z;
        if (dx * dx + dz * dz < sep2) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      chosen.push(c);
      if (chosen.length === want) break;
    }
    if (chosen.length === want) {
      return {
        spawns: chosen.map((c) => ({ x: c.x, z: c.z, score: c.score })),
        separationUsed: separation,
        incomplete: false,
      };
    }
    separation *= 0.8;
  }

  // Could not reach the requested count even at 12 relaxation steps: hand back
  // the best distinct candidates we have and flag it.
  const fallback = candidates.slice(0, want);
  return {
    spawns: fallback.map((c) => ({ x: c.x, z: c.z, score: c.score })),
    separationUsed: separation,
    incomplete: fallback.length < want,
  };
}

/**
 * Replace one spawn with the best candidate that keeps its distance from the
 * others AND from the position being replaced — otherwise "reroll" would keep
 * handing back the same spot.
 */
export function rerollSpawn(
  ctx: SpawnContext,
  params: SpawnParams,
  spawns: Spawn[],
  index: number,
): Spawn | null {
  const target = spawns[index];
  if (!target) return null;
  const candidates = collectCandidates(ctx, params);
  const sep2 = params.minSeparation * params.minSeparation;
  // Must land at least half a separation away from where it was.
  const moveAway2 = (params.minSeparation * 0.5) * (params.minSeparation * 0.5);

  for (const c of candidates) {
    const ddx = c.x - target.x;
    const ddz = c.z - target.z;
    if (ddx * ddx + ddz * ddz < moveAway2) continue;
    let ok = true;
    for (let o = 0; o < spawns.length; o++) {
      if (o === index) continue;
      const s = spawns[o]!;
      const dx = s.x - c.x;
      const dz = s.z - c.z;
      if (dx * dx + dz * dz < sep2) {
        ok = false;
        break;
      }
    }
    if (ok) return { x: c.x, z: c.z, score: c.score };
  }
  return null;
}
