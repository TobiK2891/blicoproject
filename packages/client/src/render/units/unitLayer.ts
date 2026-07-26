import { Group, InstancedMesh, Object3D } from "three";
import type { GroundSampler, ModelProto } from "../core/models";
import { createSettlerProto, disposeProto } from "./settlerProto";

/**
 * Draws units: one `InstancedMesh` per submesh per player colour, rebuilt per frame.
 *
 * `buildInstances` from `models.ts` is deliberately NOT reused. It bakes a fixed matrix
 * per placement once, which is exactly right for trees and exactly wrong for units — they
 * move every frame. But the `ModelProto` shape IS reused, so geometry, material grouping
 * and the instancing story are identical to the scatter layer's rather than a second way
 * of drawing things.
 *
 * ## `y` is sampled, never interpolated
 *
 * The x/z position lerps between ticks; the height does not. Lerping `y` across a 16 m
 * cell cuts the corner straight through a ridge, so a unit walking over a crest visibly
 * sinks into it. Sampling the heightfield at the interpolated x/z instead puts the unit on
 * the surface the simulation agrees it stands on (ADR 0009). One bilinear sample per unit
 * per frame — a few thousand per second at any realistic unit count.
 *
 * ## This layer never reads the fog
 *
 * `update` is handed a list that is already visibility-filtered. Hidden units are absent
 * from the array, not tinted: a fog-coloured silhouette is still an intel leak, and the
 * predecessor's fog bugs all came from each layer deciding for itself.
 */

/** World height of the settler placeholder, in metres. */
export const SETTLER_VISUAL_HEIGHT = 7;

/** Instance capacity to start with, per colour. Doubles on demand. */
const INITIAL_CAPACITY = 8;

export interface UnitView {
  id: number;
  owner: number;
  /** Position this tick. */
  x: number;
  z: number;
  /** Position last tick, for interpolation. */
  prevX: number;
  prevZ: number;
}

interface ColourBucket {
  proto: ModelProto;
  meshes: InstancedMesh[];
  capacity: number;
}

export interface UnitLayerOpts {
  /** Player slot to hex colour. */
  colours: ReadonlyMap<number, number>;
}

export class UnitLayer {
  readonly group = new Group();
  private readonly buckets = new Map<number, ColourBucket>();
  private readonly colours: ReadonlyMap<number, number>;
  private readonly dummy = new Object3D();
  /** Interpolated world positions from the last `update`, for picking and rings. */
  private readonly resolved = new Map<number, { x: number; y: number; z: number }>();

  constructor(opts: UnitLayerOpts) {
    this.colours = opts.colours;
    // Units must not be occluded by their own selection ring or by water fog, and they are
    // small — drawing them after the world keeps them legible.
    this.group.renderOrder = 2;
  }

  /** Interpolated positions from the most recent frame. Keyed by unit id. */
  get positions(): ReadonlyMap<number, { x: number; y: number; z: number }> {
    return this.resolved;
  }

  private bucketFor(owner: number): ColourBucket {
    let bucket = this.buckets.get(owner);
    if (bucket) return bucket;
    const colour = this.colours.get(owner) ?? 0xcccccc;
    const proto = createSettlerProto(colour);
    bucket = { proto, meshes: [], capacity: 0 };
    this.buckets.set(owner, bucket);
    this.grow(bucket, INITIAL_CAPACITY);
    return bucket;
  }

  private grow(bucket: ColourBucket, capacity: number): void {
    for (const mesh of bucket.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    bucket.meshes = [];
    for (const sub of bucket.proto.submeshes) {
      const mesh = new InstancedMesh(sub.geometry, sub.material, capacity);
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      // Units move every frame, so three must not cache a bounding volume for culling.
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      bucket.meshes.push(mesh);
    }
    bucket.capacity = capacity;
  }

  /**
   * Place every unit for this frame.
   *
   * `units` must already be filtered to what the local player may see.
   */
  update(units: readonly UnitView[], alpha: number, groundAt: GroundSampler): void {
    // Group by owner without allocating a Map per frame: buckets persist, counts reset.
    for (const bucket of this.buckets.values()) {
      for (const mesh of bucket.meshes) mesh.count = 0;
    }
    this.resolved.clear();

    const perOwner = new Map<number, number>();
    for (const unit of units) {
      const bucket = this.bucketFor(unit.owner);
      const index = perOwner.get(unit.owner) ?? 0;
      if (index >= bucket.capacity) this.grow(bucket, bucket.capacity * 2);

      const x = unit.prevX + (unit.x - unit.prevX) * alpha;
      const z = unit.prevZ + (unit.z - unit.prevZ) * alpha;
      const y = groundAt(x, z);
      this.resolved.set(unit.id, { x, y, z });

      const scale = SETTLER_VISUAL_HEIGHT / bucket.proto.height;
      this.dummy.position.set(x, y, z);
      // Upright, never aligned to the terrain normal: a 16 m raster normal makes units
      // visibly tip and rock as they cross cell boundaries.
      this.dummy.rotation.set(0, this.yawFor(unit), 0);
      this.dummy.scale.set(scale, scale, scale);
      this.dummy.updateMatrix();
      for (const mesh of bucket.meshes) {
        mesh.setMatrixAt(index, this.dummy.matrix);
        mesh.count = index + 1;
      }
      perOwner.set(unit.owner, index + 1);
    }

    for (const bucket of this.buckets.values()) {
      for (const mesh of bucket.meshes) mesh.instanceMatrix.needsUpdate = true;
    }
  }

  /**
   * Facing, from the direction of travel.
   *
   * `Math.atan2` is fine here: CLAUDE.md invariant 4 restricts SIMULATION maths, and
   * facing is not simulation state — no rule reads it. The editor's brush ring already
   * uses trigonometry for the same reason.
   */
  private yawFor(unit: UnitView): number {
    const dx = unit.x - unit.prevX;
    const dz = unit.z - unit.prevZ;
    if (dx === 0 && dz === 0) return this.lastYaw.get(unit.id) ?? 0;
    const yaw = Math.atan2(dx, dz);
    this.lastYaw.set(unit.id, yaw);
    return yaw;
  }

  /** Remembered facing, so a unit that stops does not snap back to north. */
  private readonly lastYaw = new Map<number, number>();

  dispose(): void {
    for (const bucket of this.buckets.values()) {
      for (const mesh of bucket.meshes) {
        this.group.remove(mesh);
        mesh.dispose();
      }
      disposeProto(bucket.proto);
    }
    this.buckets.clear();
    this.resolved.clear();
    this.lastYaw.clear();
  }
}
