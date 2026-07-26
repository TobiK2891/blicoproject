import { BufferAttribute, BufferGeometry, Mesh, PlaneGeometry, type Material } from "three";
import {
  chamferDistance,
  extentOf,
  sampleField,
  signedShoreDistance,
  type Heightfield,
} from "@blico/shared";
import type { ViewLake, ViewRiver } from "../types";

/**
 * Geometry for the three water surfaces: the ocean plane, river ribbons and lake
 * faces. All three feed the same shader, which needs one attribute per vertex:
 * `aCoastDist`, the distance to the nearest shore in metres (negative under land).
 * That single value drives foam width, depth colour and wave amplitude.
 */

/** Ocean plane size as a multiple of the map extent, so the horizon is water. */
const OCEAN_OVERSCAN = 2.4;

/**
 * The ocean plane, at y = 0 (sea level is always y = 0, ADR 0009), with the shore
 * distance sampled from the raster.
 *
 * The predecessor baked this attribute by sweeping every plane vertex against every
 * island's outline polygon, with a bounding-circle reject to make it affordable.
 * Over a raster it is one linear distance transform plus a bilinear sample, and it
 * is exact about where the coastline is rather than approximating it from a
 * sampled spline.
 */
export function buildOcean(field: Heightfield, material: Material, segments: number): Mesh {
  const extent = extentOf(field);
  const size = extent * OCEAN_OVERSCAN;
  const geo = new PlaneGeometry(size, size, segments, segments);
  geo.rotateX(-Math.PI / 2); // XY plane → XZ ground plane
  geo.translate(extent / 2, 0, extent / 2);

  const shore = signedShoreDistance(field);
  const pos = geo.getAttribute("position");
  const coast = new Float32Array(pos.count);
  for (let v = 0; v < pos.count; v++) {
    coast[v] = sampleField(shore, field.size, field.cellSize, pos.getX(v), pos.getZ(v));
  }
  geo.setAttribute("aCoastDist", new BufferAttribute(coast, 1));

  const mesh = new Mesh(geo, material);
  mesh.frustumCulled = false; // it is always at least partly on screen
  mesh.renderOrder = 1;
  return mesh;
}

/**
 * River ribbons: a quad strip along each traced centreline, offset by the local
 * half-width.
 *
 * `aCoastDist` runs from 0 at the bank to the half-width at midstream, so the
 * shader foams the banks and keeps the middle clear. Rivers get their own material
 * instance with a narrow foam band — the ocean's shore-scaled width would drown a
 * 14 m channel in whitewater.
 *
 * All rivers share one geometry: they are static for the life of a generation, and
 * one draw call beats several dozen.
 */
export function buildRivers(rivers: readonly ViewRiver[], material: Material): Mesh | null {
  const positions: number[] = [];
  const coast: number[] = [];
  const indices: number[] = [];

  for (const river of rivers) {
    const pts = river.points;
    if (pts.length < 2) continue;
    const first = positions.length / 3;

    // Three vertices per sample: left bank, midstream, right bank. A two-vertex
    // strip would mark BOTH its vertices as bank, and the shader would then foam
    // the entire channel rather than just its edges.
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k]!;
      // Perpendicular from the local tangent, taken across the neighbours so the
      // ribbon follows curves instead of kinking at every sample.
      const prev = pts[Math.max(0, k - 1)]!;
      const next = pts[Math.min(pts.length - 1, k + 1)]!;
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.sqrt(dx * dx + dz * dz) || 1;
      const nx = -dz / len;
      const nz = dx / len;

      positions.push(p.x + nx * p.half, p.y, p.z + nz * p.half);
      positions.push(p.x, p.y, p.z);
      positions.push(p.x - nx * p.half, p.y, p.z - nz * p.half);
      coast.push(0, p.half, 0);
    }

    // Two quads per segment: the left half of the channel and the right half.
    for (let k = 0; k < pts.length - 1; k++) {
      const a = first + k * 3;
      const b = a + 3;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
      indices.push(a + 1, a + 2, b + 1, b + 1, a + 2, b + 2);
    }
  }

  if (indices.length === 0) return null;

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(Float32Array.from(positions), 3));
  geo.setAttribute("aCoastDist", new BufferAttribute(Float32Array.from(coast), 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new Mesh(geo, material);
  mesh.renderOrder = 2;
  return mesh;
}

/**
 * Lake surfaces: one quad per lake cell, at the lake's flat fill level.
 *
 * Per-cell quads rather than a traced outline. A lake is a few hundred cells, so
 * the triangle count is trivial, and it is exactly correct about which cells are
 * water — where a marching-squares outline plus triangulation would need an extra
 * dependency and could disagree with the cell set the simulation uses. If lakes
 * ever get large enough for this to matter, the outline is the upgrade.
 *
 * `aCoastDist` is a chamfer distance to the lake's own edge, so lakes foam at
 * their shores like the sea does.
 */
export function buildLakes(
  field: Heightfield,
  lakes: readonly ViewLake[],
  material: Material,
): Mesh | null {
  if (lakes.length === 0) return null;
  const { size, cellSize } = field;

  // One membership mask over the whole field, so the per-lake edge distance can
  // be measured without allocating a mask per lake.
  const isLake = new Uint8Array(size * size);
  for (const lake of lakes) for (const cell of lake.cells) isLake[cell] = 1;

  // Seeds are lake cells touching a non-lake cell: the lake shoreline.
  const edgeSeeds = new Uint8Array(size * size);
  for (const lake of lakes) {
    for (const cell of lake.cells) {
      const i = cell % size;
      const j = (cell - i) / size;
      const border =
        i === 0 ||
        j === 0 ||
        i === size - 1 ||
        j === size - 1 ||
        isLake[cell - 1] !== 1 ||
        isLake[cell + 1] !== 1 ||
        isLake[cell - size] !== 1 ||
        isLake[cell + size] !== 1;
      if (border) edgeSeeds[cell] = 1;
    }
  }
  const edgeDist = chamferDistance(size, edgeSeeds);

  const positions: number[] = [];
  const coast: number[] = [];
  const indices: number[] = [];
  const half = cellSize / 2;

  for (const lake of lakes) {
    for (const cell of lake.cells) {
      const i = cell % size;
      const j = (cell - i) / size;
      const x = i * cellSize;
      const z = j * cellSize;
      const y = lake.level;
      const base = positions.length / 3;
      positions.push(x - half, y, z - half);
      positions.push(x + half, y, z - half);
      positions.push(x + half, y, z + half);
      positions.push(x - half, y, z + half);
      const d = edgeDist[cell]! * cellSize;
      coast.push(d, d, d, d);
      indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }

  if (indices.length === 0) return null;

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(Float32Array.from(positions), 3));
  geo.setAttribute("aCoastDist", new BufferAttribute(Float32Array.from(coast), 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();

  const mesh = new Mesh(geo, material);
  mesh.renderOrder = 2;
  return mesh;
}
