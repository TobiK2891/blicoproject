import { Group, InstancedMesh, Object3D } from "three";
import type { ModelProto } from "../core/models";
import { createSettlementProto, disposeProto } from "./settlerProto";

/**
 * Draws founded settlements: one `InstancedMesh` per submesh per player colour.
 *
 * Much simpler than `UnitLayer` because a settlement never moves. Its matrices are written once
 * per change rather than once per frame, and the whole layer only rebuilds when the settlement
 * list grows — which the caller detects from the simulation's pad count rather than by diffing.
 *
 * Unlike a unit, a settlement sits on ground it levelled itself, so it needs no slope handling:
 * `pad.level` IS its base height, exactly, and by construction.
 */

/** World height of the settlement placeholder, in metres. */
export const SETTLEMENT_VISUAL_HEIGHT = 22;

export interface SettlementView {
  id: number;
  owner: number;
  x: number;
  z: number;
  /** The pad's flat level — the settlement's own base, needing no sampling. */
  level: number;
}

interface ColourBucket {
  proto: ModelProto;
  meshes: InstancedMesh[];
  capacity: number;
}

export class SettlementLayer {
  readonly group = new Group();
  private readonly buckets = new Map<number, ColourBucket>();
  private readonly colours: ReadonlyMap<number, number>;
  private readonly dummy = new Object3D();

  constructor(colours: ReadonlyMap<number, number>) {
    this.colours = colours;
  }

  private bucketFor(owner: number, capacity: number): ColourBucket {
    let bucket = this.buckets.get(owner);
    if (!bucket) {
      bucket = {
        proto: createSettlementProto(this.colours.get(owner) ?? 0xcccccc),
        meshes: [],
        capacity: 0,
      };
      this.buckets.set(owner, bucket);
    }
    if (bucket.capacity < capacity) this.grow(bucket, Math.max(4, capacity));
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
      mesh.receiveShadow = true;
      mesh.count = 0;
      this.group.add(mesh);
      bucket.meshes.push(mesh);
    }
    bucket.capacity = capacity;
  }

  /**
   * Place every settlement.
   *
   * `settlements` must already be visibility-filtered. A remembered settlement stays drawn once
   * seen — unlike a unit — because a levelled pad is terrain, and terrain is what a player is
   * entitled to remember.
   */
  set(settlements: readonly SettlementView[]): void {
    for (const bucket of this.buckets.values()) {
      for (const mesh of bucket.meshes) mesh.count = 0;
    }

    const perOwner = new Map<number, number>();
    // Ensure capacity first, so growing a bucket cannot discard matrices already written.
    const counts = new Map<number, number>();
    for (const s of settlements) counts.set(s.owner, (counts.get(s.owner) ?? 0) + 1);
    for (const [owner, count] of counts) this.bucketFor(owner, count);

    for (const settlement of settlements) {
      const bucket = this.buckets.get(settlement.owner)!;
      const index = perOwner.get(settlement.owner) ?? 0;
      const scale = SETTLEMENT_VISUAL_HEIGHT / bucket.proto.height;
      this.dummy.position.set(settlement.x, settlement.level, settlement.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(scale, scale, scale);
      this.dummy.updateMatrix();
      for (const mesh of bucket.meshes) {
        mesh.setMatrixAt(index, this.dummy.matrix);
        mesh.count = index + 1;
      }
      perOwner.set(settlement.owner, index + 1);
    }

    for (const bucket of this.buckets.values()) {
      for (const mesh of bucket.meshes) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
      }
    }
  }

  dispose(): void {
    for (const bucket of this.buckets.values()) {
      for (const mesh of bucket.meshes) {
        this.group.remove(mesh);
        mesh.dispose();
      }
      disposeProto(bucket.proto);
    }
    this.buckets.clear();
  }
}
