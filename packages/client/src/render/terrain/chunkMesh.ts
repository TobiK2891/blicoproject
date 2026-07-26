import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  Vector3,
  type Material,
} from "three";
import { CHUNK_CELLS, normalAt, type Heightfield } from "@blico/shared";
import type { VertexColorFn } from "./palette";

/**
 * The terrain as a grid of chunk meshes, all at full raster resolution.
 *
 * Chunking exists for INCREMENTAL REBUILD. A brush stroke touches a handful of
 * chunks; rebuilding one 1025² mesh per stroke would make sculpting unusable, and
 * that is the problem chunking solves.
 *
 * There is deliberately NO level of detail. An earlier version dropped distant
 * chunks to coarser meshes, and it was worse than the cost it saved: LOD changes
 * with camera DISTANCE, so merely orbiting the camera made the terrain silhouette
 * and the faceted rock shading visibly change while nothing about the scene had.
 * Uniform resolution also means chunk borders share identical vertices, so there
 * are no cracks and no seam skirts are needed.
 *
 * The cost is honest and affordable: 2048 triangles per chunk, so 0.5 M for an 8 km
 * map and 2.1 M for a 16 km one. If that ever needs reducing, it should be measured
 * first, and popping-free schemes (geomorphing, or LOD keyed to the camera TARGET
 * rather than its position) considered before this one.
 *
 * Normals are computed ANALYTICALLY from the heightfield rather than with
 * `computeVertexNormals`: the raster gradient is exact where averaged face normals
 * are not, and it stays correct at chunk borders without stitching.
 */

interface Chunk {
  cx: number;
  cy: number;
  mesh: Mesh;
  built: boolean;
  dirty: boolean;
  /** Chunk centre in world metres, for build ordering. */
  centerX: number;
  centerZ: number;
}

export interface TerrainMeshOpts {
  field: Heightfield;
  colorFn: VertexColorFn;
  material: Material;
}

export class TerrainMesh {
  readonly group = new Group();
  /**
   * NOT readonly: each generation produces a NEW heightfield object, and holding
   * the one from construction meant a reroll rebuilt chunks from the previous
   * map's heights. Sculpting hid the bug, because a brush mutates the field object
   * the mesh already had.
   */
  private field: Heightfield;
  private readonly chunks: Chunk[] = [];
  private readonly chunksPerAxis: number;
  private colorFn: VertexColorFn;
  private material: Material;
  private readonly scratchColor = new Color();
  private readonly scratchNormal = new Vector3();

  constructor(opts: TerrainMeshOpts) {
    this.field = opts.field;
    this.colorFn = opts.colorFn;
    this.material = opts.material;
    this.chunksPerAxis = (opts.field.size - 1) / CHUNK_CELLS;

    const chunkExtent = CHUNK_CELLS * opts.field.cellSize;
    for (let cy = 0; cy < this.chunksPerAxis; cy++) {
      for (let cx = 0; cx < this.chunksPerAxis; cx++) {
        const mesh = new Mesh(new BufferGeometry(), this.material);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;
        this.group.add(mesh);
        this.chunks.push({
          cx,
          cy,
          mesh,
          built: false,
          dirty: true,
          centerX: (cx + 0.5) * chunkExtent,
          centerZ: (cy + 0.5) * chunkExtent,
        });
      }
    }
  }

  /**
   * Point the mesh at a new heightfield and colour provider, and mark everything
   * for rebuild. The raster dimensions must match; a different map size needs a
   * new `TerrainMesh`.
   */
  setSource(field: Heightfield, colorFn: VertexColorFn): void {
    if (field.size !== this.field.size) {
      throw new Error("TerrainMesh.setSource: field size changed; rebuild the mesh instead");
    }
    this.field = field;
    this.colorFn = colorFn;
    this.markAllDirty();
  }

  /** Swap the material — used to switch between shaded terrain and an overlay. */
  setMaterial(material: Material): void {
    this.material = material;
    for (const chunk of this.chunks) chunk.mesh.material = material;
  }

  /** Replace the colour provider and rewrite every built chunk's colours. */
  setColorFn(colorFn: VertexColorFn): void {
    this.colorFn = colorFn;
    for (const chunk of this.chunks) {
      if (chunk.built) this.writeColors(chunk);
    }
  }

  /**
   * Mark the chunks covering a vertex rectangle for rebuild. The bounds are
   * inflated by one chunk on each side, because a vertex on a chunk border is
   * shared and a brush touching it changes both meshes.
   */
  markDirty(minI: number, minJ: number, maxI: number, maxJ: number): void {
    const lo = (v: number) => Math.max(0, Math.floor(v / CHUNK_CELLS) - 1);
    const hi = (v: number) => Math.min(this.chunksPerAxis - 1, Math.floor(v / CHUNK_CELLS) + 1);
    const cx0 = lo(minI);
    const cx1 = hi(maxI);
    const cy0 = lo(minJ);
    const cy1 = hi(maxJ);
    for (const chunk of this.chunks) {
      if (chunk.cx >= cx0 && chunk.cx <= cx1 && chunk.cy >= cy0 && chunk.cy <= cy1) {
        chunk.dirty = true;
      }
    }
  }

  markAllDirty(): void {
    for (const chunk of this.chunks) chunk.dirty = true;
  }

  /** Chunks awaiting a rebuild — the editor shows this while sculpting. */
  get pendingCount(): number {
    let n = 0;
    for (const chunk of this.chunks) if (chunk.dirty) n++;
    return n;
  }

  /**
   * Rebuild pending chunks, nearest to `focus` first. `budget` caps builds per call
   * so a stroke that dirtied a wide area cannot stall a frame.
   *
   * Returns how many chunks were rebuilt.
   */
  update(focus: Vector3, budget = 6): number {
    let built = 0;
    const pending = this.chunks
      .filter((chunk) => chunk.dirty)
      .sort(
        (a, b) =>
          this.distanceTo(a, focus) - this.distanceTo(b, focus),
      );
    for (const chunk of pending) {
      if (built >= budget) break;
      this.build(chunk);
      built++;
    }
    return built;
  }

  private distanceTo(chunk: Chunk, focus: Vector3): number {
    const dx = chunk.centerX - focus.x;
    const dz = chunk.centerZ - focus.z;
    return dx * dx + dz * dz;
  }

  /** Build every pending chunk immediately. Used once after a fresh generation. */
  buildAll(): void {
    for (const chunk of this.chunks) {
      if (chunk.dirty) this.build(chunk);
    }
  }

  private build(chunk: Chunk): void {
    const { field } = this;
    const { size, cellSize, data } = field;
    const perAxis = CHUNK_CELLS + 1; // vertices per axis
    const baseI = chunk.cx * CHUNK_CELLS;
    const baseJ = chunk.cy * CHUNK_CELLS;
    const maxIndex = size - 1;
    const count = perAxis * perAxis;

    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);

    for (let b = 0; b < perAxis; b++) {
      const j = Math.min(maxIndex, baseJ + b);
      for (let a = 0; a < perAxis; a++) {
        const i = Math.min(maxIndex, baseI + a);
        const v = b * perAxis + a;

        positions[v * 3] = i * cellSize;
        positions[v * 3 + 1] = data[j * size + i]!;
        positions[v * 3 + 2] = j * cellSize;

        normalAt(field, i * cellSize, j * cellSize, this.scratchNormal);
        normals[v * 3] = this.scratchNormal.x;
        normals[v * 3 + 1] = this.scratchNormal.y;
        normals[v * 3 + 2] = this.scratchNormal.z;

        this.colorFn(i, j, this.scratchColor);
        colors[v * 3] = this.scratchColor.r;
        colors[v * 3 + 1] = this.scratchColor.g;
        colors[v * 3 + 2] = this.scratchColor.b;
      }
    }

    const quads = CHUNK_CELLS * CHUNK_CELLS;
    const indices = new Uint32Array(quads * 6);
    let n = 0;
    for (let b = 0; b < CHUNK_CELLS; b++) {
      for (let a = 0; a < CHUNK_CELLS; a++) {
        const v00 = b * perAxis + a;
        const v10 = v00 + 1;
        const v01 = v00 + perAxis;
        const v11 = v01 + 1;
        // Winding chosen so face normals point +y.
        indices[n++] = v00;
        indices[n++] = v01;
        indices[n++] = v10;
        indices[n++] = v10;
        indices[n++] = v01;
        indices[n++] = v11;
      }
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(positions, 3));
    geo.setAttribute("normal", new BufferAttribute(normals, 3));
    geo.setAttribute("color", new BufferAttribute(colors, 3));
    geo.setIndex(new BufferAttribute(indices, 1));
    geo.computeBoundingSphere();

    chunk.mesh.geometry.dispose();
    chunk.mesh.geometry = geo;
    chunk.built = true;
    chunk.dirty = false;
  }

  /** Rewrite only the colour attribute of an already-built chunk. */
  private writeColors(chunk: Chunk): void {
    const attr = chunk.mesh.geometry.getAttribute("color") as BufferAttribute | undefined;
    const pos = chunk.mesh.geometry.getAttribute("position") as BufferAttribute | undefined;
    if (!attr || !pos) return;
    const { cellSize } = this.field;
    for (let v = 0; v < pos.count; v++) {
      const i = Math.round(pos.getX(v) / cellSize);
      const j = Math.round(pos.getZ(v) / cellSize);
      this.colorFn(i, j, this.scratchColor);
      attr.setXYZ(v, this.scratchColor.r, this.scratchColor.g, this.scratchColor.b);
    }
    attr.needsUpdate = true;
  }

  dispose(): void {
    for (const chunk of this.chunks) chunk.mesh.geometry.dispose();
    this.group.clear();
    this.chunks.length = 0;
  }
}
