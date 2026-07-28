/**
 * Hydrology: rivers, lakes and moisture, all DERIVED from the heightfield.
 *
 * Pipeline:
 *   1. Priority-Flood depression filling (+ε) — after this every land cell has a
 *      strictly downhill path to an outlet, so no river can ever flow uphill or
 *      dead-end in a pit. Depressions that got filled ARE the lakes.
 *   2. D8 flow directions on the filled surface (steepest descent per distance).
 *   3. Flow accumulation via in-degree topological ordering — O(n), no sort.
 *   4. Rivers: cells whose upstream catchment exceeds a threshold, traced from
 *      each head downstream into the sea, a lake, or a confluence.
 *   5. Lakes: connected components of filled-minus-original depth.
 *   6. Moisture: regional humidity noise + proximity to water + upstream flow,
 *      dried out by altitude. This is what separates forest from steppe.
 *
 * NOTHING IS CARVED INTO THE TERRAIN. That is deliberate: this whole module is a
 * pure function of the baked heightfield (ADR 0005), so every peer re-derives an
 * identical river network from an identical bake. If rivers carved the terrain,
 * re-deriving from the carved result would give a different network each time.
 * Rivers render as ribbons in the thalweg the erosion already cut; lake surfaces
 * sit at the fill level, which is above the ground by definition.
 *
 * Determinism: only `+ - * /`, `Math.sqrt`, comparisons and integer arithmetic.
 * Thresholds are rounded to integers so a boundary cell can never flip.
 */

import { chamferDistance } from "./distance";
import { buildSlopeField, type Heightfield } from "./field";
import { fbmValue2D, smoothRamp } from "./noise";
import type { HydrologyParams } from "./params";
import { SALT_HUMIDITY, SALT_MARSH, streamRng, streamSeed } from "./rng";

const SQRT2 = 1.4142135623730951;

// D8 neighbour offsets, clockwise from east. `ND` is the step length in cells.
const NX = [1, 1, 0, -1, -1, -1, 0, 1];
const NY = [0, 1, 1, 1, 0, -1, -1, -1];
const ND = [1, SQRT2, 1, SQRT2, 1, SQRT2, 1, SQRT2];

/** Fill increment per step. Small enough to be invisible, large enough to break ties. */
const FILL_EPSILON = 1e-4;

/**
 * Height in metres at which a river's water surface sits above the FILLED
 * surface.
 *
 * Which surface this is measured from is the whole point, and it took two wrong
 * answers to get right:
 *
 *  1. `filled - 1.5` — buried. A surface below the ground is inside the terrain.
 *  2. `data + 0.4` (raw terrain) — dashed. The raw valley floor undulates, so a
 *     monotone surface has to stay flat while the ground climbs over it, and the
 *     ribbon vanishes wherever it does. Patching that with a running minimum only
 *     moved the problem: the running minimum IS what buried the ribbon.
 *
 * `filled` solves both at once, because the ε-fill guarantees exactly the two
 * properties needed: it is >= the raw terrain everywhere (so the ribbon is never
 * buried) and it decreases strictly along every flow path (so the water cannot
 * appear to run uphill) — with no post-pass at all. Inside a basin it is that
 * basin's water level, which is what a pond in a river's course should be.
 */
export const RIVER_SURFACE_RISE = 1;

/**
 * Catchment size in cells that maps to river density 1 and 0 respectively.
 *
 * Absolute rather than a fraction of the land area, on purpose: the same slider
 * value then means the same CHANNEL SIZE on every map footprint rather than the
 * same channel COUNT, so a 4 km map gets a few brooks and a 16 km one gets river
 * systems. The upper bound is kept modest so even the smallest map still grows
 * some water — at 20 000 cells a small map has no single catchment large enough.
 *
 * What compensates per footprint is `RIVER_DENSITY_BY_SIZE`, which shifts the DEFAULT slider position
 * rather than the meaning of a slider value. Scaling the threshold by the cell count here instead was
 * tried and is wrong twice over: it double-compensates against that table, and it silently redefines
 * what a river IS per map size, which is the property this comment exists to protect.
 */
const RIVER_THRESHOLD_MIN = 60;
const RIVER_THRESHOLD_MAX = 8000;

/**
 * The shortest watercourse worth drawing, in metres of traced channel.
 *
 * The only length rule used to be `points.length < 2`, which admits a river 16 m long: one cell that
 * crossed the catchment threshold and immediately reached the sea, a lake or a confluence. Those stubs
 * are most of the count on a map with any relief — they read as puddles with a current, they each stamp
 * a hole in the forest, and they each cost a ribbon to draw.
 *
 * 300 m is a little under twenty cells at 16 m, so a river has to actually go somewhere. Measured in
 * metres rather than points because a diagonal step covers 22.6 m and an axial one 16, so counting
 * points would make the rule 40 % looser along a diagonal reach.
 */
const RIVER_MIN_LENGTH_M = 300;

/** Regional humidity noise wavelength in metres. */
const HUMIDITY_FEATURE = 5200;

/* ------------------------------------------------------------------ min-heap */

/**
 * Binary min-heap over (float key, int payload). Hand-rolled on parallel typed
 * arrays because Priority-Flood pushes on the order of one entry per cell and an
 * object-per-entry heap allocates a million short-lived objects.
 */
class MinHeap {
  private keys: Float64Array;
  private vals: Int32Array;
  private n = 0;

  constructor(capacity: number) {
    const cap = Math.max(16, capacity);
    this.keys = new Float64Array(cap);
    this.vals = new Int32Array(cap);
  }

  get size(): number {
    return this.n;
  }

  private grow(): void {
    const keys = new Float64Array(this.keys.length * 2);
    keys.set(this.keys);
    const vals = new Int32Array(this.vals.length * 2);
    vals.set(this.vals);
    this.keys = keys;
    this.vals = vals;
  }

  push(key: number, val: number): void {
    if (this.n === this.keys.length) this.grow();
    let i = this.n++;
    this.keys[i] = key;
    this.vals[i] = val;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent]! <= this.keys[i]!) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  /** Pops the minimum and returns its payload; the key is not needed by callers. */
  pop(): number {
    const top = this.vals[0]!;
    this.n--;
    if (this.n > 0) {
      this.keys[0] = this.keys[this.n]!;
      this.vals[0] = this.vals[this.n]!;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.n && this.keys[l]! < this.keys[m]!) m = l;
        if (r < this.n && this.keys[r]! < this.keys[m]!) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const k = this.keys[a]!;
    this.keys[a] = this.keys[b]!;
    this.keys[b] = k;
    const v = this.vals[a]!;
    this.vals[a] = this.vals[b]!;
    this.vals[b] = v;
  }
}

/* ------------------------------------------------------------- depression fill */

export interface FillResult {
  /** Elevation after depression filling; >= the original everywhere. */
  filled: Float32Array;
  /** `filled - original`, i.e. standing water depth. 0 outside depressions. */
  depth: Float32Array;
}

/**
 * Priority-Flood with an ε increment (Barnes et al. 2014). Outlets are the map
 * border and everything at or below sea level (y <= 0).
 */
export function fillDepressions(field: Heightfield): FillResult {
  const { size, data } = field;
  const n = size * size;
  const filled = new Float32Array(data);
  const closed = new Uint8Array(n);
  const heap = new MinHeap(size * 8);

  // Sea cells need no filling — they are already at or below the outlet level.
  for (let k = 0; k < n; k++) {
    if (data[k]! <= 0) closed[k] = 1;
  }
  // Seed: sea cells that touch land (so their land neighbours get processed),
  // plus every land cell on the map border (water runs off the edge).
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      const onBorder = i === 0 || j === 0 || i === size - 1 || j === size - 1;
      if (closed[k] === 1) {
        let touchesLand = false;
        for (let d = 0; d < 8; d++) {
          const ni = i + NX[d]!;
          const nj = j + NY[d]!;
          if (ni < 0 || nj < 0 || ni >= size || nj >= size) continue;
          if (data[nj * size + ni]! > 0) {
            touchesLand = true;
            break;
          }
        }
        if (touchesLand || onBorder) heap.push(filled[k]!, k);
      } else if (onBorder) {
        closed[k] = 1;
        heap.push(filled[k]!, k);
      }
    }
  }

  while (heap.size > 0) {
    const c = heap.pop();
    const ci = c % size;
    const cj = (c - ci) / size;
    const base = filled[c]! + FILL_EPSILON;
    for (let d = 0; d < 8; d++) {
      const ni = ci + NX[d]!;
      const nj = cj + NY[d]!;
      if (ni < 0 || nj < 0 || ni >= size || nj >= size) continue;
      const nk = nj * size + ni;
      if (closed[nk] === 1) continue;
      closed[nk] = 1;
      const own = filled[nk]!;
      filled[nk] = own > base ? own : base;
      heap.push(filled[nk]!, nk);
    }
  }

  const depth = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const d = filled[k]! - data[k]!;
    depth[k] = d > 0 ? d : 0;
  }
  return { filled, depth };
}

/* ------------------------------------------------------- flow direction & area */

/**
 * D8 steepest-descent direction per cell, as an index into NX/NY. `-1` means no
 * downhill neighbour: an outlet, or a sea cell (which never routes).
 */
export function flowDirections(field: Heightfield, filled: Float32Array): Int8Array {
  const { size, data } = field;
  const dir = new Int8Array(size * size).fill(-1);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      if (data[k]! <= 0) continue; // sea does not route
      const h = filled[k]!;
      let best = -1;
      let bestSlope = 0;
      for (let d = 0; d < 8; d++) {
        const ni = i + NX[d]!;
        const nj = j + NY[d]!;
        if (ni < 0 || nj < 0 || ni >= size || nj >= size) continue;
        const drop = h - filled[nj * size + ni]!;
        if (drop <= 0) continue;
        const slope = drop / ND[d]!;
        // Strict `>` keeps the tie-break deterministic: the lowest d wins.
        if (slope > bestSlope) {
          bestSlope = slope;
          best = d;
        }
      }
      dir[k] = best;
    }
  }
  return dir;
}

/** Index of the cell `k` drains into, or -1. */
function downstreamOf(k: number, size: number, dir: Int8Array): number {
  const d = dir[k]!;
  if (d < 0) return -1;
  const i = k % size;
  const j = (k - i) / size;
  const ni = i + NX[d]!;
  const nj = j + NY[d]!;
  if (ni < 0 || nj < 0 || ni >= size || nj >= size) return -1;
  return nj * size + ni;
}

/**
 * Upstream catchment per cell, in cells (each land cell contributes 1). Computed
 * by in-degree peeling rather than by sorting on elevation: O(n) and exact.
 * Values are integers, so the threshold comparison is bit-exact everywhere.
 */
export function flowAccumulation(field: Heightfield, dir: Int8Array): Int32Array {
  const { size, data } = field;
  const n = size * size;
  const acc = new Int32Array(n);
  const indeg = new Uint8Array(n);

  for (let k = 0; k < n; k++) {
    if (data[k]! <= 0) continue;
    acc[k] = 1;
    const d = downstreamOf(k, size, dir);
    if (d >= 0) indeg[d]!++;
  }

  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let k = 0; k < n; k++) {
    if (data[k]! > 0 && indeg[k] === 0) queue[tail++] = k;
  }
  while (head < tail) {
    const c = queue[head++]!;
    const d = downstreamOf(c, size, dir);
    if (d < 0) continue;
    // Discharge LEAVES the land here; sea cells stay at 0 so `acc` means exactly
    // "land cells draining through this cell, inclusive" — which is what the
    // river threshold is expressed in.
    if (data[d]! <= 0) continue;
    acc[d]! += acc[c]!;
    if (--indeg[d]! === 0) queue[tail++] = d;
  }
  return acc;
}

/* ------------------------------------------------------------------ extraction */

export interface RiverPoint {
  x: number;
  z: number;
  /** Water-surface altitude in metres (already dropped below the thalweg). */
  y: number;
  /** Half-width in metres. */
  half: number;
}

export interface River {
  /** Ordered from head (upstream) to mouth (downstream). */
  points: RiverPoint[];
  /** Peak upstream catchment in cells — a cheap "how major is this river". */
  maxCatchment: number;
}

export interface Lake {
  /** Flat water-surface altitude in metres. */
  level: number;
  /** Cell indices belonging to this lake. */
  cells: Int32Array;
  /** Cell-space bounds, inclusive. */
  minI: number;
  minJ: number;
  maxI: number;
  maxJ: number;
  /** Deepest point in metres. */
  maxDepth: number;
}

/** Absolute catchment threshold in cells for the given density slider. */
export function riverThresholdCells(density: number): number {
  const q = 1 - (density < 0 ? 0 : density > 1 ? 1 : density);
  return Math.round(RIVER_THRESHOLD_MIN + (RIVER_THRESHOLD_MAX - RIVER_THRESHOLD_MIN) * q * q);
}

/**
 * Length of a traced polyline in metres.
 *
 * `sqrt` and not `Math.hypot`: the generator is exempt from the simulation's arithmetic rule, but this
 * runs again inside `analyseBake` on every peer, and `hypot` is not bit-specified across engines.
 */
function tracedLength(points: readonly RiverPoint[]): number {
  let total = 0;
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1]!;
    const b = points[k]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    total += Math.sqrt(dx * dx + dz * dz);
  }
  return total;
}

/** Half-width in metres for a given catchment, growing sub-linearly with area. */
function halfWidthFor(catchment: number, threshold: number, p: HydrologyParams): number {
  // sqrt of the area ratio: doubling a river's catchment widens it by ~1.4×,
  // which matches how real channels scale.
  const ratio = catchment / threshold;
  const grow = 1 + (Math.sqrt(ratio) - 1) * p.riverWidthGrowth;
  return (p.riverBaseWidth * (grow > 1 ? grow : 1)) / 2;
}

/**
 * Trace the river network. Each head (a river cell with no river cell upstream)
 * is followed downstream until it reaches the sea, a lake, or a cell an earlier
 * trace already claimed — which is exactly a confluence.
 */
export function extractRivers(
  field: Heightfield,
  filled: Float32Array,
  dir: Int8Array,
  acc: Int32Array,
  lakeCellOf: Int32Array,
  p: HydrologyParams,
): River[] {
  const { size, cellSize, data } = field;
  const n = size * size;
  const threshold = riverThresholdCells(p.riverDensity);

  const isRiver = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (data[k]! > 0 && acc[k]! >= threshold && lakeCellOf[k]! < 0) isRiver[k] = 1;
  }

  // A head is a river cell that no other river cell drains into.
  const hasRiverUpstream = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (isRiver[k] !== 1) continue;
    const d = downstreamOf(k, size, dir);
    if (d >= 0 && isRiver[d] === 1) hasRiverUpstream[d] = 1;
  }

  const claimed = new Uint8Array(n);
  const rivers: River[] = [];

  for (let head = 0; head < n; head++) {
    if (isRiver[head] !== 1 || hasRiverUpstream[head] === 1 || claimed[head] === 1) continue;

    const points: RiverPoint[] = [];
    let maxCatchment = 0;
    let k = head;
    // The guard bounds a pathological cycle; ε-filling makes one impossible.
    for (let step = 0; step < n; step++) {
      const i = k % size;
      const j = (k - i) / size;
      const catchment = acc[k]!;
      if (catchment > maxCatchment) maxCatchment = catchment;
      points.push({
        x: i * cellSize,
        z: j * cellSize,
        y: filled[k]! + RIVER_SURFACE_RISE,
        half: halfWidthFor(catchment, threshold, p),
      });
      claimed[k] = 1;

      const d = downstreamOf(k, size, dir);
      if (d < 0) break;
      if (data[d]! <= 0) {
        // Reached the sea: carry one sample past the shoreline so the ribbon
        // visibly meets the ocean instead of stopping a cell short.
        const di = d % size;
        const dj = (d - di) / size;
        points.push({
          x: di * cellSize,
          z: dj * cellSize,
          y: 0,
          half: halfWidthFor(catchment, threshold, p),
        });
        break;
      }
      if (lakeCellOf[d]! >= 0) break; // flows into a lake
      if (claimed[d] === 1) {
        // Confluence: include the junction cell so the ribbons visually meet.
        const di = d % size;
        const dj = (d - di) / size;
        points.push({
          x: di * cellSize,
          z: dj * cellSize,
          y: filled[d]! + RIVER_SURFACE_RISE,
          half: halfWidthFor(acc[d]!, threshold, p),
        });
        break;
      }
      k = d;
    }

    if (points.length < 2) continue;
    if (tracedLength(points) < RIVER_MIN_LENGTH_M) continue;

    // No monotonicity post-pass: `filled` already decreases along every flow path
    // by construction. A running minimum here is what produced the dashed ribbons,
    // because it flattened the surface while the ground rose over it.
    rivers.push({ points, maxCatchment });
  }

  return rivers;
}

/**
 * Connected components of standing water above sea level. Returns the lakes plus
 * a per-cell lake index (-1 where there is none) — the index is needed by river
 * tracing, so lakes must be extracted first.
 */
export function extractLakes(
  field: Heightfield,
  filled: Float32Array,
  depth: Float32Array,
  p: HydrologyParams,
): { lakes: Lake[]; lakeCellOf: Int32Array } {
  // `filled > 0` already excludes the sea, so the raw elevation is not needed here.
  const { size } = field;
  const n = size * size;
  const lakeCellOf = new Int32Array(n).fill(-1);
  const seen = new Uint8Array(n);
  const lakes: Lake[] = [];
  const queue = new Int32Array(n);
  // Any measurable fill counts as part of the basin; the SIZE and DEPTH filters
  // below decide whether the basin is a lake or just an erosion pit.
  const wet = FILL_EPSILON * 4;

  for (let start = 0; start < n; start++) {
    if (seen[start] === 1) continue;
    if (depth[start]! <= wet || filled[start]! <= 0) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    const cells: number[] = [];
    let level = -Infinity;
    let maxDepth = 0;
    let minI = size;
    let minJ = size;
    let maxI = -1;
    let maxJ = -1;

    while (head < tail) {
      const c = queue[head++]!;
      cells.push(c);
      const ci = c % size;
      const cj = (c - ci) / size;
      if (ci < minI) minI = ci;
      if (cj < minJ) minJ = cj;
      if (ci > maxI) maxI = ci;
      if (cj > maxJ) maxJ = cj;
      if (filled[c]! > level) level = filled[c]!;
      if (depth[c]! > maxDepth) maxDepth = depth[c]!;

      for (let d = 0; d < 8; d++) {
        const ni = ci + NX[d]!;
        const nj = cj + NY[d]!;
        if (ni < 0 || nj < 0 || ni >= size || nj >= size) continue;
        const nk = nj * size + ni;
        if (seen[nk] === 1) continue;
        // Stop at dry ground and where the basin meets the sea.
        if (depth[nk]! <= wet || filled[nk]! <= 0) continue;
        seen[nk] = 1;
        queue[tail++] = nk;
      }
    }

    if (cells.length < p.minLakeCells || maxDepth < p.minLakeDepth) continue;

    const idx = lakes.length;
    const arr = Int32Array.from(cells);
    for (let c = 0; c < arr.length; c++) lakeCellOf[arr[c]!] = idx;
    lakes.push({ level, cells: arr, minI, minJ, maxI, maxJ, maxDepth });
  }

  return { lakes, lakeCellOf };
}

/* ---------------------------------------------------------------------- marsh */

/**
 * Wetlands, as a per-cell mask.
 *
 * A marsh is a FLOODPLAIN: the band of land beside a river or a lake that lies
 * within flood height of that body's water surface, on ground flat enough to hold
 * standing water. Nothing else produces one, so a marsh is always visibly attached
 * to visible water.
 *
 * Two earlier attempts were wrong, in instructive ways:
 *
 *  1. A moisture threshold, which never fired once — a land cell's moisture cannot
 *     exceed about 0.60 (proximity 0.45 + regional ~0.18 + a negligible upstream
 *     term), so a threshold of 0.82 was unreachable. The deeper mistake was
 *     conceptual: "wet" is not what makes a marsh. Poor DRAINAGE is.
 *
 *  2. Adding shallow filled basins as a second source — every pit the fill raised
 *     but that was too small to be a lake. Physically defensible, visually wrong:
 *     those pits are scattered across the whole map and hold no water you can see,
 *     so the marshes reading off them looked sprinkled at random rather than like
 *     wetland. Removed.
 *
 * Which bodies qualify is a seeded per-body choice (`marshChance`), because not
 * every river has a floodplain. The terrain then decides where along that body a
 * marsh actually fits, which is why they settle onto the low-gradient reaches by
 * themselves.
 *
 * Deterministic: seeds are visited in row-major order and the frontier is FIFO.
 */
export function buildMarshMask(
  field: Heightfield,
  slope: Float32Array,
  rivers: readonly River[],
  lakes: readonly Lake[],
  lakeCellOf: Int32Array,
  seed: number,
  p: HydrologyParams,
): Uint8Array {
  const { size, cellSize, data } = field;
  const n = size * size;
  const mask = new Uint8Array(n);
  const reachCells = Math.max(1, Math.round(p.marshReach / cellSize));

  // Frontier entries are (cell, water surface, steps remaining). Parallel arrays
  // rather than objects: the frontier can hold thousands of cells.
  const queueCell = new Int32Array(n);
  const queueSurface = new Float32Array(n);
  const queueSteps = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const seen = new Uint8Array(n);

  const push = (cell: number, surface: number, steps: number): void => {
    if (tail >= n) return; // cannot happen: each cell is pushed at most once
    queueCell[tail] = cell;
    queueSurface[tail] = surface;
    queueSteps[tail] = steps;
    tail++;
  };

  // ---- seed from the selected water bodies ----
  for (let r = 0; r < rivers.length; r++) {
    if (streamRng(seed, SALT_MARSH, r, 0)() >= p.marshChance) continue;
    for (const point of rivers[r]!.points) {
      const i = Math.round(point.x / cellSize);
      const j = Math.round(point.z / cellSize);
      if (i < 0 || j < 0 || i >= size || j >= size) continue;
      const cell = j * size + i;
      if (seen[cell] === 1) continue;
      seen[cell] = 1;
      push(cell, point.y, reachCells);
    }
  }
  for (let l = 0; l < lakes.length; l++) {
    if (streamRng(seed, SALT_MARSH, l, 1)() >= p.marshChance) continue;
    const lake = lakes[l]!;
    for (const cell of lake.cells) {
      if (seen[cell] === 1) continue;
      seen[cell] = 1;
      push(cell, lake.level, reachCells);
    }
  }

  // ---- grow outward from the water ----
  while (head < tail) {
    const cell = queueCell[head]!;
    const surface = queueSurface[head]!;
    const steps = queueSteps[head]!;
    head++;
    if (steps <= 0) continue;

    const ci = cell % size;
    const cj = (cell - ci) / size;
    for (let d = 0; d < 8; d++) {
      const ni = ci + NX[d]!;
      const nj = cj + NY[d]!;
      if (ni < 0 || nj < 0 || ni >= size || nj >= size) continue;
      const nk = nj * size + ni;
      if (seen[nk] === 1) continue;
      seen[nk] = 1;
      // Land only, at the water's level, on ground that drains poorly.
      if (data[nk]! <= 0) continue;
      if (data[nk]! > surface + p.marshFloodRise) continue;
      if (slope[nk]! > p.marshMaxSlope) continue;
      mask[nk] = 1;
      push(nk, surface, steps - 1);
    }
  }

  // Water bodies themselves are water, not marsh.
  for (let k = 0; k < n; k++) {
    if (data[k]! <= 0 || lakeCellOf[k]! >= 0) mask[k] = 0;
  }
  return mask;
}

/* -------------------------------------------------------------------- moisture */

/**
 * Moisture in [0, 1] per cell. Three additive sources — regional humidity,
 * proximity to open water, and upstream flow — then dried out by altitude.
 *
 * The upstream term uses the rational saturation `a / (a + k)` rather than a
 * logarithm: `Math.log` is not bit-identical across JS engines, and this module
 * must re-derive identically on every peer.
 */
export function moistureField(
  field: Heightfield,
  seed: number,
  acc: Int32Array,
  isWater: Uint8Array,
  p: HydrologyParams,
  maxLandHeight: number,
): Float32Array {
  const { size, cellSize, data } = field;
  const n = size * size;
  const out = new Float32Array(n);
  const dist = chamferDistance(size, isWater);
  const reachCells = p.moistureReach / cellSize;
  const humiditySeed = streamSeed(seed, SALT_HUMIDITY);
  const humidityOpts = {
    seed: humiditySeed,
    octaves: 3,
    baseFreq: 1 / HUMIDITY_FEATURE,
    lacunarity: 2,
    persistence: 0.5,
  };
  const dryTop = maxLandHeight > 1 ? maxLandHeight : 1;
  const ACC_HALF = 400; // catchment at which the upstream term reaches 0.5

  for (let j = 0; j < size; j++) {
    const z = j * cellSize;
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      if (data[k]! <= 0) {
        out[k] = 1;
        continue;
      }
      const regional = fbmValue2D(i * cellSize, z, humidityOpts);
      const proximity = 1 - smoothRamp(0, reachCells, dist[k]!);
      const a = acc[k]!;
      const upstream = a / (a + ACC_HALF);
      let m = 0.35 * regional + 0.45 * proximity + 0.2 * upstream;
      const dry = 1 - p.altitudeDrying * smoothRamp(0, dryTop, data[k]!);
      m *= dry;
      out[k] = m < 0 ? 0 : m > 1 ? 1 : m;
    }
  }
  return out;
}

/* ---------------------------------------------------------------------- driver */

export interface HydrologyResult {
  filled: Float32Array;
  depth: Float32Array;
  dir: Int8Array;
  acc: Int32Array;
  rivers: River[];
  lakes: Lake[];
  lakeCellOf: Int32Array;
  /** 1 where the cell is sea, lake or river channel. */
  isWater: Uint8Array;
  /**
   * 1 where vegetation must not grow: the channel plus one cell of bank either side.
   *
   * Wider than `isWater` on purpose, and the extra cell is arithmetic rather than taste. Tree density
   * is a per-vertex byte field sampled BILINEARLY, so a point half a cell from a zeroed vertex still
   * reads half of its neighbour's density — zeroing only the channel's own vertices left roughly a
   * one-in-three chance of a tree in open water at every slot along the bank. Both vertices bracketing
   * a position have to be zero for the sample to be, so the mask has to reach one cell past the water.
   *
   * Separate from `isWater` rather than folded into it, because `isWater` also decides the biome, the
   * moisture field and what blocks movement: marking a bank as water would paint the terrain blue and
   * wall off a 46 m corridor along every river.
   */
  noVegetation: Uint8Array;
  /** 1 where the cell is a wetland — see `buildMarshMask`. */
  isMarsh: Uint8Array;
  moisture: Float32Array;
  /**
   * Per-vertex slope (rise/run). Computed here because the marsh mask needs it,
   * and passed on to the biome pass so it is not built twice.
   */
  slope: Float32Array;
  /** Highest land elevation, needed by biome thresholds and the editor readout. */
  maxLandHeight: number;
}

export interface HydrologyProgress {
  (stage: "fill" | "flow" | "extract" | "moisture", fraction: number): void;
}

/**
 * Set every vertex whose position lies within `radius` metres of (x, z).
 *
 * A disc and not the enclosing square: a square stamp along a diagonal reach of river would mark
 * √2 times too much ground, and the corners of it are what would have shown as a squared-off clearing.
 * `radius` below half a cell still marks the nearest vertex, so the narrowest river is never a gap.
 */
function stampDisc(
  mask: Uint8Array,
  size: number,
  cellSize: number,
  x: number,
  z: number,
  radius: number,
): void {
  const ci = Math.round(x / cellSize);
  const cj = Math.round(z / cellSize);
  const reach = Math.ceil(radius / cellSize);
  const r2 = radius * radius;
  for (let j = cj - reach; j <= cj + reach; j++) {
    if (j < 0 || j >= size) continue;
    for (let i = ci - reach; i <= ci + reach; i++) {
      if (i < 0 || i >= size) continue;
      const dx = i * cellSize - x;
      const dz = j * cellSize - z;
      // `<=` and not `<`, so a radius that lands exactly on a vertex includes it.
      if (dx * dx + dz * dz <= r2 || (i === ci && j === cj)) mask[j * size + i] = 1;
    }
  }
}

/** Run the whole hydrology pipeline over a finished heightfield. */
export function computeHydrology(
  field: Heightfield,
  seed: number,
  p: HydrologyParams,
  onProgress?: HydrologyProgress,
): HydrologyResult {
  const { size, cellSize, data } = field;
  const n = size * size;

  onProgress?.("fill", 0);
  const { filled, depth } = fillDepressions(field);
  onProgress?.("fill", 1);

  onProgress?.("flow", 0);
  const dir = flowDirections(field, filled);
  const acc = flowAccumulation(field, dir);
  onProgress?.("flow", 1);

  onProgress?.("extract", 0);
  const { lakes, lakeCellOf } = extractLakes(field, filled, depth, p);
  const rivers = extractRivers(field, filled, dir, acc, lakeCellOf, p);
  const slope = buildSlopeField(field);
  const isMarsh = buildMarshMask(field, slope, rivers, lakes, lakeCellOf, seed, p);
  onProgress?.("extract", 1);

  // Water mask: sea, lake surfaces, and the cells the traced rivers occupy.
  const isWater = new Uint8Array(n);
  const noVegetation = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (data[k]! <= 0 || lakeCellOf[k]! >= 0) {
      isWater[k] = 1;
      noVegetation[k] = 1;
    }
  }
  /*
   * A river's own WIDTH, which this used to ignore.
   *
   * It marked the single nearest vertex per centreline point, so the mask was one cell wide whatever
   * the channel was: a river grown to 40 m by its catchment blocked movement over 16 m of it, and the
   * vertices to either side stayed full forest. `nav.ts` and `zones/validate.ts` both already say a
   * river channel is water, so this is the mask catching up with what two other modules assert about it.
   */
  for (const river of rivers) {
    for (const pt of river.points) {
      stampDisc(isWater, size, cellSize, pt.x, pt.z, pt.half);
      stampDisc(noVegetation, size, cellSize, pt.x, pt.z, pt.half + cellSize);
    }
  }

  let maxLandHeight = 0;
  for (let k = 0; k < n; k++) {
    const h = data[k]!;
    if (h > maxLandHeight) maxLandHeight = h;
  }

  onProgress?.("moisture", 0);
  const moisture = moistureField(field, seed, acc, isWater, p, maxLandHeight);
  onProgress?.("moisture", 1);

  return {
    filled,
    depth,
    dir,
    acc,
    rivers,
    lakes,
    lakeCellOf,
    isWater,
    noVegetation,
    isMarsh,
    moisture,
    slope,
    maxLandHeight,
  };
}
