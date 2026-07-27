import type { Camera, Vector3 } from "three";
import {
  heightWithPads,
  padBounds,
  sampleHeight,
  ZONE_SUBDIV,
  zoneCellSizeOf,
  zoneSizeOf,
  type BuildPad,
  type BuildingKindId,
  type BuildState,
  type Heightfield,
  type PlantedTree,
} from "@blico/shared";
import { TerrainView, type TerrainViewOpts } from "./TerrainView";
import { variantCount } from "./scatter/catalogue";
import type { PlantedPlacement } from "./scatter/scatterLayer";
import type { GroundSampler } from "./core/models";
import { CharacterCatalogue } from "./units/characterCatalogue";
import { CharacterLayer, type CharacterStats, type FigureView } from "./units/characterLayer";
import { SettlerParties, type UnitView } from "./units/settlerParty";
import { BuildingLayer, type BuildingView } from "./units/buildingLayer";
import { fitToGround } from "./units/groundFit";
import { ZoneOverlay, zoneColour, type ZoneCells } from "./units/zoneOverlay";
import { CropLayer, type CropField } from "./units/cropLayer";
import { SheepLayer, type Pasture } from "./units/sheepLayer";
import { FogMask, FOG_DIM, FOG_MASK_COLOUR } from "./fog/fogMask";
import { patchFogMaterial } from "./fog/fogShader";
import { OrderMarkers, SelectionRings, type OrderMarker } from "./units/groundMarkers";

/**
 * The whole in-match scene: terrain, water and vegetation from `TerrainView`, plus units,
 * selection rings and order markers.
 *
 * Owns no camera and registers no input listeners, exactly like `TerrainView` — the Solid
 * component keeps the camera and feeds this. That separation is what lets the camera work,
 * the picking and the rendering be reasoned about and tested apart from one another.
 *
 * ## The single ground sampler, and what it samples
 *
 * There is ONE `groundAt` in a match, and everything vertical goes through it: figures, buildings,
 * selection rings, order markers. It samples **the heightfield the mesh is drawn from** — which is
 * the bake's until a settlement levels pads into a copy, and that copy afterwards.
 *
 * It deliberately does NOT call `terrainHeightAt(bake, pads, …)`, which is the simulation's own
 * elevation truth, and the difference is worth stating because the obvious choice is the wrong one.
 * A pad is a 64 m flat top with a 16 m blend ramp, and the raster's vertices are 16 m apart — so the
 * ramp is spanned by about one vertex. Blending analytically and blending per-vertex then
 * interpolating therefore disagree by METRES at a pad's edge. Measured: objects sat up to 2.58 m off
 * the ground drawn under them even after the mesh learned about pads.
 *
 * The rule that actually matters to a player is "things stand on what I can see", so the renderer
 * samples what it draws. The simulation keeps its own truth, and the two agree everywhere except
 * inside a pad's blend — where the simulation reads elevation for nothing a player can perceive.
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
  /** Character art, shared by every figure. Exposed so the match can warm the roles it expects. */
  readonly characters = new CharacterCatalogue();
  readonly buildings: BuildingLayer;
  private readonly figures: CharacterLayer;
  private readonly parties = new SettlerParties();
  private readonly rings: SelectionRings;
  private readonly zoneLayer: ZoneOverlay;
  private readonly crops: CropLayer;
  private readonly sheep: SheepLayer;
  private readonly orders: OrderMarkers;
  /**
   * The one ground sampler for the whole match — see the class header for what it samples and why.
   *
   * Reads `terrain.field` fresh on every call rather than capturing it: levelling a pad REPLACES that
   * heightfield, so a captured reference would keep answering with the un-levelled bake and put every
   * object back where it was floating.
   */
  private readonly groundAt: GroundSampler;
  /** The nav raster's size — what the minimap and the fog mask are both indexed by. */
  private readonly rasterSize: number;
  private pads: readonly BuildPad[] = [];
  /**
   * The renderer's own copy of the heightfield, with pads levelled into it.
   *
   * Null until the first settlement, so an ordinary match pays nothing for a feature it is not using.
   * See `levelRenderHeights` for why it cannot be the bake's field.
   */
  private renderField: Heightfield | null = null;
  /** The bake's own heights, which the simulation also reads. Never written to. */
  private readonly bakeField: Heightfield;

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
    this.bakeField = opts.world.field;
    this.rasterSize = opts.size;
    this.groundAt = (x, z) => sampleHeight(this.terrain.field, x, z);

    this.figures = new CharacterLayer({ catalogue: this.characters, colours: opts.colours });
    this.buildings = new BuildingLayer({
      colours: opts.colours,
      groundAt: (x, z) => this.groundAt(x, z),
      // Buildings go through the same fog funnel as the terrain — a settlement once explored stays
      // drawn, dimmed. Characters deliberately do not: they are filtered out instead.
      patchMaterial: (material, role) => patchFogMaterial(material, this.fog, role),
    });
    this.rings = new SelectionRings({
      colour: opts.selectionColour,
      radius: opts.selectionRadius,
    });
    this.orders = new OrderMarkers({
      colour: opts.selectionColour,
      markerRadius: opts.selectionRadius * 0.8,
    });
    this.zoneLayer = new ZoneOverlay({
      // The ZONE grid — 8 m cells — not the nav raster the rest of this class works in.
      size: zoneSizeOf(opts.world.field.size),
      cellSize: zoneCellSizeOf(opts.world.field.cellSize),
      // Through the same funnel as everything else this view owns. A zone cannot leak anything — it is
      // the player's own knowledge — but routing it anyway is what keeps "everything drawn here is
      // patched" a property rather than a habit.
      patchWorldMaterial: (material, role) => patchFogMaterial(material, this.fog, role),
    });

    this.crops = new CropLayer({
      span: zoneSizeOf(opts.world.field.size),
      cellSize: zoneCellSizeOf(opts.world.field.cellSize),
      patchWorldMaterial: (material, role) => patchFogMaterial(material, this.fog, role),
    });
    this.sheep = new SheepLayer({
      span: zoneSizeOf(opts.world.field.size),
      cellSize: zoneCellSizeOf(opts.world.field.cellSize),
      patchWorldMaterial: (material, role) => patchFogMaterial(material, this.fog, role),
    });
    // Fired and not awaited, like the rest of the asset loading: a field with no crop on it for the first
    // second of a match is better than a match that waits for a crop. Both layers redraw themselves when
    // their load lands, so nothing is lost if a stage or a flock was already set.
    void this.crops.load();
    void this.sheep.load();

    this.terrain.scene.add(this.crops.group);
    this.terrain.scene.add(this.sheep.group);
    this.terrain.scene.add(this.figures.group);
    this.terrain.scene.add(this.buildings.group);
    this.terrain.scene.add(this.rings.group);
    this.terrain.scene.add(this.zoneLayer.group);
    this.terrain.scene.add(this.orders.group);
  }

  /**
   * Adopt a new pad list: relevel the terrain, clear vegetation from the sites, redraw.
   *
   * Called when the simulation's settlement count changes. Everything downstream of the pads has
   * to move together — the chunk mesh, the scatter, the ground sampler — because a pad that
   * reached only one of them would show as trees hovering, or a building sunk into a hillside.
   */
  setPads(pads: readonly BuildPad[]): void {
    const previous = this.pads;
    this.pads = pads;

    // Rebuild only the chunks the NEW pads touch. Existing ones already reflect their own pad,
    // so re-marking the whole map would rebuild hundreds of chunks for one building.
    // Only the raster dimensions are read here, which the bake and the levelled copy share.
    const field = this.bakeField;
    for (let k = previous.length; k < pads.length; k++) {
      const bounds = padBounds(pads[k]!);
      const cell = field.cellSize;
      const minI = Math.max(0, Math.floor(bounds.minX / cell) - 2);
      const minJ = Math.max(0, Math.floor(bounds.minZ / cell) - 2);
      const maxI = Math.min(field.size - 1, Math.ceil(bounds.maxX / cell) + 2);
      const maxJ = Math.min(field.size - 1, Math.ceil(bounds.maxZ / cell) + 2);
      this.levelRenderHeights(minI, minJ, maxI, maxJ);
      this.terrain.invalidateRegion(minI, minJ, maxI, maxJ);
    }
    // The scatter has to be told both things at once: where the ground is now, and where nothing
    // may grow. It drops every built chunk and rebuilds lazily, which is heavier than the terrain
    // invalidation but happens a handful of times per match.
    this.terrain.setScatterGround(this.groundAt, (x, z) => this.insidePad(x, z));
  }

  /**
   * Tell the vegetation which trees have been cut down.
   *
   * A map of chunk key → instance indices, computed by the caller from the simulation's zones. The
   * identity is the generator's own, so the tree that disappears here is the tree the simulation
   * removed — on every peer, with no float comparison anywhere.
   */
  setFelledTrees(felled: ReadonlyMap<number, ReadonlySet<number>>): void {
    this.terrain.setFelledTrees(felled);
  }

  /**
   * Tell the vegetation which saplings a forester has planted.
   *
   * The variant is folded into the real model range HERE rather than left to `variantOf`, which takes
   * the modulo itself: the scatter layer groups placements by variant to build one `InstancedMesh` per
   * model, so an unfolded index would key a separate mesh per sapling.
   */
  setPlantedTrees(planted: ReadonlyMap<number, readonly PlantedTree[]>): void {
    const variants = variantCount("tree");
    const byChunk = new Map<number, PlantedPlacement[]>();
    for (const [key, trees] of planted) {
      byChunk.set(
        key,
        trees.map((tree) => ({
          x: tree.x,
          z: tree.z,
          rotation: tree.rotation,
          scale: tree.scale,
          // From the CELL, so a sapling keeps the same model for as long as it stands — the cell is its
          // identity now, where it used to be an ordinal into a list that could change length.
          variant: tree.cell % variants,
        })),
      );
    }
    this.terrain.setPlantedTrees(byChunk);
  }

  /**
   * Replace the zone overlay. Call on change, not per frame.
   *
   * Takes the ground sampler from this class rather than the caller, for the reason the header gives:
   * there is one sampler in a match, and a zone tint seated on a second one would slice into hillsides
   * the buildings sit neatly on.
   */
  /** The crop standing in every field. Called when a stage or a field's cells change. */
  setCrops(fields: readonly CropField[]): void {
    this.crops.set(fields, this.groundAt);
  }

  /** The flock on every pasture. Called when a pasture's staffing or cells change. */
  setPastures(pastures: readonly Pasture[]): void {
    this.sheep.set(pastures, this.groundAt);
  }

  setZones(zones: readonly ZoneCells[]): void {
    this.zoneLayer.set(zones, this.groundAt);
  }

  /** The brush cursor. Empty clears it. Same ground sampler, for the same reason. */
  setZonePreview(cells: readonly number[]): void {
    this.zoneLayer.setPreview(cells, this.groundAt);
  }

  /**
   * The local player's zones on the MINIMAP.
   *
   * Handed to the fog mask rather than to the minimap widget, and that is the whole design: the fog owns
   * the one function that writes a minimap pixel, so an overlay routed through it cannot draw over ground
   * the 3-D view hides (invariant 12). `FogMask.setZones` says more about why.
   *
   * Takes ZONE cells and folds them onto the NAV raster here, because that raster is what the minimap is:
   * one pixel per 16 m cell. Four zone cells therefore land on one pixel, which is the honest resolution
   * of the panel rather than a loss.
   */
  setMinimapZones(zones: readonly ZoneCells[]): void {
    const cells: { cell: number; colour: number }[] = [];
    const span = zoneSizeOf(this.rasterSize);
    const last = this.rasterSize - 1;
    for (const zone of zones) {
      const colour = zoneColour(zone.kind);
      for (const cell of zone.cells) {
        const zi = cell % span;
        const zj = (cell - zi) / span;
        // The nearest nav vertex, the same rounding `zones/grid.ts` does — so a zone's minimap pixels
        // are the pixels of the ground it was validated against.
        let i = Math.round(zi / ZONE_SUBDIV);
        let j = Math.round(zj / ZONE_SUBDIV);
        if (i > last) i = last;
        if (j > last) j = last;
        cells.push({ cell: j * this.rasterSize + i, colour });
      }
    }
    this.fog.setZones(cells);
  }

  /** Marks on the trees a felling zone will take and the saplings a nursery has planted. */
  setZoneTreeMarks(
    felling: readonly { x: number; z: number }[],
    planting: readonly { x: number; z: number }[],
  ): void {
    this.zoneLayer.setTreeMarks(felling, planting, this.groundAt);
  }

  /**
   * Replace the building list. Call on change, not per frame.
   *
   * `buildings` must already be visibility-filtered: a building the local player has never seen is
   * absent, not dimmed. Dimming is for one that HAS been seen and is not currently visible, and
   * that is the shader's job, not this list's.
   */
  setBuildings(buildings: readonly BuildingView[]): void {
    this.buildings.set(buildings);
  }

  /**
   * Fill in a building view's ground-dependent fields.
   *
   * Here rather than in the caller because this class owns the one ground sampler in a match, and a
   * second sampler is exactly how a building ends up at a different height from the terrain under
   * it. How the fit is worked out — and why four corner samples were not enough — lives in
   * `groundFit.ts`.
   */
  placeBuilding(spec: {
    id: number;
    owner: number;
    kind: BuildingKindId;
    x: number;
    z: number;
    rot: number;
    state: BuildState;
  }): BuildingView {
    return { ...spec, ...fitToGround(spec.kind, spec.x, spec.z, this.groundAt) };
  }

  /**
   * Move the placement preview, fitted to the ground the same way a real building is.
   *
   * Routed through here rather than straight to the layer so the ghost cannot use a different
   * ground fit from the building it is previewing — which it did, and which made a preview sit
   * visibly higher than the thing it turned into.
   */
  setGhost(
    spec: { kind: BuildingKindId; x: number; z: number; rot: number; ok: boolean } | null,
  ): void {
    if (!spec) {
      this.buildings.setGhost(null);
      return;
    }
    this.buildings.setGhost({ ...spec, ...fitToGround(spec.kind, spec.x, spec.z, this.groundAt) });
  }

  /**
   * Write the pads into the heightfield the MESH draws from, over one vertex rectangle.
   *
   * ## The bug this exists to fix
   *
   * The mesh was built from the bake's heightfield and nothing ever told it about pads, while every
   * object standing on the ground went through `terrainHeightAt`, which does apply them. Inside a
   * levelled site that put buildings and trees up to **4.19 m above the terrain drawn underneath
   * them** — measured, not guessed. It read as everything floating, and it had been there since pads
   * were introduced; it only became obvious once a settlement had buildings in it.
   *
   * ## Why a copy
   *
   * The bake's field is the SIMULATION's elevation truth and both peers derive from it. Levelling it
   * in place would change what the simulation reads and desync the match, so the renderer gets its own
   * copy, made on the first pad and patched per pad after that.
   *
   * Applied per VERTEX with the same `heightWithPads` the point sampler uses, so the two agree exactly
   * at every vertex — which is where the mesh's geometry is defined. Between vertices the mesh
   * interpolates padded corners while the sampler blends analytically; that residual is millimetres on
   * a 16 m grid and is what the plinth's minimum depth absorbs.
   */
  private levelRenderHeights(minI: number, minJ: number, maxI: number, maxJ: number): void {
    // The BAKE's field, held explicitly. `terrain.field` returns whatever is being drawn, which after
    // the first pad is this method's own output — reading it back would level a level and ratchet the
    // ground upward with every settlement founded.
    const source = this.bakeField;
    if (!this.renderField) {
      this.renderField = { ...source, data: Float32Array.from(source.data) };
      this.terrain.setTerrainHeights(this.renderField);
    }
    const { size, cellSize, data } = this.renderField;
    for (let j = minJ; j <= maxJ; j++) {
      for (let i = minI; i <= maxI; i++) {
        const k = j * size + i;
        // From the BAKE's height each time, not from the current value: a second pad overlapping the
        // first must not level a level, which would ratchet the ground upward pad by pad.
        data[k] = heightWithPads(source.data[k]!, this.pads, i * cellSize, j * cellSize);
      }
    }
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

  /**
   * Interpolated group centres from the last frame, keyed by unit id.
   *
   * The party's centre, not any one figure's: picking, rings and order markers all address the
   * party as the single thing the simulation says it is.
   */
  get unitPositions(): ReadonlyMap<number, { x: number; y: number; z: number }> {
    return this.parties.positions;
  }

  /**
   * Ground height at a point, pads included — the match's single sampler.
   *
   * Exposed because picking a building needs it, and a second sampler is exactly how a hit volume
   * drifts away from the thing it is supposed to be on.
   */
  groundHeight(x: number, z: number): number {
    return this.groundAt(x, z);
  }

  /** Figure and building counts from the last frame, for the debug overlay and measurement. */
  get drawStats(): { characters: CharacterStats; buildings: { draws: number; triangles: number } } {
    return { characters: this.figures.stats, buildings: this.buildings.stats };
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
   *
   * `deltaSeconds` and `cameraAt` are for the characters: animation is time-based rather than
   * tick-based (a 20 Hz sim rendered at 144 Hz would otherwise animate in steps), and the
   * distance to the camera decides which figures are worth advancing.
   */
  setFrame(
    units: readonly UnitView[],
    alpha: number,
    selected: readonly { x: number; z: number }[],
    orders: readonly OrderMarker[],
    deltaSeconds: number,
    cameraAt: Vector3,
    workers: readonly FigureView[] = [],
  ): void {
    // Parties and workers go into ONE `update` call, because the layer's distance ordering and its hard
    // figure ceiling have to see every figure at once. Two calls would let a party of fifteen at the map's
    // edge push the workers standing under the camera past the cap.
    const figures = this.parties.build(units, alpha, this.groundAt);
    for (const worker of workers) figures.push(worker);
    this.figures.update(figures, deltaSeconds, cameraAt);
    this.rings.update(selected, this.groundAt);
    this.orders.update(orders, this.groundAt);
  }

  render(camera: Camera, focus: Vector3, elapsedSeconds: number): void {
    this.terrain.render(camera, focus, elapsedSeconds);
  }

  dispose(): void {
    this.orders.dispose();
    this.rings.dispose();
    this.zoneLayer.dispose();
    this.crops.dispose();
    this.sheep.dispose();
    this.buildings.dispose();
    this.figures.dispose();
    this.parties.dispose();
    // After the layers, which hold clones that share the templates' geometry.
    this.characters.dispose();
    this.fog.dispose();
    this.terrain.dispose();
  }
}
