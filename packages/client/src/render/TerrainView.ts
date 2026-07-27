import {
  Group,
  Scene,
  type Camera,
  type Material,
  type Mesh,
  type Vector3,
  type WebGLRenderer,
} from "three";
import { extentOf, type Heightfield } from "@blico/shared";
import type { AnalysisExtras, ViewAnalysis, WorldSource } from "./types";
import { createLights, createRenderer, createSky } from "./core/renderer";
import { disposeScene } from "./core/dispose";
import { loadProtos, type GroundSampler, type ModelProto } from "./core/models";
import {
  resolveQuality,
  type QualityPreset,
  type QualityTier,
  type ResolvedTier,
} from "./core/quality";
import { TerrainMesh } from "./terrain/chunkMesh";
import { makeBiomeColorFn } from "./terrain/palette";
import { createOverlayMaterial, createTerrainMaterial } from "./terrain/terrainMaterial";
import { makeOverlayColorFn, type OverlayMode } from "./terrain/overlays";
import { createWaterMaterial, type WaterMaterialBundle } from "./water/waterMaterial";
import { buildLakes, buildOcean, buildRivers } from "./water/waterMeshes";
import { ScatterLayer, type PlantedPlacement } from "./scatter/scatterLayer";
import { ALL_MODEL_URLS } from "./scatter/catalogue";

/**
 * Owns the whole 3-D world for one map: terrain chunks, the three water surfaces,
 * and the scatter layer.
 *
 * Kept separate from the Solid component so the component only handles lifecycle
 * and input, and so this can be reasoned about — and reused by the in-match
 * renderer — without any UI framework in the picture.
 *
 * It needs only a `WorldSource`. The analysis overlays are OPTIONAL extras: a match
 * renders none of them and must not have to fabricate four summed-area tables and a
 * spawn analysis just to draw the ground.
 */

/**
 * Roles a world material can play. The fog patch behaves differently for each —
 * water must go opaque where the map is unknown, and vegetation must `discard`
 * rather than merely wash out, because a tree's skyline bump survives a colour wash.
 *
 * `building` is not created by `TerrainView`: `BuildingLayer` owns those materials and calls the
 * same patch itself, because a remembered foreign settlement has to be drawn DIMMED rather than
 * hidden — a levelled site is terrain, and terrain is what a player is entitled to remember
 * (ADR 0021's tier table). Characters deliberately have no role at all: they are filtered out of
 * the frame instead, since a fog-coloured silhouette is still an intel leak.
 */
export type WorldMaterialRole = "terrain" | "water" | "scatter" | "building";

export interface TerrainViewOpts {
  host: HTMLElement;
  world: WorldSource;
  /** Omit for a match. Required for `setOverlay` to do anything. */
  overlays?: AnalysisExtras;
  seed: number;
  riverDensity: number;
  rockSlope: number;
  tier: QualityTier;
  autoTier: ResolvedTier;
  /**
   * Called once for every world material this view creates — the terrain, both
   * water instances, and every scatter submesh material. The match installs the fog
   * of war here.
   *
   * One funnel rather than four getters, deliberately. The predecessor let each
   * render layer opt into the fog individually and three of them silently never did:
   * troops, sea routes and the discovery toast all leaked information. A single
   * callback that `TerrainView` invokes for everything it constructs makes
   * "forgetting" impossible for anything it owns.
   *
   * `GLTFLoader` creates fresh materials per `loadAsync`, so patching scatter protos
   * is scoped to this view's own load and cannot leak into another session.
   */
  patchWorldMaterial?: (material: Material, role: WorldMaterialRole) => void;
}

export class TerrainView {
  readonly scene = new Scene();
  readonly renderer: WebGLRenderer;
  private preset: QualityPreset;
  private world: WorldSource;
  private overlays: AnalysisExtras | null;
  private seed: number;
  private riverDensity: number;
  private readonly rockSlope: number;
  private readonly patchMaterial: ((m: Material, r: WorldMaterialRole) => void) | null;

  private readonly terrainMaterial: ReturnType<typeof createTerrainMaterial>;
  private readonly overlayMaterial = createOverlayMaterial();
  private terrain: TerrainMesh;

  private readonly waterGroup = new Group();
  private readonly oceanWater: WaterMaterialBundle;
  private readonly riverWater: WaterMaterialBundle;
  private ocean: Mesh | null = null;
  private rivers: Mesh | null = null;
  private lakes: Mesh | null = null;

  private scatter: ScatterLayer | null = null;
  private protos: Map<string, ModelProto> | null = null;
  /** Stored so a `setScatterGround` before `loadModels` still takes effect. */
  private scatterGround: GroundSampler | undefined;
  private scatterExcludes: ((x: number, z: number) => boolean) | undefined;
  private felledTrees: ReadonlyMap<number, ReadonlySet<number>> = new Map();
  /** Held for the same reason as `felledTrees`: the scatter layer is built lazily and needs both. */
  private plantedTrees: ReadonlyMap<number, readonly PlantedPlacement[]> = new Map();

  private overlay: OverlayMode = "terrain";
  private extent: number;
  /**
   * The heights the mesh is built from — the bake's, until a match levels pads into a copy.
   *
   * A separate field rather than mutating `world.field`, which the SIMULATION reads: levelling that
   * in place would change what the simulation believes about elevation and desync the match.
   */
  private heights: Heightfield;

  constructor(opts: TerrainViewOpts) {
    this.world = opts.world;
    this.overlays = opts.overlays ?? null;
    this.seed = opts.seed;
    this.riverDensity = opts.riverDensity;
    this.rockSlope = opts.rockSlope;
    this.patchMaterial = opts.patchWorldMaterial ?? null;
    this.preset = resolveQuality(opts.tier, opts.autoTier);
    this.extent = extentOf(opts.world.field);
    this.heights = opts.world.field;

    this.renderer = createRenderer(opts.host, this.preset);
    opts.host.appendChild(this.renderer.domElement);
    createLights(this.scene, this.extent, this.preset);
    createSky(this.scene, this.preset, this.extent);

    this.terrainMaterial = createTerrainMaterial({ rockSlope: opts.rockSlope });
    this.patchMaterial?.(this.terrainMaterial.material, "terrain");
    this.terrain = new TerrainMesh({
      field: opts.world.field,
      colorFn: makeBiomeColorFn(opts.world.field, opts.world.biomeField),
      material: this.terrainMaterial.material,
    });
    this.scene.add(this.terrain.group);

    this.oceanWater = createWaterMaterial({ preset: this.preset, cacheKey: "ocean" });
    // Rivers need their own instance: the ocean's 14 m foam band would render a
    // channel of similar width as solid whitewater. No waves either — Gerstner
    // swell in a stream looks wrong.
    this.riverWater = createWaterMaterial({
      preset: this.preset,
      foamWidth: 3,
      deepDistance: 30,
      waveAmount: 0,
      cacheKey: "river",
    });
    this.patchMaterial?.(this.oceanWater.material, "water");
    this.patchMaterial?.(this.riverWater.material, "water");
    this.scene.add(this.waterGroup);
    this.rebuildWater();
  }

  /**
   * The heightfield this view actually DRAWS. Read-only to callers.
   *
   * Not necessarily the bake's: once a match levels build pads into a copy, this is that copy. The
   * distinction matters to everything that picks against the terrain — `raycastTerrain` and
   * `screenToGround` — because a ray tested against un-levelled ground inside a settlement lands
   * metres from where the player clicked.
   */
  get field(): Heightfield {
    return this.heights;
  }

  /**
   * Replace the scatter's ground sampler and clearance test.
   *
   * The seam build pads need: a match hands in a sampler that applies them and a predicate that
   * excludes their footprints. A no-op before `loadModels` has finished, and safe to call again
   * afterwards — the stored values are re-applied when the layer is created.
   */
  setScatterGround(ground: GroundSampler, excludes?: (x: number, z: number) => boolean): void {
    this.scatterGround = ground;
    this.scatterExcludes = excludes;
    this.scatter?.setGround(ground, excludes);
  }

  /**
   * Trees the simulation says are gone.
   *
   * Remembered as well as forwarded, for the same reason the ground sampler is: the scatter layer may
   * not exist yet when a match restores a state that already has felled trees, and re-applying on
   * creation is what stops those trees growing back on a rejoin.
   */
  setFelledTrees(felled: ReadonlyMap<number, ReadonlySet<number>>): void {
    this.felledTrees = felled;
    this.scatter?.setFelledTrees(felled);
  }

  /** The saplings a forester has planted — see `ScatterLayer.setPlantedTrees`. */
  setPlantedTrees(planted: ReadonlyMap<number, readonly PlantedPlacement[]>): void {
    this.plantedTrees = planted;
    this.scatter?.setPlantedTrees(planted);
  }

  /** Load the scatter models once, then start populating chunks. */
  async loadModels(): Promise<void> {
    this.protos = await loadProtos(ALL_MODEL_URLS);
    if (this.patchMaterial) {
      // Patch every submesh material of every proto. These are this view's own
      // freshly-loaded materials, so nothing here reaches another session.
      for (const proto of this.protos.values()) {
        for (const sub of proto.submeshes) this.patchMaterial(sub.material, "scatter");
      }
    }
    this.scatter = new ScatterLayer({
      field: this.world.field,
      biomeField: this.world.biomeField,
      seed: this.seed,
      protos: this.protos,
      preset: this.preset,
      ...(this.scatterGround ? { ground: this.scatterGround } : {}),
      ...(this.scatterExcludes ? { excludes: this.scatterExcludes } : {}),
    });
    // Re-applied on creation: a match that restored a snapshot with felled trees builds this layer
    // after the fact, and without this those trees would grow back on a rejoin.
    this.scatter.setFelledTrees(this.felledTrees);
    this.scatter.setPlantedTrees(this.plantedTrees);
    this.scene.add(this.scatter.group);
  }

  /** Replace the world after a regeneration or a completed brush stroke. */
  setWorld(world: WorldSource, seed: number, riverDensity: number): void {
    const sizeChanged = world.field.size !== this.world.field.size;
    this.world = world;
    this.seed = seed;
    this.riverDensity = riverDensity;
    // A new world discards any pad levelling: the pads belonged to the old map.
    this.heights = world.field;

    if (sizeChanged) {
      this.terrain.dispose();
      this.scene.remove(this.terrain.group);
      this.extent = extentOf(world.field);
      this.terrain = new TerrainMesh({
        field: world.field,
        colorFn: makeBiomeColorFn(world.field, world.biomeField),
        material: this.activeMaterial(),
      });
      this.scene.add(this.terrain.group);
    } else {
      // Repoint at the NEW field. Marking the old one dirty would rebuild every
      // chunk from the previous map's heights and biomes.
      this.terrain.setSource(world.field, this.currentColorFn());
    }

    this.rebuildWater();
    this.scatter?.refresh(world.field, world.biomeField, seed);
  }

  /**
   * The editor's entry point: replaces the world AND the overlay extras in one call.
   * A `ViewAnalysis` satisfies both halves, so this is just `setWorld` plus keeping
   * the overlay data in step — forgetting the second half would leave `setOverlay`
   * drawing the previous map's moisture.
   */
  setAnalysis(analysis: ViewAnalysis, seed: number, riverDensity: number): void {
    this.overlays = analysis;
    this.setWorld(analysis, seed, riverDensity);
  }

  /**
   * Mark a vertex rectangle as changed. Only the chunks covering it — plus their
   * neighbours, whose border vertices are shared — are rebuilt.
   */
  invalidateRegion(minI: number, minJ: number, maxI: number, maxJ: number): void {
    this.terrain.markDirty(minI, minJ, maxI, maxJ);
    this.scatter?.invalidate(minI, minJ, maxI, maxJ);
  }

  /**
   * Repoint the terrain mesh at a different set of heights, same raster.
   *
   * What a match needs so that BUILD PADS are actually drawn. The mesh was built from the bake's
   * heightfield and nothing ever told it about pads, while every object on the ground — buildings,
   * trees, units — was placed through `terrainHeightAt`, which does apply them. Inside a levelled
   * site that put everything up to four metres above the ground being drawn under it: visible
   * daylight beneath a building and trees standing on nothing.
   *
   * The caller owns the field it passes and must not hand over the bake's own, which the simulation
   * reads — see `MatchView.setPads`.
   */
  setTerrainHeights(field: Heightfield): void {
    this.heights = field;
    this.terrain.setSource(field, this.currentColorFn());
  }

  /**
   * Switch the analysis overlay. A no-op without `overlays` — a match constructs
   * this view without them and has no overlay to show.
   */
  setOverlay(mode: OverlayMode): void {
    if (this.overlay === mode) return;
    if (!this.overlays && mode !== "terrain") {
      if (import.meta.env.DEV) {
        console.warn(`TerrainView: overlay "${mode}" needs \`overlays\`; ignoring.`);
      }
      return;
    }
    this.overlay = mode;
    this.terrain.setMaterial(this.activeMaterial());
    this.applyColors();
    // Water and vegetation would only obscure a data view.
    const dataView = mode !== "terrain";
    this.waterGroup.visible = !dataView;
    if (this.scatter) this.scatter.group.visible = !dataView;
  }

  get overlayMode(): OverlayMode {
    return this.overlay;
  }

  private activeMaterial() {
    return this.overlay === "terrain" ? this.terrainMaterial.material : this.overlayMaterial;
  }

  /** Colour provider for the active overlay, or the natural biome colouring. */
  private currentColorFn() {
    const overlays = this.overlays;
    const overlayFn = overlays
      ? makeOverlayColorFn(this.overlay, {
          field: this.world.field,
          hydrology: overlays.hydrology,
          biomeField: this.world.biomeField,
          nav: overlays.nav,
          minHeight: overlays.minHeight,
          maxHeight: overlays.maxHeight,
          riverDensity: this.riverDensity,
        })
      : null;
    return overlayFn ?? makeBiomeColorFn(this.world.field, this.world.biomeField);
  }

  private applyColors(): void {
    this.terrain.setColorFn(this.currentColorFn());
  }

  setQuality(tier: QualityTier, autoTier: ResolvedTier): void {
    this.preset = resolveQuality(tier, autoTier);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.preset.pixelRatio));
    this.renderer.shadowMap.enabled = this.preset.shadows;
    this.terrain.markAllDirty();
    this.scatter?.setPreset(this.preset);
    this.rebuildWater();
  }

  private rebuildWater(): void {
    for (const mesh of [this.ocean, this.rivers, this.lakes]) {
      if (!mesh) continue;
      this.waterGroup.remove(mesh);
      mesh.geometry.dispose();
    }
    this.ocean = buildOcean(this.world.field, this.oceanWater.material, this.preset.oceanSegments);
    this.waterGroup.add(this.ocean);

    this.rivers = buildRivers(this.world.hydrology.rivers, this.riverWater.material);
    if (this.rivers) this.waterGroup.add(this.rivers);

    this.lakes = buildLakes(this.world.field, this.world.hydrology.lakes, this.riverWater.material);
    if (this.lakes) this.waterGroup.add(this.lakes);
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height);
  }

  /**
   * Per-frame work: animate the water, stream chunks, draw.
   *
   * `focus` is the camera's TARGET, not its position. Orbiting swings the position
   * around a fixed target, and keying the streaming on position made chunks and
   * trees pop in and out while nothing about the scene was changing.
   */
  render(camera: Camera, focus: Vector3, elapsedSeconds: number): void {
    this.oceanWater.uniforms.uTime.value = elapsedSeconds;
    this.riverWater.uniforms.uTime.value = elapsedSeconds;

    this.terrain.update(focus);
    this.scatter?.update(focus);

    this.renderer.render(this.scene, camera);
  }

  /** Build every terrain chunk at once — used after a fresh generation. */
  buildAll(): void {
    this.terrain.buildAll();
  }

  get pendingChunks(): number {
    return this.terrain.pendingCount;
  }

  dispose(): void {
    this.scatter?.dispose();
    this.terrain.dispose();
    this.terrainMaterial.material.dispose();
    this.overlayMaterial.dispose();
    this.oceanWater.material.dispose();
    this.riverWater.material.dispose();
    disposeScene(this.scene, this.renderer);
  }
}
