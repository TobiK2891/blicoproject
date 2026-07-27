import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  type Material,
} from "three";
import { ZoneKind } from "@blico/shared";
import type { GroundSampler } from "../core/models";
import type { WorldMaterialRole } from "../TerrainView";

/**
 * The brushed zones, drawn flat on the ground.
 *
 * ## One geometry per kind, not one quad per cell
 *
 * A settlement's zones cover several hundred cells and change on every brush stroke. A mesh per cell
 * would be hundreds of draw calls for a translucent tint; instead every cell of one kind becomes two
 * triangles in a single `BufferGeometry`, so the whole overlay is at most one draw call per kind — six.
 *
 * Rebuilt wholesale when the zones change rather than edited in place. A stroke changes an arbitrary
 * subset of cells, so an incremental update would need a per-cell index, and rebuilding a few thousand
 * vertices takes well under a millisecond against the ~1 s between strokes.
 *
 * ## It follows the ground, and it is not part of the fog
 *
 * Each corner is sampled from the same `GroundSampler` the buildings use, so the tint lies on a
 * hillside instead of slicing through it, and it is lifted a few centimetres to stay clear of the
 * terrain it covers.
 *
 * The materials go through `patchWorldMaterial` like every other world material, and that is
 * deliberate even though a zone cannot leak anything: a player's own zones are their own knowledge, so
 * dimming them under unexplored fog is harmless — but routing them through the one funnel is what
 * keeps "everything this view draws is patched" true rather than nearly true (ADR 0021).
 */

/** Metres above the ground, so the tint never z-fights the terrain it lies on. */
const LIFT_M = 0.15;

/**
 * Tint per zone kind.
 *
 * Chosen to say what the zone is FOR at a glance rather than to be pretty: green for the two that
 * grow things, a warm red for felling because it removes them, blue for water, gold for a field and
 * pale green for pasture. Distinguishable without reading the panel, which is the whole job of a
 * ground overlay.
 */
const ZONE_COLOR: Record<number, number> = {
  [ZoneKind.Foraging]: 0x6fbf5f,
  [ZoneKind.Deforestation]: 0xc4614a,
  [ZoneKind.Reforestation]: 0x2f8f4f,
  [ZoneKind.Fishing]: 0x4a8fc4,
  [ZoneKind.Agriculture]: 0xc9a227,
  [ZoneKind.Meadow]: 0x9fd08a,
};

export interface ZoneCells {
  kind: number;
  /** Navigation cell indices. */
  cells: readonly number[];
}

export class ZoneOverlay {
  readonly group = new Group();
  private readonly meshes = new Map<number, Mesh>();
  private readonly size: number;
  private readonly cellSize: number;
  private readonly patch: ((m: Material, r: WorldMaterialRole) => void) | undefined;

  constructor(opts: {
    size: number;
    cellSize: number;
    patchWorldMaterial?: (material: Material, role: WorldMaterialRole) => void;
  }) {
    this.size = opts.size;
    this.cellSize = opts.cellSize;
    this.patch = opts.patchWorldMaterial;
    // Drawn after the terrain and before the water, so a fishing zone reads as being under the
    // surface rather than painted on top of it.
    this.group.renderOrder = 1;
  }

  /** Replace every zone. Call on change, never per frame. */
  set(zones: readonly ZoneCells[], ground: GroundSampler): void {
    const byKind = new Map<number, number[]>();
    for (const zone of zones) {
      const list = byKind.get(zone.kind);
      if (list) list.push(...zone.cells);
      else byKind.set(zone.kind, [...zone.cells]);
    }

    // Drop the kinds that no longer have any cells, so erasing a whole zone removes its mesh rather
    // than leaving an empty one behind.
    for (const [kind, mesh] of this.meshes) {
      if (byKind.has(kind)) continue;
      this.group.remove(mesh);
      mesh.geometry.dispose();
      this.meshes.delete(kind);
    }

    for (const [kind, cells] of byKind) {
      const geometry = this.buildGeometry(cells, ground);
      const existing = this.meshes.get(kind);
      if (existing) {
        // Geometry swapped, material kept: the material was patched with the fog once and rebuilding
        // it per stroke would re-patch it every second and leak uniforms.
        existing.geometry.dispose();
        existing.geometry = geometry;
        continue;
      }
      const material = new MeshBasicMaterial({
        color: ZONE_COLOR[kind] ?? 0xffffff,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        // Both faces: a cell on a steep slope can end up facing away once its corners are sampled
        // independently, and a zone with holes in it reads as a bug.
        side: DoubleSide,
      });
      this.patch?.(material, "terrain");
      const mesh = new Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.meshes.set(kind, mesh);
      this.group.add(mesh);
    }
  }

  /** Two triangles per cell, each corner seated on the ground. */
  private buildGeometry(cells: readonly number[], ground: GroundSampler): BufferGeometry {
    const positions = new Float32Array(cells.length * 6 * 3);
    let at = 0;
    const put = (x: number, z: number): void => {
      positions[at++] = x;
      positions[at++] = ground(x, z) + LIFT_M;
      positions[at++] = z;
    };
    for (const cell of cells) {
      const i = cell % this.size;
      const j = (cell - i) / this.size;
      const x0 = i * this.cellSize;
      const z0 = j * this.cellSize;
      const x1 = x0 + this.cellSize;
      const z1 = z0 + this.cellSize;
      put(x0, z0);
      put(x1, z0);
      put(x1, z1);
      put(x0, z0);
      put(x1, z1);
      put(x0, z1);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    return geometry;
  }

  dispose(): void {
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      (mesh.material as Material).dispose();
    }
    this.meshes.clear();
    this.group.clear();
  }
}
