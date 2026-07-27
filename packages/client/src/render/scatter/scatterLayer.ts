import { Group, type InstancedMesh, type Vector3 } from "three";
import {
  CHUNK_CELLS,
  sampleHeight,
  scatterChunk,
  type BiomeField,
  type Heightfield,
  type ScatterKind,
} from "@blico/shared";
import {
  buildInstances,
  type GroundSampler,
  type ModelProto,
  type Placement,
} from "../core/models";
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
 * Streaming decisions are keyed to the camera's TARGET, not its position. Orbiting
 * swings the position around a fixed target, so keying on position made trees pop
 * in and out while the scene itself was not moving. Panning and zooming still move
 * the target, which is correct — those genuinely change what is nearby.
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
 * all of them casting shadows.
 *
 * Instance count falls with the SQUARE of spacing, so the outer bands are nearly
 * free: ×4.2 in the last band is 1/18th the instances. That is what lets the draw
 * distance reach several kilometres, which matters — a forest that simply STOPS a
 * kilometre out is far more noticeable than one that thins with distance.
 */
const BANDS: { upTo: number; spacing: number; shadows: boolean }[] = [
  { upTo: 0.15, spacing: 1, shadows: true },
  { upTo: 0.35, spacing: 1.6, shadows: false },
  { upTo: 0.65, spacing: 2.6, shadows: false },
  { upTo: 1, spacing: 4.2, shadows: false },
];

function bandFor(distance: number, maxDistance: number): number {
  const t = maxDistance > 0 ? distance / maxDistance : 1;
  for (let b = 0; b < BANDS.length; b++) if (t <= BANDS[b]!.upTo) return b;
  return BANDS.length - 1;
}

/**
 * How many canonical instances to skip per kept one, for a band and quality tier.
 *
 * ## Why thinning is a stride and not a wider spacing
 *
 * Passing a larger `spacingScale` to `scatterChunk` produces a **different set of trees**, not a
 * subset of the close-up set: the generator's jittered grid has a different pitch, so every
 * position moves. That was invisible while vegetation was only scenery, and it becomes a
 * correctness bug the moment the simulation has an opinion about trees — a foraging zone is legal
 * "within 20 m of a tree", and the simulation derives that from the generator at canonical
 * density. Under the old scheme the tree a player could see at medium quality was not a tree the
 * simulation had, and vice versa.
 *
 * So the layer now generates the canonical set once and keeps every n-th instance. A distant band
 * is then provably a SUBSET of the near one, which is the property the zone rules need.
 *
 * The stride is the square of the historical spacing multiplier, because instance count falls
 * with the square of spacing — so a band that used ×2.6 spacing keeps 1 in 7, and the measured
 * per-band instance counts that justified those numbers still hold.
 *
 * **The nearest band is never thinned, on any tier.** That is what makes "what you see is what
 * the simulation knows" true where it can be acted on: zones are brushed close up, inside the
 * settlement's 500 m radius. It costs `low` a few hundred extra trees within ~270 m, which is
 * nothing next to the 35 000 the unbanded version drew.
 */
export function strideFor(band: number, thin: number): number {
  if (band === 0) return 1;
  const equivalent = BANDS[band]!.spacing * thin;
  return Math.max(1, Math.round(equivalent * equivalent));
}

/**
 * A sapling to draw, on top of what the generator put in a chunk.
 *
 * The same four fields a generated instance has, plus the variant, because a planted tree is chosen from
 * the same model set — there is no separate sapling asset, only a smaller scale.
 */
export interface PlantedPlacement extends Placement {
  variant: number;
}

export interface ScatterLayerOpts {
  field: Heightfield;
  biomeField: BiomeField;
  seed: number;
  protos: Map<string, ModelProto>;
  preset: QualityPreset;
  /**
   * Ground height for placing an instance. Defaults to the plain heightfield sample; a match
   * passes one that also applies build pads, so trees at the edge of a levelled site sit on the
   * ramp rather than sinking into it.
   */
  ground?: GroundSampler;
  /**
   * Returns true where nothing should grow — a settlement's footprint.
   *
   * A callback rather than a pad list, so this module needs no knowledge of the simulation at
   * all. It is consulted per candidate while a chunk builds.
   */
  excludes?: (x: number, z: number) => boolean;
}

export class ScatterLayer {
  readonly group = new Group();
  /**
   * NOT readonly, for the same reason as in `TerrainMesh`: a regeneration hands
   * over a new heightfield, and keeping the old one placed trees at the previous
   * map's ground heights.
   */
  private field: Heightfield;
  private biomeField: BiomeField;
  private seed: number;
  private readonly protos: Map<string, ModelProto>;
  private preset: QualityPreset;
  private readonly chunksPerAxis: number;
  private readonly chunkExtent: number;
  /** Per kind, the chunks currently built. */
  private readonly loaded = new Map<ScatterKind, Map<number, LoadedChunk>>();
  private ground: GroundSampler;
  private excludes: ((x: number, z: number) => boolean) | undefined;
  /**
   * Trees a lumberjack has taken, as chunk key → instance indices.
   *
   * Keyed by the generator's own `(chunk, index)` identity rather than by position, because that is
   * exactly how the simulation names a felled tree (ADR 0028) — so the tree that vanishes here is
   * provably the tree the simulation removed, on every peer, without comparing floats.
   */
  private felled: ReadonlyMap<number, ReadonlySet<number>> = new Map();
  /**
   * Saplings a forester has put in, as chunk key → placements.
   *
   * Appended to a chunk's tree instances rather than kept in a layer of their own, so a planted wood is
   * the same geometry, the same material and the same draw calls as a natural one — and so it inherits
   * the streaming and the fog patch for nothing. Never thinned by the LOD stride: a tree the player
   * personally paid a family to plant must be there when they look at it.
   */
  private planted: ReadonlyMap<number, readonly PlantedPlacement[]> = new Map();

  constructor(opts: ScatterLayerOpts) {
    this.field = opts.field;
    this.biomeField = opts.biomeField;
    this.seed = opts.seed;
    this.protos = opts.protos;
    this.preset = opts.preset;
    this.ground = opts.ground ?? ((x, z) => sampleHeight(opts.field, x, z));
    this.excludes = opts.excludes;
    this.chunksPerAxis = (opts.field.size - 1) / CHUNK_CELLS;
    this.chunkExtent = CHUNK_CELLS * opts.field.cellSize;
    for (const kind of SCATTER_KINDS) this.loaded.set(kind, new Map());
  }

  setPreset(preset: QualityPreset): void {
    this.preset = preset;
    this.clear();
  }

  /** After a regeneration or a density brush: drop everything and rebuild lazily. */
  refresh(field: Heightfield, biomeField: BiomeField, seed: number): void {
    this.field = field;
    this.biomeField = biomeField;
    this.seed = seed;
    this.clear();
  }

  /**
   * Replace the ground sampler and the clearance test, then rebuild lazily.
   *
   * Called when a settlement changes the terrain. Both together, because a pad changes where the
   * ground IS and where nothing may grow, and applying one without the other would leave trees
   * hovering over a ramp or standing inside a building.
   */
  setGround(ground: GroundSampler, excludes?: (x: number, z: number) => boolean): void {
    this.ground = ground;
    this.excludes = excludes;
    this.clear();
  }

  /**
   * Replace the felled set and rebuild the chunks it touches.
   *
   * Only the affected chunks, not everything: felling one tree must not drop a map's worth of
   * vegetation and rebuild it, which at 20 Hz would be a slideshow. Rocks are untouched — nothing
   * fells a boulder — so only the tree layer is invalidated.
   */
  setFelledTrees(felled: ReadonlyMap<number, ReadonlySet<number>>): void {
    const affected = new Set<number>();
    for (const key of felled.keys()) affected.add(key);
    for (const key of this.felled.keys()) affected.add(key);
    this.felled = felled;
    this.rebuildTreeChunks(affected);
  }

  /**
   * Replace the planted set and rebuild the chunks it touches.
   *
   * The same shape as `setFelledTrees`, and the symmetry is the point: felling removes generated
   * instances by index and planting adds ungenerated ones, so both are a set the chunk builder consults
   * and both invalidate exactly the chunks whose membership changed.
   */
  setPlantedTrees(planted: ReadonlyMap<number, readonly PlantedPlacement[]>): void {
    const affected = new Set<number>();
    for (const key of planted.keys()) affected.add(key);
    for (const key of this.planted.keys()) affected.add(key);
    this.planted = planted;
    this.rebuildTreeChunks(affected);
  }

  /** Drop the named tree chunks so they rebuild on the next stream. Rocks are untouched. */
  private rebuildTreeChunks(keys: ReadonlySet<number>): void {
    const trees = this.loaded.get("tree");
    if (!trees) return;
    for (const key of keys) {
      const entry = trees.get(key);
      if (!entry) continue;
      this.dropChunk(entry);
      trees.delete(key);
    }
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
    return kind === "tree" ? this.biomeField.treeDensity : this.biomeField.rockDensity;
  }

  private maxDistanceFor(kind: ScatterKind): number {
    return Math.min(CATALOGUE[kind].maxDistance, this.preset.scatterDistance);
  }

  /**
   * Build and drop chunks to match the camera. `budget` caps builds per call so a
   * fast pan cannot stall a frame.
   */
  update(focus: Vector3, budget = 3): number {
    let built = 0;
    for (const kind of SCATTER_KINDS) {
      const map = this.loaded.get(kind)!;
      const maxDistance = this.maxDistanceFor(kind);
      // Drop what has left range, or what has crossed into a different detail
      // band, first — so memory is reclaimed before more is used.
      for (const [key, entry] of [...map]) {
        const d = this.chunkDistance(key, focus);
        if (d > maxDistance * 1.15 || bandFor(d, maxDistance) !== entry.band) {
          this.dropChunk(entry);
          map.delete(key);
        }
      }
      if (built >= budget) continue;

      const wanted = this.chunksWithin(focus, maxDistance)
        .filter((key) => !map.has(key))
        .sort((a, b) => this.chunkDistance(a, focus) - this.chunkDistance(b, focus));
      for (const key of wanted) {
        if (built >= budget) break;
        const band = bandFor(this.chunkDistance(key, focus), maxDistance);
        map.set(key, this.buildChunk(kind, key, band));
        built++;
      }
    }
    return built;
  }

  private chunkDistance(key: number, focus: Vector3): number {
    const cx = key % this.chunksPerAxis;
    const cy = (key - cx) / this.chunksPerAxis;
    const dx = (cx + 0.5) * this.chunkExtent - focus.x;
    const dz = (cy + 0.5) * this.chunkExtent - focus.z;
    return Math.sqrt(dx * dx + dz * dz);
  }

  private chunksWithin(focus: Vector3, maxDistance: number): number[] {
    const reach = Math.ceil((maxDistance + this.chunkExtent) / this.chunkExtent);
    const ccx = Math.floor(focus.x / this.chunkExtent);
    const ccy = Math.floor(focus.z / this.chunkExtent);
    const out: number[] = [];
    for (let cy = ccy - reach; cy <= ccy + reach; cy++) {
      if (cy < 0 || cy >= this.chunksPerAxis) continue;
      for (let cx = ccx - reach; cx <= ccx + reach; cx++) {
        if (cx < 0 || cx >= this.chunksPerAxis) continue;
        const key = cy * this.chunksPerAxis + cx;
        if (this.chunkDistance(key, focus) <= maxDistance) out.push(key);
      }
    }
    return out;
  }

  private buildChunk(kind: ScatterKind, key: number, band: number): LoadedChunk {
    const cx = key % this.chunksPerAxis;
    const cy = (key - cx) / this.chunksPerAxis;
    const def = CATALOGUE[kind];
    const bandDef = BANDS[band]!;
    // ALWAYS canonical density. The band thins by stride below — see `strideFor` for why that
    // difference is load-bearing rather than cosmetic.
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
      spacingScale: 1,
    });
    const stride = strideFor(band, this.preset.scatterThin);
    // Felling is per (chunk, index), and `index` below is the position in this same unfiltered output —
    // which is why the LOD stride had to become an index stride rather than a wider spacing. Under the
    // old scheme these indices would name different trees at different distances.
    const gone = kind === "tree" ? this.felled.get(key) : undefined;

    const meshes: InstancedMesh[] = [];
    // Group by variant: one InstancedMesh per model, not per instance.
    const byVariant = new Map<number, Placement[]>();
    {
      for (let index = 0; index < instances.length; index++) {
        // The subset. Index-based rather than random so the kept set is a pure function of the
        // band, which is what lets a chunk be rebuilt into a different band without the trees
        // that stay visible appearing to move.
        if (index % stride !== 0) continue;
        // Cut down. Checked against the FULL index, so a tree stays felled at every quality tier and
        // in every distance band.
        if (gone?.has(index)) continue;
        const inst = instances[index]!;
        // Clearance. ADR 0015 lists "no notion of clearance around buildings" as a known
        // limitation; a settlement's levelled pad is what makes it acute — trees standing on a
        // building site read as a bug immediately.
        //
        // Filtered here rather than in `scatter.ts` on purpose: every random value in a scatter
        // chunk is drawn UNCONDITIONALLY before any rejection, so that changing a density does
        // not shift the stream and move every tree downstream. Rejecting a candidate after the
        // fact preserves that, and clearance stays a rendering concern rather than becoming part
        // of the generator's contract.
        if (this.excludes?.(inst.x, inst.z)) continue;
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

      // Saplings, appended after the generated set and deliberately outside every filter above: no
      // stride, because a planted tree must not thin with distance; no clearance test, because a
      // settlement's pad is not somewhere a forester can be told to plant in the first place (the zone
      // rules see to that) and silently dropping one would read as the job doing nothing.
      if (kind === "tree") {
        for (const sapling of this.planted.get(key) ?? []) {
          const list = byVariant.get(sapling.variant);
          const placement: Placement = {
            x: sapling.x,
            z: sapling.z,
            rotation: sapling.rotation,
            scale: sapling.scale,
          };
          if (list) list.push(placement);
          else byVariant.set(sapling.variant, [placement]);
        }
      }

      const ground = this.ground;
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
