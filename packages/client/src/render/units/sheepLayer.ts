import { Group, type InstancedMesh, type Material } from "three";
import {
  buildInstances,
  loadPosedProto,
  type GroundSampler,
  type ModelProto,
  type Placement,
} from "../core/models";
import { sheepUrl } from "./catalogue";
import type { WorldMaterialRole } from "../TerrainView";

/**
 * The flock on a pasture: ten sheep per shepherd working it.
 *
 * ## Nothing here is state
 *
 * A sheep is not a unit, not a family and not a record. It is what a MEADOW WITH A SHEPHERD ON IT looks
 * like, derived from two numbers the simulation already has — the zone's cells and how many families are
 * herding it — the same way a tree is what tree density looks like (ADR 0015). Take the shepherd off and
 * the flock is gone on the next tick, with nothing to clean up.
 *
 * Ten per shepherd because that is the number the design asks for, and because it is what makes a
 * pasture's staffing visible at a glance: one shepherd is a huddle, three is a flock spread over the
 * whole meadow.
 *
 * ## They stand still, and that is a decision
 *
 * The GLB is skinned and carries an idle and a jump clip, so animating them was available. It was not
 * taken: through the character path each sheep would be a skeleton clone plus a mixer plus two draws, and
 * thirty of them would cost what thirty villagers cost — for an animal in the middle distance that is not
 * doing anything. Frozen in its rest pose (`loadPosedProto`) the whole flock is two instanced draws and no
 * per-frame work. If they ever need to graze, the cheap version is a per-sheep offset driven from the
 * client clock, not a mixer each.
 *
 * ## Positions are hashed, not random
 *
 * A `Math.random` scatter would move every sheep whenever the flock was rebuilt — which happens whenever a
 * shepherd is hired anywhere — and two windows would disagree about where the flock was. A hash of the
 * cell and the index is stable across frames, across rebuilds and across peers, and needs no seeded
 * stream imported from the simulation.
 */

/** Sheep drawn per shepherd assigned to the pasture. */
export const SHEEP_PER_SHEPHERD = 10;

/** Withers height in metres. A sheep is a small animal and reads wrong at villager scale. */
const SHEEP_HEIGHT_M = 0.9;

/** Margin kept from a cell's edge, as a fraction of the cell, so a sheep stands inside its square. */
const CELL_INSET = 0.2;

/** A pasture to populate: its cells, and how many shepherds work it. */
export interface Pasture {
  cells: readonly number[];
  shepherds: number;
}

export class SheepLayer {
  readonly group = new Group();
  private proto: ModelProto | null = null;
  private meshes: InstancedMesh[] = [];
  private readonly span: number;
  private readonly cellSize: number;
  private readonly patch: ((material: Material, role: WorldMaterialRole) => void) | undefined;
  private patched = false;
  private pastures: readonly Pasture[] = [];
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

  async load(): Promise<void> {
    this.proto = await loadPosedProto(sheepUrl());
    if (this.proto && this.ground) this.set(this.pastures, this.ground);
  }

  /** Replace every flock. Call when a pasture's staffing or cells change, never per frame. */
  set(pastures: readonly Pasture[], ground: GroundSampler): void {
    this.pastures = pastures;
    this.ground = ground;
    this.clear();
    const proto = this.proto;
    if (!proto) return;

    // The sheep's own two materials, kept as authored — white fleece and a black face, which is the one
    // place in the set where the two-tone palette means something other than a player's colour. Patched
    // once, and through the same funnel as everything else: a flock on unexplored ground draws nothing.
    if (!this.patched) {
      this.patched = true;
      for (const sub of proto.submeshes) this.patch?.(sub.material, "scatter");
    }

    const placements: Placement[] = [];
    for (const pasture of pastures) {
      const wanted = pasture.shepherds * SHEEP_PER_SHEPHERD;
      if (wanted <= 0 || pasture.cells.length === 0) continue;
      for (let k = 0; k < wanted; k++) {
        // Spread over the whole pasture by stepping through its cells, so a flock grows outward with the
        // ground rather than piling into the first cell. A pasture with fewer cells than sheep simply gets
        // more than one per cell, which is what a crowded pen looks like.
        const cell = pasture.cells[(k * 7 + 3) % pasture.cells.length]!;
        placements.push(this.spotIn(cell, k));
      }
    }
    if (placements.length === 0) return;

    this.meshes = buildInstances(placements, proto, ground, {
      targetHeight: SHEEP_HEIGHT_M,
      // No shadows: thirty small animals would be thirty shadow-map draws for a contact shadow smaller
      // than one terrain vertex spacing.
      shadows: false,
    });
    for (const mesh of this.meshes) this.group.add(mesh);
  }

  /**
   * Where one sheep stands inside a cell, and which way it faces.
   *
   * A cheap integer mix of the cell and the index. Deterministic, so the flock does not twitch when it is
   * rebuilt, and identical on every peer without a seeded stream — nothing here reaches the simulation, so
   * the only property that matters is that it never changes.
   */
  private spotIn(cell: number, index: number): Placement {
    const zi = cell % this.span;
    const zj = (cell - zi) / this.span;
    const mix = (cell * 2654435761 + index * 40503) >>> 0;
    const fx = ((mix >>> 8) & 0xff) / 255;
    const fz = ((mix >>> 16) & 0xff) / 255;
    const yaw = ((mix >>> 24) & 0xff) / 255;
    const usable = 1 - 2 * CELL_INSET;
    return {
      x: (zi + CELL_INSET + fx * usable) * this.cellSize,
      z: (zj + CELL_INSET + fz * usable) * this.cellSize,
      rotation: yaw * Math.PI * 2,
      // A little variation in size, because a flock of identical animals reads as a copy-paste.
      scale: 0.9 + ((mix & 0xff) / 255) * 0.25,
    };
  }

  private clear(): void {
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      // The GEOMETRY is the proto's, shared by every instanced mesh built from it, so disposing it here
      // would empty the flock the next time one was built. Only the InstancedMesh itself is dropped.
      mesh.dispose();
    }
    this.meshes = [];
  }

  dispose(): void {
    this.clear();
    this.proto = null;
  }
}
