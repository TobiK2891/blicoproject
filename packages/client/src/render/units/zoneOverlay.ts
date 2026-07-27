import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  LineBasicMaterial,
  LineSegments,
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

/** The outline sits a touch higher again, so it reads as an edge rather than blending into the fill. */
const EDGE_LIFT_M = 0.25;

/**
 * Fill opacity.
 *
 * Low, because the fill is not the thing that tells you where the zone is — the OUTLINE is. A heavy
 * translucent wash over hundreds of cells is what made the first version read as a soft blob with no
 * definite edge, which is exactly what a selection must not look like.
 */
const FILL_OPACITY = 0.18;

/**
 * Tint per zone kind.
 *
 * Chosen to say what the zone is FOR at a glance rather than to be pretty: green for the two that
 * grow things, a warm red for felling because it removes them, blue for water, gold for a field and
 * pale green for pasture. Distinguishable without reading the panel, which is the whole job of a
 * ground overlay.
 */
export const ZONE_COLOR: Record<number, number> = {
  [ZoneKind.Foraging]: 0x6fbf5f,
  [ZoneKind.Deforestation]: 0xc4614a,
  [ZoneKind.Reforestation]: 0x2f8f4f,
  [ZoneKind.Fishing]: 0x4a8fc4,
  [ZoneKind.Agriculture]: 0xc9a227,
  [ZoneKind.Meadow]: 0x9fd08a,
};

/**
 * A kind's colour, with one fallback.
 *
 * Exported so the MINIMAP tints a zone the same colour the ground does. Two tables would eventually
 * disagree, and the symptom would be a player learning one colour scheme for the world and another for
 * the panel.
 */
export function zoneColour(kind: number): number {
  return ZONE_COLOR[kind] ?? 0xffffff;
}

export interface ZoneCells {
  kind: number;
  /** Zone cell indices — the 8 m grid. */
  cells: readonly number[];
}

/**
 * Half-width of a tree mark, in metres.
 *
 * A little under half the 8 m zone cell, so two marks in neighbouring cells stay separate and a mark
 * reads as being ON a trunk rather than as a patch of ground.
 */
const MARK_RADIUS_M = 2.2;

/** The mark sits with the outline, above the fill — it is an annotation, not a surface. */
const MARK_LIFT_M = 0.3;

export class ZoneOverlay {
  readonly group = new Group();
  private readonly meshes = new Map<number, Mesh>();
  private readonly edges = new Map<number, LineSegments>();
  /** Tree marks, keyed by the zone kind whose colour they take. */
  private readonly marks = new Map<number, LineSegments>();
  /** The brush cursor: the cells a stroke would take if it ended now. */
  private preview: LineSegments | null = null;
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
      const edge = this.edges.get(kind);
      if (edge) {
        this.group.remove(edge);
        edge.geometry.dispose();
        this.edges.delete(kind);
      }
    }

    for (const [kind, cells] of byKind) {
      const set = new Set(cells);
      const geometry = this.buildGeometry(cells, ground);
      const outline = this.buildOutline(set, ground);
      const existing = this.meshes.get(kind);
      if (existing) {
        // Geometry swapped, material kept: the material was patched with the fog once and rebuilding
        // it per stroke would re-patch it every second and leak uniforms.
        existing.geometry.dispose();
        existing.geometry = geometry;
        const edge = this.edges.get(kind);
        if (edge) {
          edge.geometry.dispose();
          edge.geometry = outline;
        }
        continue;
      }
      const colour = zoneColour(kind);
      const material = new MeshBasicMaterial({
        color: colour,
        transparent: true,
        opacity: FILL_OPACITY,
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

      // The outline, opaque and in the same hue. This is what gives a zone a definite edge — the fill
      // alone is a wash, and a wash has no boundary a player can point at.
      const edgeMaterial = new LineBasicMaterial({ color: colour, transparent: false });
      this.patch?.(edgeMaterial, "terrain");
      const edge = new LineSegments(outline, edgeMaterial);
      edge.frustumCulled = false;
      this.edges.set(kind, edge);
      this.group.add(edge);
    }
  }

  /**
   * The cells the brush would paint right now, outlined in white.
   *
   * This is what makes the brush's SIZE visible. Without it the only feedback is the zone appearing
   * after the stroke has already been sent, so a player has no way to know how wide the brush is until
   * they have used it — and in rectangle mode no way to see what they are about to enclose at all.
   *
   * White rather than the kind's colour: it is a cursor, not a zone, and it has to read as such when it
   * is sitting on top of a zone of the same kind.
   */
  setPreview(cells: readonly number[], ground: GroundSampler): void {
    if (cells.length === 0) {
      if (this.preview) {
        this.group.remove(this.preview);
        this.preview.geometry.dispose();
        (this.preview.material as Material).dispose();
        this.preview = null;
      }
      return;
    }
    const outline = this.buildOutline(new Set(cells), ground);
    if (this.preview) {
      this.preview.geometry.dispose();
      this.preview.geometry = outline;
      return;
    }
    const material = new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 });
    // Deliberately NOT patched with the fog. A cursor is UI, not world — dimming it over unexplored
    // ground would hide the tool the player is holding.
    this.preview = new LineSegments(outline, material);
    this.preview.frustumCulled = false;
    this.preview.renderOrder = 2;
    this.group.add(this.preview);
  }

  /**
   * Mark the individual trees the two forestry zones are about to act on.
   *
   * ## Why a zone tint is not enough here
   *
   * Every other zone kind acts on its GROUND, so its outline says everything: a fishing zone works
   * wherever it is. The two forestry kinds act on individual trees, and their outline says nothing about
   * how many there are — a 64 m felling zone on open grass looks identical to one in a thicket and holds
   * single digits of wood. So the trees themselves are drawn: a mark per trunk still standing in a
   * felling zone, and one per sapling a nursery has put in.
   *
   * Both lists come from the simulation's own functions (`treesOnCells`, `plantedTrees`), so a mark is
   * never in a place the rules disagree with.
   *
   * One geometry per kind rather than one per tree, for the reason the fill gives: a few hundred marks
   * must not be a few hundred draw calls.
   */
  setTreeMarks(
    felling: readonly { x: number; z: number }[],
    planting: readonly { x: number; z: number }[],
    ground: GroundSampler,
  ): void {
    this.setMarkLayer(ZoneKind.Deforestation, felling, ground);
    this.setMarkLayer(ZoneKind.Reforestation, planting, ground);
  }

  private setMarkLayer(
    kind: number,
    points: readonly { x: number; z: number }[],
    ground: GroundSampler,
  ): void {
    const existing = this.marks.get(kind);
    if (points.length === 0) {
      if (existing) {
        this.group.remove(existing);
        existing.geometry.dispose();
        (existing.material as Material).dispose();
        this.marks.delete(kind);
      }
      return;
    }

    const geometry = buildMarks(points, ground);
    if (existing) {
      existing.geometry.dispose();
      existing.geometry = geometry;
      return;
    }
    // Not fog-patched, unlike the fill and the outline. A mark names a tree the player's own family is
    // working on, inside their own settlement — there is nothing here they do not already know, and
    // dimming an annotation makes it unreadable exactly where it is being used.
    const material = new LineBasicMaterial({
      color: zoneColour(kind),
      transparent: true,
      opacity: 0.95,
    });
    const segments = new LineSegments(geometry, material);
    segments.frustumCulled = false;
    segments.renderOrder = 2;
    this.marks.set(kind, segments);
    this.group.add(segments);
  }

  /**
   * The zone's boundary, as line segments.
   *
   * Only the edges where a cell's neighbour is NOT in the same set, which is what makes this the outline
   * of the region rather than a grid over it. Drawing all four edges of every cell would produce a mesh
   * of squares — legible as a grid, useless as a boundary, and four times the vertices.
   */
  private buildOutline(cells: ReadonlySet<number>, ground: GroundSampler): BufferGeometry {
    const points: number[] = [];
    const put = (x: number, z: number): void => {
      points.push(x, ground(x, z) + EDGE_LIFT_M, z);
    };
    for (const cell of cells) {
      const i = cell % this.size;
      const j = (cell - i) / this.size;
      const x0 = i * this.cellSize;
      const z0 = j * this.cellSize;
      const x1 = x0 + this.cellSize;
      const z1 = z0 + this.cellSize;
      // West, east, north, south — each drawn only where the zone actually ends.
      if (!cells.has(cell - 1)) {
        put(x0, z0);
        put(x0, z1);
      }
      if (!cells.has(cell + 1)) {
        put(x1, z0);
        put(x1, z1);
      }
      if (!cells.has(cell - this.size)) {
        put(x0, z0);
        put(x1, z0);
      }
      if (!cells.has(cell + this.size)) {
        put(x0, z1);
        put(x1, z1);
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
    return geometry;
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
    for (const edge of this.edges.values()) {
      edge.geometry.dispose();
      (edge.material as Material).dispose();
    }
    for (const mark of this.marks.values()) {
      mark.geometry.dispose();
      (mark.material as Material).dispose();
    }
    this.marks.clear();
    if (this.preview) {
      this.preview.geometry.dispose();
      (this.preview.material as Material).dispose();
      this.preview = null;
    }
    this.meshes.clear();
    this.edges.clear();
    this.group.clear();
  }
}

/**
 * A diamond per point, as four line segments.
 *
 * A diamond rather than a ring: a circle of any legibility is a dozen segments, and at four the count
 * matters — a wood being cut can hold several hundred marks. The rotated square also reads as deliberate
 * against the axis-aligned zone outline it sits inside.
 */
function buildMarks(
  points: readonly { x: number; z: number }[],
  ground: GroundSampler,
): BufferGeometry {
  const positions = new Float32Array(points.length * 8 * 3);
  let at = 0;
  const put = (x: number, z: number): void => {
    positions[at++] = x;
    positions[at++] = ground(x, z) + MARK_LIFT_M;
    positions[at++] = z;
  };
  for (const point of points) {
    const r = MARK_RADIUS_M;
    const north = { x: point.x, z: point.z - r };
    const east = { x: point.x + r, z: point.z };
    const south = { x: point.x, z: point.z + r };
    const west = { x: point.x - r, z: point.z };
    for (const [a, b] of [
      [north, east],
      [east, south],
      [south, west],
      [west, north],
    ] as const) {
      put(a.x, a.z);
      put(b.x, b.z);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  return geometry;
}
