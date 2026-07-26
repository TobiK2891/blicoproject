import type { Camera, Vector3 } from "three";
import { padBounds, terrainHeightAt, type BuildPad } from "@blico/shared";
import { TerrainView, type TerrainViewOpts } from "./TerrainView";
import type { GroundSampler } from "./core/models";
import { UnitLayer, type UnitView } from "./units/unitLayer";
import { SettlementLayer, type SettlementView } from "./units/settlementLayer";
import { FogMask, FOG_DIM, FOG_MASK_COLOUR } from "./fog/fogMask";
import { patchFogMaterial } from "./fog/fogShader";
import {
  OrderMarkers,
  SelectionRings,
  type OrderMarker,
} from "./units/groundMarkers";

/**
 * The whole in-match scene: terrain, water and vegetation from `TerrainView`, plus units,
 * selection rings and order markers.
 *
 * Owns no camera and registers no input listeners, exactly like `TerrainView` — the Solid
 * component keeps the camera and feeds this. That separation is what lets the camera work,
 * the picking and the rendering be reasoned about and tested apart from one another.
 *
 * ## The single ground sampler
 *
 * There is ONE `groundAt` in a match, and everything vertical goes through it: unit
 * placement, selection rings, order markers. When build pads arrive it becomes
 * `terrainHeightAt(field, pads, x, z)` and that is a one-line change — which is the whole
 * reason `pads.ts` was written to take the pad list as an argument rather than to own it.
 */
export interface MatchViewOpts extends Omit<TerrainViewOpts, "patchWorldMaterial"> {
  /** Player slot to hex colour. */
  colours: ReadonlyMap<number, number>;
  /** Colour for selection rings and order markers. */
  selectionColour: number;
  /** Selection ring radius in metres. */
  selectionRadius: number;
  /** Raster size, for the fog mask. Must equal the heightfield's. */
  size: number;
  /** Map extent in metres. */
  extent: number;
}

export class MatchView {
  readonly terrain: TerrainView;
  /** The fog mask, exposed so the minimap can composite the very same overlay. */
  readonly fog: FogMask;
  private readonly units: UnitLayer;
  private readonly settlements: SettlementLayer;
  private readonly rings: SelectionRings;
  private readonly orders: OrderMarkers;
  /**
   * The one ground sampler for the whole match — see the class header.
   *
   * Goes through `terrainHeightAt`, the same function the simulation's `unitHeightAt` uses, so
   * the renderer and the simulation cannot disagree about where the ground is. `pads` is read
   * from a mutable field rather than captured, so `setPads` updates every consumer at once.
   */
  private readonly groundAt: GroundSampler;
  private pads: readonly BuildPad[] = [];

  constructor(opts: MatchViewOpts) {
    this.fog = new FogMask({
      size: opts.size,
      extent: opts.extent,
      colour: FOG_MASK_COLOUR,
      dim: FOG_DIM,
    });
    // The single funnel: `TerrainView` calls this for the terrain material, both water instances
    // and every scatter proto material. The predecessor let each layer opt in individually and
    // three of them silently never did.
    this.terrain = new TerrainView({
      ...opts,
      patchWorldMaterial: (material, role) => patchFogMaterial(material, this.fog, role),
    });
    const field = opts.world.field;
    this.groundAt = (x, z) => terrainHeightAt(field, this.pads, x, z);

    this.units = new UnitLayer({ colours: opts.colours });
    this.settlements = new SettlementLayer(opts.colours);
    this.rings = new SelectionRings({
      colour: opts.selectionColour,
      radius: opts.selectionRadius,
    });
    this.orders = new OrderMarkers({
      colour: opts.selectionColour,
      markerRadius: opts.selectionRadius * 0.8,
    });

    this.terrain.scene.add(this.units.group);
    this.terrain.scene.add(this.settlements.group);
    this.terrain.scene.add(this.rings.group);
    this.terrain.scene.add(this.orders.group);
  }

  /**
   * Adopt a new pad list: relevel the terrain, clear vegetation from the sites, redraw.
   *
   * Called when the simulation's settlement count changes. Everything downstream of the pads has
   * to move together — the chunk mesh, the scatter, the ground sampler — because a pad that
   * reached only one of them would show as trees hovering, or a building sunk into a hillside.
   */
  setPads(pads: readonly BuildPad[], settlements: readonly SettlementView[]): void {
    const previous = this.pads;
    this.pads = pads;

    // Rebuild only the chunks the NEW pads touch. Existing ones already reflect their own pad,
    // so re-marking the whole map would rebuild hundreds of chunks for one building.
    const field = this.terrain.field;
    for (let k = previous.length; k < pads.length; k++) {
      const bounds = padBounds(pads[k]!);
      const cell = field.cellSize;
      this.terrain.invalidateRegion(
        Math.max(0, Math.floor(bounds.minX / cell) - 2),
        Math.max(0, Math.floor(bounds.minZ / cell) - 2),
        Math.min(field.size - 1, Math.ceil(bounds.maxX / cell) + 2),
        Math.min(field.size - 1, Math.ceil(bounds.maxZ / cell) + 2),
      );
    }
    // The scatter has to be told both things at once: where the ground is now, and where nothing
    // may grow. It drops every built chunk and rebuilds lazily, which is heavier than the terrain
    // invalidation but happens a handful of times per match.
    this.terrain.setScatterGround(this.groundAt, (x, z) => this.insidePad(x, z));
    this.settlements.set(settlements);
  }

  /** True inside any pad's flat footprint — where a settlement stands. */
  private insidePad(x: number, z: number): boolean {
    for (const pad of this.pads) {
      // The FLAT part only, not the blend skirt: trees on the ramp are correct and make the
      // levelling read as deliberate rather than as a bald patch.
      if (
        x >= pad.x - pad.halfX &&
        x <= pad.x + pad.halfX &&
        z >= pad.z - pad.halfZ &&
        z <= pad.z + pad.halfZ
      ) {
        return true;
      }
    }
    return false;
  }

  get scene() {
    return this.terrain.scene;
  }

  get renderer() {
    return this.terrain.renderer;
  }

  /** Interpolated world positions from the last frame, keyed by unit id. */
  get unitPositions(): ReadonlyMap<number, { x: number; y: number; z: number }> {
    return this.units.positions;
  }

  loadModels(): Promise<void> {
    return this.terrain.loadModels();
  }

  buildAll(): void {
    this.terrain.buildAll();
  }

  resize(width: number, height: number): void {
    this.terrain.resize(width, height);
  }

  /**
   * Place this frame's units and markers.
   *
   * `units` must already be filtered to what the local player may see — no layer below
   * here reads the fog, so a hidden unit must simply not be in the array.
   */
  setFrame(
    units: readonly UnitView[],
    alpha: number,
    selected: readonly { x: number; z: number }[],
    orders: readonly OrderMarker[],
  ): void {
    this.units.update(units, alpha, this.groundAt);
    this.rings.update(selected, this.groundAt);
    this.orders.update(orders, this.groundAt);
  }

  render(camera: Camera, focus: Vector3, elapsedSeconds: number): void {
    this.terrain.render(camera, focus, elapsedSeconds);
  }

  dispose(): void {
    this.orders.dispose();
    this.rings.dispose();
    this.settlements.dispose();
    this.units.dispose();
    this.fog.dispose();
    this.terrain.dispose();
  }
}
