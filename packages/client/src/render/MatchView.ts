import type { Camera, Vector3 } from "three";
import { sampleHeight } from "@blico/shared";
import { TerrainView, type TerrainViewOpts } from "./TerrainView";
import type { GroundSampler } from "./core/models";
import { UnitLayer, type UnitView } from "./units/unitLayer";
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
export interface MatchViewOpts extends TerrainViewOpts {
  /** Player slot to hex colour. */
  colours: ReadonlyMap<number, number>;
  /** Colour for selection rings and order markers. */
  selectionColour: number;
  /** Selection ring radius in metres. */
  selectionRadius: number;
}

export class MatchView {
  readonly terrain: TerrainView;
  private readonly units: UnitLayer;
  private readonly rings: SelectionRings;
  private readonly orders: OrderMarkers;
  /** One sampler for the whole match — see the class header. */
  private readonly groundAt: GroundSampler;

  constructor(opts: MatchViewOpts) {
    this.terrain = new TerrainView(opts);
    const field = opts.world.field;
    this.groundAt = (x, z) => sampleHeight(field, x, z);

    this.units = new UnitLayer({ colours: opts.colours });
    this.rings = new SelectionRings({
      colour: opts.selectionColour,
      radius: opts.selectionRadius,
    });
    this.orders = new OrderMarkers({
      colour: opts.selectionColour,
      markerRadius: opts.selectionRadius * 0.8,
    });

    this.terrain.scene.add(this.units.group);
    this.terrain.scene.add(this.rings.group);
    this.terrain.scene.add(this.orders.group);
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
    this.units.dispose();
    this.terrain.dispose();
  }
}
