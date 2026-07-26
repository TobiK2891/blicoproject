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
 * The terrain as a grid of chunk meshes.
 *
 * Chunking exists for INCREMENTAL REBUILD first and LOD second. A brush stroke
 * touches a handful of chunks; rebuilding one 1025² mesh for every stroke would
 * make sculpting unusable, and that is the problem chunking solves.
 *
 * Normals are computed ANALYTICALLY from the heightfield rather than with
 * `computeVertexNormals`. Two reasons: the raster gradient is exact where averaged
 * face normals are not, and — more importantly — the normal then does not depend on
 * the tessellation, so a chunk changing LOD does not visibly change its lighting.
 */

/** Number of LOD levels. Level L samples every 2^L-th vertex. */
const LOD_LEVELS = 4;

/**
 * Vertical drop of the seam skirt, as a fraction of the chunk's own height range.
 *
 * Neighbouring chunks at different LOD levels do not agree on the surface between
 * their shared vertices, which opens a crack you can see the sky through. A skirt
 * hanging from each chunk's border fills it. The depth has to scale with local
 * relief: a flat chunk needs almost none, a chunk containing a ridge can deviate
 * by tens of metres.
 */
const SKIRT_FRACTION = 0.3;
const SKIRT_MIN = 3;

interface Chunk {
  cx: number;
  cy: number;
  mesh: Mesh;
  /** LOD level the current geometry was built at, or -1 when never built. */
  lod: number;
  dirty: boolean;
  /** Chunk centre and bounding radius in world metres, for LOD and culling. */
  centerX: number;
  centerZ: number;
}

export interface TerrainMeshOpts {
  field: Heightfield;
  colorFn: VertexColorFn;
  material: Material;
  /** Camera distances at which LOD steps down. */
  lodDistances: readonly [number, number, number];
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
  private lodDistances: readonly [number, number, number];
  private readonly scratchColor = new Color();
  private readonly scratchNormal: Vector3 = new Vector3();

  constructor(opts: TerrainMeshOpts) {
    this.field = opts.field;
    this.colorFn = opts.colorFn;
    this.material = opts.material;
    this.lodDistances = opts.lodDistances;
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
          lod: -1,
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

  /** Replace the colour provider and rebuild every chunk's colour attribute. */
  setColorFn(colorFn: VertexColorFn): void {
    this.colorFn = colorFn;
    for (const chunk of this.chunks) {
      if (chunk.lod >= 0) this.writeColors(chunk);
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

  /** Number of chunks awaiting a rebuild — the editor shows this while sculpting. */
  get pendingCount(): number {
    let n = 0;
    for (const chunk of this.chunks) if (chunk.dirty) n++;
    return n;
  }

  setLodDistances(lodDistances: readonly [number, number, number]): void {
    this.lodDistances = lodDistances;
  }

  private lodFor(chunk: Chunk, cameraPos: Vector3): number {
    const dx = chunk.centerX - cameraPos.x;
    const dz = chunk.centerZ - cameraPos.z;
    const d = Math.sqrt(dx * dx + dz * dz);
    for (let level = 0; level < this.lodDistances.length; level++) {
      if (d < this.lodDistances[level]!) return level;
    }
    return LOD_LEVELS - 1;
  }

  /**
   * Bring chunks up to date for the current camera. `budget` caps how many meshes
   * are rebuilt per call so a large LOD sweep — or a brush stroke that dirtied a
   * wide area — cannot stall a frame.
   *
   * Returns how many chunks were rebuilt.
   */
  update(cameraPos: Vector3, budget = 6): number {
    let built = 0;
    // Nearest first: the chunks the user is looking at should resolve first.
    const pending = this.chunks
      .map((chunk) => ({ chunk, lod: this.lodFor(chunk, cameraPos) }))
      .filter(({ chunk, lod }) => chunk.dirty || chunk.lod !== lod)
      .sort((a, b) => {
        const da = Math.hypot(a.chunk.centerX - cameraPos.x, a.chunk.centerZ - cameraPos.z);
        const db = Math.hypot(b.chunk.centerX - cameraPos.x, b.chunk.centerZ - cameraPos.z);
        return da - db;
      });

    for (const { chunk, lod } of pending) {
      if (built >= budget) break;
      this.build(chunk, lod);
      built++;
    }
    return built;
  }

  /** Build every pending chunk immediately. Used once after a fresh generation. */
  buildAll(cameraPos: Vector3): void {
    for (const chunk of this.chunks) {
      this.build(chunk, this.lodFor(chunk, cameraPos));
    }
  }

  private build(chunk: Chunk, lod: number): void {
    const { field } = this;
    const { size, cellSize, data } = field;
    const step = 1 << lod;
    const perAxis = CHUNK_CELLS / step + 1; // vertices per axis
    const baseI = chunk.cx * CHUNK_CELLS;
    const baseJ = chunk.cy * CHUNK_CELLS;
    const maxIndex = size - 1;

    const gridCount = perAxis * perAxis;
    const skirtCount = 4 * (perAxis - 1) * 2; // two vertices per border segment
    const total = gridCount + skirtCount;

    const positions = new Float32Array(total * 3);
    const normals = new Float32Array(total * 3);
    const colors = new Float32Array(total * 3);

    let minH = Infinity;
    let maxH = -Infinity;

    // ---- grid vertices ----
    for (let b = 0; b < perAxis; b++) {
      const j = Math.min(maxIndex, baseJ + b * step);
      for (let a = 0; a < perAxis; a++) {
        const i = Math.min(maxIndex, baseI + a * step);
        const v = b * perAxis + a;
        const h = data[j * size + i]!;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;

        positions[v * 3] = i * cellSize;
        positions[v * 3 + 1] = h;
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

    const indices: number[] = [];
    for (let b = 0; b < perAxis - 1; b++) {
      for (let a = 0; a < perAxis - 1; a++) {
        const v00 = b * perAxis + a;
        const v10 = v00 + 1;
        const v01 = v00 + perAxis;
        const v11 = v01 + 1;
        // Winding chosen so face normals point +y.
        indices.push(v00, v01, v10, v10, v01, v11);
      }
    }

    // ---- seam skirt ----
    const skirtDepth = Math.max(SKIRT_MIN, (maxH - minH) * SKIRT_FRACTION);
    let next = gridCount;
    const addSkirtEdge = (fromV: number, toV: number): void => {
      // Duplicate the two border vertices and drop copies below them, then join.
      const top0 = next++;
      const bot0 = next++;
      const copy = (dst: number, src: number, drop: number): void => {
        positions[dst * 3] = positions[src * 3]!;
        positions[dst * 3 + 1] = positions[src * 3 + 1]! - drop;
        positions[dst * 3 + 2] = positions[src * 3 + 2]!;
        // Point the skirt outward-ish; it is only ever seen edge-on through a crack.
        normals[dst * 3] = 0;
        normals[dst * 3 + 1] = drop === 0 ? 1 : 0;
        normals[dst * 3 + 2] = drop === 0 ? 0 : 1;
        colors[dst * 3] = colors[src * 3]!;
        colors[dst * 3 + 1] = colors[src * 3 + 1]!;
        colors[dst * 3 + 2] = colors[src * 3 + 2]!;
      };
      copy(top0, fromV, 0);
      copy(bot0, fromV, skirtDepth);
      const top1 = next++;
      const bot1 = next++;
      copy(top1, toV, 0);
      copy(bot1, toV, skirtDepth);
      // Both windings, so the skirt is visible from either side of the crack.
      indices.push(top0, bot0, top1, top1, bot0, bot1);
      indices.push(top1, bot0, top0, bot1, bot0, top1);
    };

    const last = perAxis - 1;
    for (let a = 0; a < last; a++) {
      addSkirtEdge(a, a + 1); // north edge (b = 0)
      addSkirtEdge(last * perAxis + a, last * perAxis + a + 1); // south edge
    }
    for (let b = 0; b < last; b++) {
      addSkirtEdge(b * perAxis, (b + 1) * perAxis); // west edge (a = 0)
      addSkirtEdge(b * perAxis + last, (b + 1) * perAxis + last); // east edge
    }

    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(positions, 3));
    geo.setAttribute("normal", new BufferAttribute(normals, 3));
    geo.setAttribute("color", new BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeBoundingSphere();

    chunk.mesh.geometry.dispose();
    chunk.mesh.geometry = geo;
    chunk.lod = lod;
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
