import type { AnimationClip, Mesh, Object3D } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { CHARACTER_ROLES, characterUrl, type CharacterRole } from "./catalogue";

/**
 * Lazy loading of the nine skinned character GLBs.
 *
 * ## Why these cannot go through `models.ts`
 *
 * `loadProto` bakes every mesh's world transform into its geometry and merges by material. That
 * is exactly right for a tree and destructive for a character: baking flattens the skin into its
 * bind pose and merging discards the per-vertex bone indices and weights, so the result is a
 * rigid T-posed statue. A skinned asset has to stay a hierarchy with its `Skeleton` intact,
 * which means cloning rather than instancing (see `characterLayer.ts`).
 *
 * ## Why loading is lazy and per role
 *
 * The nine files are ~23 MB together — the Settler alone is 4.3 MB. Loading them all up front
 * would put a twenty-second stall in front of a match that, in its first minute, needs exactly
 * one of them. So a role is fetched the first time something asks to draw it, `get` answers
 * synchronously with whatever has already arrived, and the render loop simply skips a figure
 * whose art is still in flight. No await ever appears on the frame path.
 *
 * A failed load is remembered as failed and logged once. One broken asset should cost that
 * role, not the frame — the same rule `loadProto` follows by returning null.
 */

export interface CharacterAsset {
  /**
   * The template hierarchy. NEVER added to a scene and never mutated: every figure is a
   * `SkeletonUtils.clone` of this, and a template that had been touched would hand its state to
   * every clone made after it.
   */
  root: Object3D;
  clips: Map<string, AnimationClip>;
  /** Triangles in one figure, for the frame-cost write-down P0 owes. */
  triangles: number;
  /** Skinned meshes in one figure — the draw calls a figure costs. */
  meshes: number;
}

function countGeometry(root: Object3D): { triangles: number; meshes: number } {
  let triangles = 0;
  let meshes = 0;
  root.traverse((object) => {
    const mesh = object as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    meshes++;
    const index = mesh.geometry.index;
    const position = mesh.geometry.getAttribute("position");
    triangles += (index ? index.count : (position?.count ?? 0)) / 3;
  });
  return { triangles: Math.round(triangles), meshes };
}

export class CharacterCatalogue {
  private readonly loader = new GLTFLoader();
  private readonly assets = new Map<CharacterRole, CharacterAsset>();
  private readonly pending = new Map<CharacterRole, Promise<CharacterAsset | null>>();
  private readonly failed = new Set<CharacterRole>();

  /**
   * What has already arrived, or undefined.
   *
   * Synchronous and side-effect-free, so the render loop can call it per figure per frame. Use
   * `request` to start a load.
   */
  get(role: CharacterRole): CharacterAsset | undefined {
    return this.assets.get(role);
  }

  /** Start loading a role if it is not already loaded, loading or known broken. */
  request(role: CharacterRole): void {
    if (this.assets.has(role) || this.pending.has(role) || this.failed.has(role)) return;
    void this.load(role);
  }

  async load(role: CharacterRole): Promise<CharacterAsset | null> {
    const existing = this.assets.get(role);
    if (existing) return existing;
    if (this.failed.has(role)) return null;
    const inFlight = this.pending.get(role);
    if (inFlight) return inFlight;

    const promise = this.loader
      .loadAsync(characterUrl(role))
      .then((gltf) => {
        const clips = new Map<string, AnimationClip>();
        for (const clip of gltf.animations) clips.set(clip.name, clip);
        const counts = countGeometry(gltf.scene);
        const asset: CharacterAsset = { root: gltf.scene, clips, ...counts };
        this.assets.set(role, asset);
        return asset;
      })
      .catch((error: unknown) => {
        this.failed.add(role);
        console.warn(`[blico] character asset failed, role skipped: ${role}`, error);
        return null;
      })
      .finally(() => {
        this.pending.delete(role);
      });

    this.pending.set(role, promise);
    return promise;
  }

  /** Warm several roles at once. Order is the order they are wanted in. */
  warm(roles: readonly CharacterRole[]): void {
    for (const role of roles) this.request(role);
  }

  /** Every role, for a measurement pass. Not for gameplay — that is 23 MB. */
  warmAll(): void {
    this.warm(CHARACTER_ROLES);
  }

  /**
   * Release the templates' GPU resources.
   *
   * Clones share geometry with their template, so the layer must drop its clones first.
   */
  dispose(): void {
    for (const asset of this.assets.values()) {
      asset.root.traverse((object) => {
        const mesh = object as Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) material?.dispose();
      });
    }
    this.assets.clear();
    this.pending.clear();
    this.failed.clear();
  }
}
