import {
  Group,
  Scene,
  Vector3,
  type Camera,
  type Mesh,
  type WebGLRenderer,
} from "three";
import { extentOf } from "@blico/shared";
import type { ViewAnalysis } from "./types";
import { createLights, createRenderer, createSky } from "./core/renderer";
import { disposeScene } from "./core/dispose";
import { loadProtos, type ModelProto } from "./core/models";
import { resolveQuality, type QualityPreset, type QualityTier, type ResolvedTier } from "./core/quality";
import { TerrainMesh } from "./terrain/chunkMesh";
import { makeBiomeColorFn } from "./terrain/palette";
import { createOverlayMaterial, createTerrainMaterial } from "./terrain/terrainMaterial";
import { makeOverlayColorFn, type OverlayMode } from "./terrain/overlays";
import { createWaterMaterial, type WaterMaterialBundle } from "./water/waterMaterial";
import { buildLakes, buildOcean, buildRivers } from "./water/waterMeshes";
import { ScatterLayer } from "./scatter/scatterLayer";
import { ALL_MODEL_URLS } from "./scatter/catalogue";

/**
 * Owns the whole 3-D world for one generated map: terrain chunks, the three water
 * surfaces, and the scatter layer.
 *
 * Kept separate from the Solid component so the component only handles lifecycle
 * and input, and so this can be reasoned about (and later reused by the in-match
 * renderer) without any UI framework in the picture.
 */

export interface TerrainViewOpts {
  host: HTMLElement;
  analysis: ViewAnalysis;
  seed: number;
  riverDensity: number;
  rockSlope: number;
  tier: QualityTier;
  autoTier: ResolvedTier;
}

export class TerrainView {
  readonly scene = new Scene();
  readonly renderer: WebGLRenderer;
  private preset: QualityPreset;
  private analysis: ViewAnalysis;
  private seed: number;
  private riverDensity: number;
  private readonly rockSlope: number;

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

  private overlay: OverlayMode = "terrain";
  private extent: number;

  constructor(opts: TerrainViewOpts) {
    this.analysis = opts.analysis;
    this.seed = opts.seed;
    this.riverDensity = opts.riverDensity;
    this.rockSlope = opts.rockSlope;
    this.preset = resolveQuality(opts.tier, opts.autoTier);
    this.extent = extentOf(opts.analysis.field);

    this.renderer = createRenderer(opts.host, this.preset);
    opts.host.appendChild(this.renderer.domElement);
    createLights(this.scene, this.extent, this.preset);
    createSky(this.scene, this.preset, this.extent);

    this.terrainMaterial = createTerrainMaterial({ rockSlope: opts.rockSlope });
    this.terrain = new TerrainMesh({
      field: opts.analysis.field,
      colorFn: makeBiomeColorFn(opts.analysis.field, opts.analysis.biomeField),
      material: this.terrainMaterial.material,
      lodDistances: this.preset.lodDistances,
    });
    this.scene.add(this.terrain.group);

    this.oceanWater = createWaterMaterial({
      preset: this.preset,
      extent: this.extent,
      cacheKey: "ocean",
    });
    // Rivers need their own instance: the ocean's shore-scaled foam band is tens of
    // metres wide, which would render a 14 m channel as solid whitewater. No waves
    // either — Gerstner swell in a stream looks wrong.
    this.riverWater = createWaterMaterial({
      preset: this.preset,
      extent: this.extent,
      foamWidth: 3,
      deepDistance: 30,
      waveAmount: 0,
      cacheKey: "river",
    });
    this.scene.add(this.waterGroup);
    this.rebuildWater();
  }

  /** Load the scatter models once, then start populating chunks. */
  async loadModels(): Promise<void> {
    this.protos = await loadProtos(ALL_MODEL_URLS);
    this.scatter = new ScatterLayer({
      field: this.analysis.field,
      biomeField: this.analysis.biomeField,
      seed: this.seed,
      protos: this.protos,
      preset: this.preset,
    });
    this.scene.add(this.scatter.group);
  }

  /** Replace the analysis after a regeneration or a completed brush stroke. */
  setAnalysis(analysis: ViewAnalysis, seed: number, riverDensity: number): void {
    const sizeChanged = analysis.field.size !== this.analysis.field.size;
    this.analysis = analysis;
    this.seed = seed;
    this.riverDensity = riverDensity;

    if (sizeChanged) {
      this.terrain.dispose();
      this.scene.remove(this.terrain.group);
      this.extent = extentOf(analysis.field);
      this.terrain = new TerrainMesh({
        field: analysis.field,
        colorFn: makeBiomeColorFn(analysis.field, analysis.biomeField),
        material: this.activeMaterial(),
        lodDistances: this.preset.lodDistances,
      });
      this.scene.add(this.terrain.group);
    } else {
      // Repoint at the NEW field. Marking the old one dirty would rebuild every
      // chunk from the previous map's heights and biomes.
      this.terrain.setSource(analysis.field, this.currentColorFn());
    }

    this.rebuildWater();
    this.scatter?.refresh(analysis.field, analysis.biomeField, seed);
  }

  /**
   * Mark a vertex rectangle as changed. Only the chunks covering it — plus their
   * neighbours, whose border vertices are shared — are rebuilt.
   */
  invalidateRegion(minI: number, minJ: number, maxI: number, maxJ: number): void {
    this.terrain.markDirty(minI, minJ, maxI, maxJ);
    this.scatter?.invalidate(minI, minJ, maxI, maxJ);
  }

  setOverlay(mode: OverlayMode): void {
    if (this.overlay === mode) return;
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
    const overlayFn = makeOverlayColorFn(this.overlay, {
      field: this.analysis.field,
      hydrology: this.analysis.hydrology,
      biomeField: this.analysis.biomeField,
      nav: this.analysis.nav,
      minHeight: this.analysis.minHeight,
      maxHeight: this.analysis.maxHeight,
      riverDensity: this.riverDensity,
    });
    return overlayFn ?? makeBiomeColorFn(this.analysis.field, this.analysis.biomeField);
  }

  private applyColors(): void {
    this.terrain.setColorFn(this.currentColorFn());
  }

  setQuality(tier: QualityTier, autoTier: ResolvedTier): void {
    this.preset = resolveQuality(tier, autoTier);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.preset.pixelRatio));
    this.renderer.shadowMap.enabled = this.preset.shadows;
    this.terrain.setLodDistances(this.preset.lodDistances);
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
    this.ocean = buildOcean(
      this.analysis.field,
      this.oceanWater.material,
      this.preset.oceanSegments,
    );
    this.waterGroup.add(this.ocean);

    this.rivers = buildRivers(this.analysis.hydrology.rivers, this.riverWater.material);
    if (this.rivers) this.waterGroup.add(this.rivers);

    this.lakes = buildLakes(
      this.analysis.field,
      this.analysis.hydrology.lakes,
      this.riverWater.material,
    );
    if (this.lakes) this.waterGroup.add(this.lakes);
  }

  resize(width: number, height: number): void {
    this.renderer.setSize(width, height);
  }

  /** Per-frame work: animate the water, stream chunks, draw. */
  render(camera: Camera, elapsedSeconds: number): void {
    this.oceanWater.uniforms.uTime.value = elapsedSeconds;
    this.riverWater.uniforms.uTime.value = elapsedSeconds;

    const pos = new Vector3();
    camera.getWorldPosition(pos);
    this.terrain.update(pos);
    this.scatter?.update(pos);

    this.renderer.render(this.scene, camera);
  }

  /** Build every terrain chunk at once — used after a fresh generation. */
  buildAll(camera: Camera): void {
    const pos = new Vector3();
    camera.getWorldPosition(pos);
    this.terrain.buildAll(pos);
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
