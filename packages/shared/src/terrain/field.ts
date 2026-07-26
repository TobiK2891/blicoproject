/**
 * The heightfield — the SINGLE source of truth for terrain elevation.
 *
 * Blico 2 inverts its predecessor's model: elevation is no longer derived from
 * island polygons, it IS the primary data. Coastline, rivers, lakes, biomes and
 * navigation are all derived from this raster. Everything here is pure and
 * framework-free (no Math.random, no Date, no rendering deps).
 *
 * Sample layout: `data[j * size + i]` is the elevation in metres at the world
 * position `(i * cellSize, j * cellSize)`. Samples sit on lattice VERTICES, not
 * cell centres, so `size` is a vertex count and the field spans
 * `(size - 1) * cellSize` metres. That is why the sizes are powers of two PLUS
 * ONE — it makes chunk edges share vertices exactly (see MAP_SIZES).
 *
 * Determinism note: only `+ - * /` and `Math.sqrt` are used. `Math.sqrt` is
 * exactly specified by IEEE-754; `Math.hypot`, `Math.pow` and the trig functions
 * are NOT bit-identical across JS engines and must never appear in code whose
 * output the simulation depends on.
 */

/** Metres per heightfield cell. One value for the whole project (ADR 0009). */
export const CELL_SIZE = 16;

/** Chunk edge length in CELLS. A chunk therefore has (CHUNK_CELLS + 1)² vertices. */
export const CHUNK_CELLS = 32;

export type MapSizeKey = "small" | "medium" | "large";

export interface MapSizeDef {
  /** Vertices per axis (2^n + 1 so chunks tile exactly). */
  size: number;
  /** World extent per axis in metres. */
  extent: number;
  /** Chunks per axis. */
  chunks: number;
}

/**
 * The three supported map footprints. `extent = (size - 1) * CELL_SIZE` and
 * `chunks = (size - 1) / CHUNK_CELLS` are both exact by construction.
 */
export const MAP_SIZES: Record<MapSizeKey, MapSizeDef> = {
  small: { size: 257, extent: 4096, chunks: 8 },
  medium: { size: 513, extent: 8192, chunks: 16 },
  large: { size: 1025, extent: 16384, chunks: 32 },
};

export const MAP_SIZE_KEYS: MapSizeKey[] = ["small", "medium", "large"];

export interface Heightfield {
  /** Vertices per axis. */
  readonly size: number;
  /** Metres per cell. */
  readonly cellSize: number;
  /** Elevation in metres, row-major, length `size * size`. */
  readonly data: Float32Array;
}

export function createHeightfield(size: number, cellSize = CELL_SIZE): Heightfield {
  return { size, cellSize, data: new Float32Array(size * size) };
}

/** World extent per axis in metres. */
export function extentOf(f: Heightfield): number {
  return (f.size - 1) * f.cellSize;
}

/** Clamp an integer lattice index into the field. */
function clampIdx(v: number, size: number): number {
  return v < 0 ? 0 : v > size - 1 ? size - 1 : v;
}

/** Elevation at a lattice vertex, edge-clamped. */
export function heightAtVertex(f: Heightfield, i: number, j: number): number {
  const ci = clampIdx(i, f.size);
  const cj = clampIdx(j, f.size);
  return f.data[cj * f.size + ci]!;
}

/**
 * Bilinearly interpolated elevation at a continuous world position. This is the
 * function the simulation and the renderer both use, so a unit standing on a
 * slope and the triangle it stands on can never disagree.
 */
export function sampleHeight(f: Heightfield, x: number, z: number): number {
  const gx = x / f.cellSize;
  const gz = z / f.cellSize;
  const i0 = Math.floor(gx);
  const j0 = Math.floor(gz);
  const tx = gx - i0;
  const tz = gz - j0;
  const h00 = heightAtVertex(f, i0, j0);
  const h10 = heightAtVertex(f, i0 + 1, j0);
  const h01 = heightAtVertex(f, i0, j0 + 1);
  const h11 = heightAtVertex(f, i0 + 1, j0 + 1);
  const a = h00 + (h10 - h00) * tx;
  const b = h01 + (h11 - h01) * tx;
  return a + (b - a) * tz;
}

export interface Gradient {
  /** d(elevation)/dx, dimensionless (metres per metre). */
  dx: number;
  /** d(elevation)/dz, dimensionless. */
  dz: number;
}

/**
 * Analytic gradient of the bilinear surface at a world position. Shares the
 * cell lookup with `sampleHeight`, so gradient and height are consistent.
 */
export function gradientAt(f: Heightfield, x: number, z: number, out?: Gradient): Gradient {
  const gx = x / f.cellSize;
  const gz = z / f.cellSize;
  const i0 = Math.floor(gx);
  const j0 = Math.floor(gz);
  const tx = gx - i0;
  const tz = gz - j0;
  const h00 = heightAtVertex(f, i0, j0);
  const h10 = heightAtVertex(f, i0 + 1, j0);
  const h01 = heightAtVertex(f, i0, j0 + 1);
  const h11 = heightAtVertex(f, i0 + 1, j0 + 1);
  const dx = ((h10 - h00) * (1 - tz) + (h11 - h01) * tz) / f.cellSize;
  const dz = ((h01 - h00) * (1 - tx) + (h11 - h10) * tx) / f.cellSize;
  if (out) {
    out.dx = dx;
    out.dz = dz;
    return out;
  }
  return { dx, dz };
}

/**
 * Slope as rise over run (dimensionless): 0 is flat, 1 is 45°. Kept
 * dimensionless rather than in degrees so every threshold comparison stays pure
 * arithmetic — no `Math.atan` in code the simulation depends on.
 */
export function slopeAt(f: Heightfield, x: number, z: number): number {
  const g = gradientAt(f, x, z);
  return Math.sqrt(g.dx * g.dx + g.dz * g.dz);
}

/** Slope at a lattice vertex from central differences (edge-clamped). */
export function slopeAtVertex(f: Heightfield, i: number, j: number): number {
  const dx = (heightAtVertex(f, i + 1, j) - heightAtVertex(f, i - 1, j)) / (2 * f.cellSize);
  const dz = (heightAtVertex(f, i, j + 1) - heightAtVertex(f, i, j - 1)) / (2 * f.cellSize);
  return Math.sqrt(dx * dx + dz * dz);
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Unit surface normal at a world position (y is up). */
export function normalAt(f: Heightfield, x: number, z: number, out?: Vec3): Vec3 {
  const g = gradientAt(f, x, z);
  // Surface is y = h(x, z); the normal is (-dh/dx, 1, -dh/dz) normalized.
  const nx = -g.dx;
  const nz = -g.dz;
  const len = Math.sqrt(nx * nx + 1 + nz * nz);
  const v = out ?? { x: 0, y: 0, z: 0 };
  v.x = nx / len;
  v.y = 1 / len;
  v.z = nz / len;
  return v;
}

/** Min and max elevation across the whole field. */
export function heightRange(f: Heightfield): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  const d = f.data;
  for (let k = 0; k < d.length; k++) {
    const v = d[k]!;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (min === Infinity) return { min: 0, max: 0 };
  return { min, max };
}

/** Precomputed per-vertex slope field, for the passes that need it everywhere. */
export function buildSlopeField(f: Heightfield): Float32Array {
  const { size } = f;
  const out = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      out[j * size + i] = slopeAtVertex(f, i, j);
    }
  }
  return out;
}
