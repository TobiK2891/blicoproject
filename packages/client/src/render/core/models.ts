import {
  BufferGeometry,
  InstancedMesh,
  Object3D,
  Vector3,
  type Material,
  type Matrix4,
  type Mesh,
  type SkinnedMesh,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/**
 * glTF loading and instancing.
 *
 * A model is loaded ONCE into a reusable "proto" — its meshes baked to world
 * space, grouped by material, and merged so each material becomes a single
 * instanced draw. Every placement of that model then costs one matrix.
 *
 * Ported from the predecessor. The one structural change: instances are built
 * from generated scatter samples plus a ground-height function, rather than from
 * stored per-object records (ADR 0015).
 */

/** Height of the ground at a world position — normally the heightfield sampler. */
export type GroundSampler = (x: number, z: number) => number;

/** One material's merged geometry within a model. */
export interface SubMesh {
  geometry: BufferGeometry;
  material: Material;
}

/** A loaded model template, shared by every instance of it. */
export interface ModelProto {
  submeshes: SubMesh[];
  /** Bounding-box height in model units, after the base was moved to y = 0. */
  height: number;
}

const loader = new GLTFLoader();

/** Strip to position+normal(+index) so disparate same-material parts can merge. */
function stripToPosNormal(geo: BufferGeometry): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute("position", geo.getAttribute("position"));
  const n = geo.getAttribute("normal");
  if (n) g.setAttribute("normal", n);
  if (geo.index) g.setIndex(geo.index);
  if (!n) g.computeVertexNormals();
  return g;
}

function makeOpaque(mat: Material): void {
  mat.transparent = false;
  mat.alphaTest = 0;
  mat.depthWrite = true;
}

/**
 * Load one glTF into a proto.
 *
 * Collects EVERY mesh primitive — a low-poly tree is trunk and foliage as
 * separate primitives, a grass tuft is dozens of blades — bakes their world
 * transforms, groups by material and merges each group. Then translates so the
 * base sits at y = 0 and forces materials opaque.
 *
 * Returns null on failure rather than throwing: one broken model should cost that
 * model, not the whole scene.
 */
export async function loadProto(url: string): Promise<ModelProto | null> {
  try {
    const gltf = await loader.loadAsync(url);
    gltf.scene.updateMatrixWorld(true);

    const byMaterial = new Map<Material, BufferGeometry[]>();
    gltf.scene.traverse((o) => {
      const m = o as Mesh;
      if (!m.isMesh || !m.geometry) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      const geo = m.geometry.clone();
      geo.applyMatrix4(m.matrixWorld);
      // GLTFLoader splits multi-material meshes into primitives, so attributing
      // the whole geometry to the first material is safe in practice.
      const mat = mats[0]!;
      const list = byMaterial.get(mat);
      if (list) list.push(geo);
      else byMaterial.set(mat, [geo]);
    });
    if (byMaterial.size === 0) return null;
    return assemble(byMaterial);
  } catch (e) {
    console.warn("[blico] model load failed, skipping", url, e);
    return null;
  }
}

/**
 * Merge per material, drop the base to y = 0, and measure the height.
 *
 * Shared by both load paths so the rigid and the posed one cannot drift in how they seat a model. That
 * seating is load-bearing: `buildInstances` scales by `targetHeight / proto.height` and places the origin
 * on the ground, so a proto measured from a box that still had the model's authored offset in it would
 * both float and be the wrong size.
 */
function assemble(byMaterial: Map<Material, BufferGeometry[]>): ModelProto {
  const submeshes: SubMesh[] = [];
  for (const [material, geos] of byMaterial) {
    let geometry: BufferGeometry;
    if (geos.length === 1) {
      geometry = geos[0]!; // keep full attributes (UVs, vertex colours)
    } else {
      const merged = mergeGeometries(geos.map(stripToPosNormal), false);
      geometry = merged ?? geos[0]!; // a failed merge still yields one part
    }
    makeOpaque(material);
    submeshes.push({ geometry, material });
  }

  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of submeshes) {
    s.geometry.computeBoundingBox();
    const bb = s.geometry.boundingBox!;
    if (bb.min.y < minY) minY = bb.min.y;
    if (bb.max.y > maxY) maxY = bb.max.y;
  }
  if (Number.isFinite(minY)) for (const s of submeshes) s.geometry.translate(0, -minY, 0);
  return { submeshes, height: Math.max(1e-3, maxY - minY) };
}

/**
 * Load a SKINNED glTF as a static proto, frozen in its rest pose.
 *
 * `loadProto` cannot do this. It bakes node transforms, and a skinned mesh's vertices are in bind space —
 * the pose lives in the skeleton, not in the node — so the same code that merges a tree would produce a
 * heap of vertices around the origin. This applies the skin per vertex once, which is exactly what a
 * skinned model that never animates should cost.
 *
 * ## Why freeze one at all
 *
 * A sheep is 610 triangles and there are ten of them per shepherd. Through the character path each one
 * would be a `SkeletonUtils.clone` plus an `AnimationMixer` plus a draw per material — the arrangement
 * `characterLayer.ts` warns about at scale, spent on an animal that stands still. Frozen, the whole flock
 * is one instanced draw per material and no per-frame work at all. The price is stated where it is paid:
 * the sheep do not move (`sheepLayer.ts`).
 *
 * Normals are recomputed rather than transformed, because the authored ones are bind-pose normals and a
 * posed vertex needs the pose's. For a rest-pose bake the difference is small; recomputing is exact and
 * costs one pass over a few hundred triangles.
 */
export async function loadPosedProto(url: string): Promise<ModelProto | null> {
  try {
    const gltf = await loader.loadAsync(url);
    gltf.scene.updateMatrixWorld(true);

    const byMaterial = new Map<Material, BufferGeometry[]>();
    const vertex = new Vector3();
    gltf.scene.traverse((o) => {
      const skinned = o as SkinnedMesh;
      if (!skinned.isSkinnedMesh || !skinned.geometry) return;
      skinned.skeleton.update();
      const geo = skinned.geometry.clone();
      const position = geo.getAttribute("position");
      for (let i = 0; i < position.count; i++) {
        vertex.fromBufferAttribute(position, i);
        // Bind space → the mesh's local space, through the skeleton as it stands.
        skinned.applyBoneTransform(i, vertex);
        // …and then into the world, which is the space every other proto is baked in.
        vertex.applyMatrix4(skinned.matrixWorld);
        position.setXYZ(i, vertex.x, vertex.y, vertex.z);
      }
      position.needsUpdate = true;
      geo.deleteAttribute("skinIndex");
      geo.deleteAttribute("skinWeight");
      geo.computeVertexNormals();
      const mats = Array.isArray(skinned.material) ? skinned.material : [skinned.material];
      const mat = mats[0]!;
      const list = byMaterial.get(mat);
      if (list) list.push(geo);
      else byMaterial.set(mat, [geo]);
    });
    if (byMaterial.size === 0) return null;
    return assemble(byMaterial);
  } catch (e) {
    console.warn("[blico] posed model load failed, skipping", url, e);
    return null;
  }
}

/** Load many models concurrently, tolerating individual failures. */
export async function loadProtos(urls: readonly string[]): Promise<Map<string, ModelProto>> {
  const protos = new Map<string, ModelProto>();
  const results = await Promise.allSettled(
    urls.map(async (url) => [url, await loadProto(url)] as const),
  );
  for (const r of results) {
    if (r.status === "fulfilled" && r.value[1]) protos.set(r.value[0], r.value[1]);
  }
  return protos;
}

/** One instance to place: position in metres, yaw in radians, relative scale. */
export interface Placement {
  x: number;
  z: number;
  rotation: number;
  scale: number;
}

export interface InstanceOpts {
  /** Desired world height in metres at scale 1; the proto's bbox derives the rest. */
  targetHeight: number;
  /** Vertical offset applied after seating on the ground (e.g. to sink a rock). */
  groundOffset?: number;
  /**
   * Squash factor applied to HEIGHT only. Ground cover like grass reads better
   * lower without shrinking its footprint.
   */
  heightSquash?: number;
  shadows?: boolean;
}

/**
 * Build one `InstancedMesh` per submesh of `proto`, sharing the same instance
 * matrices — so a multi-part model (trunk plus foliage) renders completely.
 *
 * The meshes carry `userData.placements` so later passes can find and hide
 * individual instances (clearance under buildings, for example).
 */
export function buildInstances(
  placements: readonly Placement[],
  proto: ModelProto,
  ground: GroundSampler,
  opts: InstanceOpts,
): InstancedMesh[] {
  if (placements.length === 0) return [];
  const baseScale = opts.targetHeight / proto.height;
  const yScale = opts.heightSquash ?? 1;
  const groundOffset = opts.groundOffset ?? 0;
  const shadows = opts.shadows ?? true;

  const dummy = new Object3D();
  const matrices: Matrix4[] = placements.map((p) => {
    const s = baseScale * p.scale;
    dummy.position.set(p.x, ground(p.x, p.z) + groundOffset, p.z);
    dummy.rotation.set(0, p.rotation, 0);
    dummy.scale.set(s, s * yScale, s);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  });

  const out: InstancedMesh[] = [];
  for (const sub of proto.submeshes) {
    const im = new InstancedMesh(sub.geometry, sub.material, placements.length);
    im.castShadow = shadows;
    im.receiveShadow = shadows;
    for (let i = 0; i < matrices.length; i++) im.setMatrixAt(i, matrices[i]!);
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.userData.placements = placements;
    out.push(im);
  }
  return out;
}
