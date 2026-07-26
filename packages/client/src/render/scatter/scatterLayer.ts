import { Group, type InstancedMesh, type Vector3 } from "three";
import {
  CHUNK_CELLS,
  sampleHeight,
  scatterChunk,
  type BiomeField,
  type Heightfield,
  type ScatterKind,
} from "@blico/shared";
import { buildInstances, type ModelProto, type Placement } from "../core/models";
import { CATALOGUE, SCATTER_KINDS, variantOf } from "./catalogue";
import type { QualityPreset } from "../core/quality";

/**
 * Vegetation and rock, generated per chunk as the camera approaches and thrown
 * away as it leaves.
 *
 * Nothing is stored: a chunk's trees are a pure function of
 * `(seed, kind, chunkX, chunkY)` and the density field (ADR 0015). This is what
 * removes the predecessor's 5.44 MB of per-tree records from the map format —
 * and it means density costs nothing on disk, however dense a forest gets.
 *
 * Each kind has its own draw distance. One global distance does not work: grass at
 * 4.5 m spacing over the visible part of a 16 km map is millions of instances,
 * while trees at 13 m spacing are affordable to the horizon.
 */

interface LoadedChunk {
  key: number;
  meshes: InstancedMesh[];
  /** Distance band the chunk was built for; a change rebuilds it. */
  band: number;
}

/**
 * Distance bands for scatter detail, as fractions of the kind's draw distance,
 * each with a spacing multiplier and whether its instances cast shadows.
 *
 * This is the single biggest frame-cost lever, and it was measured rather than
 * guessed. Building every chunk at full density put **7.6 million triangles and
 * 12 900 draw calls in every frame** on a default 8 km map — around 35 000 trees,
 * all of them casting shadows. Spacing scales the count quadratically, so ×1.7 in
 * the middle band and ×2.8 in the far one removes most of that while leaving the
 * near field, which is the only part anyone can actually resolve, untouched.
 */
const BANDS: { upTo: number; spacing: number; shadows: boolean }[] = [
  { upTo: 0.3, spacing: 1, shadows: true },
  { upTo: 0.6, spacing: 1.7, shadows: false },
  { upTo: 1, spacing: 2.8, shadows: false },
];

function bandFor(distance: number, maxDistance: number): number {
  const t = maxDistance > 0 ? distance / maxDistance : 1;
  for (let b = 0; b < BANDS.length; b++) if (t <= BANDS[b]!.upTo) return b;
  return BANDS.length - 1;
}

export interface ScatterLayerOpts {
  field: Heightfield;
  biomeField: BiomeField;
  seed: number;
  protos: Map<string, ModelProto>;
  preset: QualityPreset;
}

export class ScatterLayer {
  readonly group = new Group();
  private readonly field: Heightfield;
  private biomeField: BiomeField;
  private seed: number;
  private readonly protos: Map<string, ModelProto>;
  private preset: QualityPreset;
  private readonly chunksPerAxis: number;
  private readonly chunkExtent: number;
  /** Per kind, the chunks currently built. */
  private readonly loaded = new Map<ScatterKind, Map<number, LoadedChunk>>();

  constructor(opts: ScatterLayerOpts) {
    this.field = opts.field;
    this.biomeField = opts.biomeField;
    this.seed = opts.seed;
    this.protos = opts.protos;
    this.preset = opts.preset;
    this.chunksPerAxis = (opts.field.size - 1) / CHUNK_CELLS;
    this.chunkExtent = CHUNK_CELLS * opts.field.cellSize;
    for (const kind of SCATTER_KINDS) this.loaded.set(kind, new Map());
  }

  setPreset(preset: QualityPreset): void {
    this.preset = preset;
    this.clear();
  }

  /** After a regeneration or a density brush: drop everything and rebuild lazily. */
  refresh(biomeField: BiomeField, seed: number): void {
    this.biomeField = biomeField;
    this.seed = seed;
    this.clear();
  }

  /** Drop the built chunks covering a vertex rectangle, so they rebuild. */
  invalidate(minI: number, minJ: number, maxI: number, maxJ: number): void {
    const cx0 = Math.max(0, Math.floor(minI / CHUNK_CELLS) - 1);
    const cx1 = Math.min(this.chunksPerAxis - 1, Math.floor(maxI / CHUNK_CELLS) + 1);
    const cy0 = Math.max(0, Math.floor(minJ / CHUNK_CELLS) - 1);
    const cy1 = Math.min(this.chunksPerAxis - 1, Math.floor(maxJ / CHUNK_CELLS) + 1);
    for (const kind of SCATTER_KINDS) {
      const map = this.loaded.get(kind)!;
      for (let cy = cy0; cy <= cy1; cy++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const key = cy * this.chunksPerAxis + cx;
          const entry = map.get(key);
          if (entry) {
            this.dropChunk(entry);
            map.delete(key);
          }
        }
      }
    }
  }

  private densityFor(kind: ScatterKind): Uint8Array {
    switch (kind) {
      case "tree":
        return this.biomeField.treeDensity;
      case "rock":
        return this.biomeField.rockDensity;
      case "grass":
        return this.biomeField.grassDensity;
    }
  }

  private maxDistanceFor(kind: ScatterKind): number {
    return Math.min(CATALOGUE[kind].maxDistance, this.preset.scatterDistance);
  }

  /**
   * Build and drop chunks to match the camera. `budget` caps builds per call so a
   * fast pan cannot stall a frame.
   */
  update(cameraPos: Vector3, budget = 3): number {
    let built = 0;
    for (const kind of SCATTER_KINDS) {
      const map = this.loaded.get(kind)!;
      const maxDistance = this.maxDistanceFor(kind);
      // Drop what has left range, or what has crossed into a different detail
      // band, first — so memory is reclaimed before more is used.
      for (const [key, entry] of [...map]) {
        const d = this.chunkDistance(key, cameraPos);
        if (d > maxDistance * 1.15 || bandFor(d, maxDistance) !== entry.band) {
          this.dropChunk(entry);
          map.delete(key);
        }
      }
      if (built >= budget) continue;

      const wanted = this.chunksWithin(cameraPos, maxDistance)
        .filter((key) => !map.has(key))
        .sort((a, b) => this.chunkDistance(a, cameraPos) - this.chunkDistance(b, cameraPos));
      for (const key of wanted) {
        if (built >= budget) break;
        const band = bandFor(this.chunkDistance(key, cameraPos), maxDistance);
        map.set(key, this.buildChunk(kind, key, band));
        built++;
      }
    }
    return built;
  }

  private chunkDistance(key: number, cameraPos: Vector3): number {
    const cx = key % this.chunksPerAxis;
    const cy = (key - cx) / this.chunksPerAxis;
    const dx = (cx + 0.5) * this.chunkExtent - cameraPos.x;
    const dz = (cy + 0.5) * this.chunkExtent - cameraPos.z;
    return Math.sqrt(dx * dx + dz * dz);
  }

  private chunksWithin(cameraPos: Vector3, maxDistance: number): number[] {
    const reach = Math.ceil((maxDistance + this.chunkExtent) / this.chunkExtent);
    const ccx = Math.floor(cameraPos.x / this.chunkExtent);
    const ccy = Math.floor(cameraPos.z / this.chunkExtent);
    const out: number[] = [];
    for (let cy = ccy - reach; cy <= ccy + reach; cy++) {
      if (cy < 0 || cy >= this.chunksPerAxis) continue;
      for (let cx = ccx - reach; cx <= ccx + reach; cx++) {
        if (cx < 0 || cx >= this.chunksPerAxis) continue;
        const key = cy * this.chunksPerAxis + cx;
        if (this.chunkDistance(key, cameraPos) <= maxDistance) out.push(key);
      }
    }
    return out;
  }

  private buildChunk(kind: ScatterKind, key: number, band: number): LoadedChunk {
    const cx = key % this.chunksPerAxis;
    const cy = (key - cx) / this.chunksPerAxis;
    const def = CATALOGUE[kind];
    const bandDef = BANDS[band]!;
    const instances = scatterChunk({
      seed: this.seed,
      kind,
      size: this.field.size,
      cellSize: this.field.cellSize,
      density: this.densityFor(kind),
      variants: def.variants.length,
      chunkX: cx,
      chunkY: cy,
      chunkCells: CHUNK_CELLS,
      spacingScale: this.preset.scatterSpacing * bandDef.spacing,
    });

    const meshes: InstancedMesh[] = [];
    if (instances.length > 0) {
      // Group by variant: one InstancedMesh per model, not per instance.
      const byVariant = new Map<number, Placement[]>();
      for (const inst of instances) {
        const list = byVariant.get(inst.variant);
        const placement: Placement = {
          x: inst.x,
          z: inst.z,
          rotation: inst.rotation,
          scale: inst.scale,
        };
        if (list) list.push(placement);
        else byVariant.set(inst.variant, [placement]);
      }

      const ground = (x: number, z: number) => sampleHeight(this.field, x, z);
      for (const [variantIndex, placements] of byVariant) {
        const variant = variantOf(kind, variantIndex);
        const proto = this.protos.get(variant.url);
        if (!proto) continue; // model failed to load; skip that variant only
        const built = buildInstances(placements, proto, ground, {
          targetHeight: variant.height,
          groundOffset: def.groundOffset,
          heightSquash: def.heightSquash,
          // Only the near band casts shadows: a shadow from a tree 1.5 km away is
          // invisible, and casting it doubles that tree's cost.
          shadows: def.shadows && bandDef.shadows && this.preset.shadows,
        });
        for (const mesh of built) {
          this.group.add(mesh);
          meshes.push(mesh);
        }
      }
    }
    return { key, meshes, band };
  }

  private dropChunk(entry: LoadedChunk): void {
    for (const mesh of entry.meshes) {
      this.group.remove(mesh);
      // Geometry and material belong to the shared proto — dispose only the
      // instance buffers, which `InstancedMesh.dispose` handles.
      mesh.dispose();
    }
    entry.meshes.length = 0;
  }

  private clear(): void {
    for (const kind of SCATTER_KINDS) {
      const map = this.loaded.get(kind)!;
      for (const entry of map.values()) this.dropChunk(entry);
      map.clear();
    }
  }

  dispose(): void {
    this.clear();
    this.group.clear();
  }
}
