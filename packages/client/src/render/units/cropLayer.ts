import { Group, MeshStandardMaterial, type InstancedMesh, type Material } from "three";
import { FieldStage, type FieldStageId } from "@blico/shared";
import {
  buildInstances,
  loadProto,
  type GroundSampler,
  type ModelProto,
  type Placement,
} from "../core/models";
import { cropUrl } from "./catalogue";
import type { WorldMaterialRole } from "../TerrainView";

/**
 * The crop standing in a field, in the two stages a parcel has.
 *
 * ## Two variants, and the stage picks one
 *
 * `Wheat.low` is young shoots ~0.4 m tall; `Wheat.high` is headed grain at ~1.2 m. A parcel shows the
 * first while it is `Sown`, the second while it is `Ripe`, and nothing at all while it is `Unsown` — so
 * the farmer's two visits are the two moments the ground changes, and the minute of ripening in between
 * is the colour and the height changing. There is no third state and no interpolation: the simulation's
 * field has exactly these three, and inventing a growth curve here would draw a state no rule has.
 *
 * ## One bucket per (zone, stage), and that is a correctness matter now
 *
 * This used to keep one batch per stage for the whole match and rebuild ALL of it whenever anything moved.
 * That was affordable while a stage belonged to a whole field: a field changes three times per ~160 s
 * cycle. It stopped being affordable the moment a field held several parcels running on their own clocks —
 * a large field would change several times a minute, and every change re-tiled every field in the match at
 * four ground samples per tile.
 *
 * So a bucket is keyed by `(zoneId, stage)` and carries a fingerprint of its cells. A parcel ripening
 * rebuilds the two buckets of ITS field and nothing else. Per (zone, stage) rather than per parcel
 * deliberately: per parcel would bound the rebuild even tighter and cost one draw call per strip, and a
 * field may hold eighty-one of them.
 *
 * ## Colour comes from here, not from the asset
 *
 * Both GLBs are authored in the set's neutral `GrayLight`, like everything else, so green and gold are
 * this layer's decision. Constructed rather than cloned, for the reason `tint.ts` gives: a constructed
 * material is order-independent and cannot inherit a stray property from whichever GLB loaded first.
 *
 * ## Four tiles per zone cell
 *
 * The asset is a 4 m square and a zone cell is 8 m, so a cell is exactly four tiles and a field of any
 * shape tiles with no gap and no overlap. That is the whole reason the crop is authored at 4 m.
 *
 * Each tile sits at the LOWEST of its four corners. A 4 m plate on sloping ground either floats at one
 * corner or buries the opposite one, and burying is invisible while floating is not — a crop with
 * daylight under it reads as a bug, where one planted slightly deep reads as a crop.
 */

/**
 * One PARCEL to draw: whose field it belongs to, its cells, and what is growing in them.
 *
 * The zone id is what lets the layer bucket, and it is carried rather than derived because the caller
 * already knows it and the cells alone could not say which field they came from.
 */
export interface CropField {
  zoneId: number;
  cells: readonly number[];
  stage: FieldStageId;
}

/** Authored tile size in metres. Half a zone cell, which is what makes four tiles fill one cell. */
const TILE_M = 4;

/** Young shoots, and grain ready to cut. */
const SOWN_COLOUR = 0x6f9a48;
const RIPE_COLOUR = 0xd9b45a;

/** The tiles of one (zone, stage), and the cell set they were built from. */
interface Bucket {
  meshes: InstancedMesh[];
  /** Cheap mix of the cells, so an unchanged bucket is recognised without comparing lists. */
  fingerprint: number;
}

export class CropLayer {
  readonly group = new Group();
  private readonly protos = new Map<FieldStageId, ModelProto>();
  private readonly materials = new Map<FieldStageId, Material>();
  private readonly buckets = new Map<string, Bucket>();
  private readonly span: number;
  private readonly cellSize: number;
  private readonly patch: ((material: Material, role: WorldMaterialRole) => void) | undefined;
  /** The last fields set, so the load finishing can redraw without the caller having to say it again. */
  private fields: readonly CropField[] = [];
  private ground: GroundSampler | null = null;

  constructor(opts: {
    /** The ZONE raster: cells per axis, and 8 m per cell. */
    span: number;
    cellSize: number;
    patchWorldMaterial?: (material: Material, role: WorldMaterialRole) => void;
  }) {
    this.span = opts.span;
    this.cellSize = opts.cellSize;
    this.patch = opts.patchWorldMaterial;
  }

  /**
   * Load both variants.
   *
   * Tolerates a missing GLB the way every other model path does — a stage with no proto draws nothing,
   * so half an asset set costs half the crop rather than the match.
   */
  async load(): Promise<void> {
    const wanted: [FieldStageId, string][] = [
      [FieldStage.Sown, cropUrl("low")],
      [FieldStage.Ripe, cropUrl("high")],
    ];
    await Promise.all(
      wanted.map(async ([stage, url]) => {
        const proto = await loadProto(url);
        if (proto) this.protos.set(stage, proto);
      }),
    );
    if (this.ground) this.set(this.fields, this.ground);
  }

  /**
   * Bring the crop in line with `fields`, one parcel per entry.
   *
   * Rebuilds only the buckets whose cells actually moved, and drops the ones nothing sent this time. The
   * caller may hand the same list back every tick: an unchanged field costs `fields.length` integer mixes.
   */
  set(fields: readonly CropField[], ground: GroundSampler): void {
    this.fields = fields;
    this.ground = ground;
    const seat = sunken(ground);

    // Group the parcels into buckets first, because a bucket's fingerprint is over the cells of every
    // parcel of that field at that stage — and two parcels of one field ripening a minute apart have to
    // land in the same batch or the field is two draw calls per stage.
    const wanted = new Map<string, { stage: FieldStageId; cells: number[] }>();
    for (const field of fields) {
      if (field.cells.length === 0) continue;
      const key = `${field.zoneId}:${field.stage}`;
      const entry = wanted.get(key);
      if (entry) entry.cells.push(...field.cells);
      else wanted.set(key, { stage: field.stage, cells: [...field.cells] });
    }

    for (const [key, bucket] of this.buckets) {
      if (!wanted.has(key)) {
        this.dropBucket(bucket);
        this.buckets.delete(key);
      }
    }

    for (const [key, entry] of wanted) {
      const proto = this.protos.get(entry.stage);
      if (!proto) continue;
      const fingerprint = mixCells(entry.cells);
      const existing = this.buckets.get(key);
      if (existing && existing.fingerprint === fingerprint) continue;
      if (existing) this.dropBucket(existing);

      const placements: Placement[] = [];
      for (const cell of entry.cells) this.tilesFor(cell, placements);
      const material = this.materialFor(entry.stage);
      const meshes = buildInstances(placements, proto, seat, {
        // The authored size. Dividing the proto's own height by itself is scale 1, which is what a 4 m
        // tile has to be drawn at for four of them to fill an 8 m cell — this is a footprint decision
        // wearing a height parameter's clothes, hence the comment.
        targetHeight: proto.height,
        // No shadows. A field is hundreds of tiles and each one would be a shadow-map draw, for a crop
        // whose own shadow is a texture-sized detail on ground that is already shaded.
        shadows: false,
      });
      for (const mesh of meshes) {
        mesh.material = material;
        this.group.add(mesh);
      }
      this.buckets.set(key, { meshes, fingerprint });
    }
  }

  /**
   * The four tiles of one zone cell, each turned a quarter turn out of step with its neighbours.
   *
   * The rotation is a hash of the cell and the quadrant rather than a random draw, so it is stable
   * across frames and identical on every peer without needing a seeded stream. Quarter turns only: the
   * tile is a square, so any other angle would leave its corners over the neighbouring tile.
   */
  private tilesFor(cell: number, out: Placement[]): void {
    const zi = cell % this.span;
    const zj = (cell - zi) / this.span;
    const x0 = zi * this.cellSize;
    const z0 = zj * this.cellSize;
    const half = TILE_M / 2;
    for (let quad = 0; quad < 4; quad++) {
      const x = x0 + half + (quad % 2) * TILE_M;
      const z = z0 + half + (quad < 2 ? 0 : 1) * TILE_M;
      // A cheap integer mix, taken mod 4. Any hash would do; what matters is that it depends only on
      // the cell and the quadrant, so it never changes and never differs between windows.
      const turn = (cell * 3 + quad * 7 + zj) % 4;
      out.push({ x, z, rotation: (turn * Math.PI) / 2, scale: 1 });
    }
  }

  private materialFor(stage: FieldStageId): Material {
    const existing = this.materials.get(stage);
    if (existing) return existing;
    const material = new MeshStandardMaterial({
      color: stage === FieldStage.Ripe ? RIPE_COLOUR : SOWN_COLOUR,
      metalness: 0,
      roughness: 0.6,
    });
    // Through the fog funnel as `scatter`, because that is what a crop is: vegetation standing on the
    // ground, dimmed once explored and absent while unknown. A field the local player has never seen must
    // not show through the fog because somebody else is farming it (invariant 12).
    this.patch?.(material, "scatter");
    this.materials.set(stage, material);
    return material;
  }

  private dropBucket(bucket: Bucket): void {
    for (const mesh of bucket.meshes) {
      this.group.remove(mesh);
      // `mesh.dispose()`, NOT `mesh.geometry.dispose()`. The geometry belongs to the proto and is shared by
      // every instanced mesh ever built from it, so disposing it would leave the next field with no crop at
      // all — and only from the second stage change onward, which is a long way from where it looks wrong.
      mesh.dispose();
    }
  }

  private clear(): void {
    for (const bucket of this.buckets.values()) this.dropBucket(bucket);
    this.buckets.clear();
  }

  /** Instances only. The materials and protos are shared and outlive any one field. */
  dispose(): void {
    this.clear();
    for (const material of this.materials.values()) material.dispose();
    this.materials.clear();
    this.protos.clear();
  }
}

/**
 * A stable integer mix of a cell list.
 *
 * Order-dependent on purpose — the caller assembles the cells in a fixed order, so a mix that ignored order
 * would cost more and say less. Not a cryptographic hash: a collision means one bucket keeps stale geometry
 * for a tick or two, and the cell lists this distinguishes differ by whole strips of fifty.
 */
function mixCells(cells: readonly number[]): number {
  let h = cells.length | 0;
  for (const cell of cells) h = (Math.imul(h, 31) + cell) | 0;
  return h;
}

/**
 * A ground sampler that returns the lowest of the four corners of a tile centred at `(x, z)`.
 *
 * Four samples per tile rather than one. The alternative — one sample at the centre — leaves a tile on a
 * 20 % slope floating 0.4 m at its downhill corner, which at this scale is half the height of a young
 * crop. Cheap: a field is a few hundred tiles and this runs when a stage changes, not per frame.
 */
function sunken(ground: GroundSampler): GroundSampler {
  const half = TILE_M / 2;
  return (x, z) => {
    const a = ground(x - half, z - half);
    const b = ground(x + half, z - half);
    const c = ground(x - half, z + half);
    const d = ground(x + half, z + half);
    return Math.min(Math.min(a, b), Math.min(c, d));
  };
}
