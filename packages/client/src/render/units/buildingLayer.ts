import {
  BoxGeometry,
  Group,
  InstancedMesh,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  type Material,
} from "three";
import {
  BUILDING_CLASS,
  BUILDING_ROTATIONS,
  BUILD_STATES,
  footprintOf,
  type BuildState,
  type BuildingKindId,
} from "@blico/shared";
import { loadProto, type ModelProto } from "../core/models";
import { buildingUrl } from "./catalogue";
import { placeholderBuilding } from "./placeholderProto";
import { DARK_MATERIAL, disposePair, paletteName, playerPair, type MaterialPair } from "./tint";

/**
 * Draws buildings: one `InstancedMesh` per (kind, state, owner, submesh).
 *
 * Unlike characters, a building is NOT skinned, so this goes straight through `loadProto` and the
 * same instancing machinery the scatter uses. That is deliberate: a settlement is ten buildings
 * and a match is eight settlements, so the count is small — but a building never animates, and
 * making it a clone-per-object like a character would spend a hierarchy on something that could
 * be a matrix.
 *
 * Matrices are written on CHANGE, not per frame — a building moves only when it is placed and
 * changes appearance only when its construction advances, which is four times in sixty seconds.
 *
 * ## Rotation is free here and nowhere else
 *
 * A building is placed at one of 24 orientations and this layer applies the real angle, using
 * trigonometry freely. The SIMULATION never does: it tests the circle enclosing the footprint,
 * so no rule can depend on the angle (see `econ/buildings.ts`). This layer is the only place the
 * 15° step becomes a rotation, which is exactly why the invariant holds.
 *
 * ## The skirt, and why buildings do not level the ground
 *
 * A settlement covers a 500 m radius and every levelled pad relabels the whole navigation graph,
 * so buildings deliberately do not touch the terrain (ADR 0010 stays about settlement pads only).
 * The consequence is that a building on a slope would show daylight under its uphill... downhill
 * side. So each one gets a `GrayDark` box under it, sunk from its base to its footprint's lowest
 * corner: a plinth deep enough that the gap is never visible. One extra instanced draw per owner,
 * and no simulation cost at all.
 */

const RADIANS_PER_STEP = (Math.PI * 2) / BUILDING_ROTATIONS;

/**
 * Minimum skirt depth in metres, even on flat ground.
 *
 * The heightfield is sampled bilinearly but the terrain mesh is triangulated, so the two disagree
 * by a few centimetres inside a cell. Without a floor here a building on apparently level ground
 * can still show a hairline of sky under one corner.
 */
const MIN_SKIRT_M = 0.35;

/** How far inside the walls the skirt sits, per side, so its faces do not z-fight with theirs. */
const SKIRT_INSET_M = 0.05;

export interface BuildingView {
  id: number;
  owner: number;
  kind: BuildingKindId;
  x: number;
  z: number;
  /** Base height — the footprint's mean ground level, which the caller samples. */
  y: number;
  /** Metres from `y` down to the footprint's lowest corner. The skirt covers this. */
  drop: number;
  /** Orientation index, 0..23. */
  rot: number;
  state: BuildState;
}

/** One (kind, state, owner) group of instances. */
interface Bucket {
  meshes: InstancedMesh[];
  skirt: InstancedMesh | null;
  /**
   * The skirt's own footprint in metres, measured off the PROTO rather than the kind's class box.
   *
   * Sized from `footprintOf` it was wrong for four of the ten kinds, and badly: a log store is authored
   * 4 m inside an 8 m class-M box, so its plinth stuck out two metres on every side as a flat collar of
   * foundation lying on the grass. The Granary and the Bakery are 5 m in the same box, and the Warehouse is
   * 10 x 5 in a 12 m one — which the single square edge could not have expressed anyway.
   *
   * The class box is the right thing for the RULES to reserve, so `radiusOf` still uses it. It is the wrong
   * thing to draw, because what the skirt covers is the gap under the walls that are actually there.
   */
  skirtX: number;
  skirtZ: number;
  capacity: number;
  count: number;
}

/** A building the player is about to place, already fitted to the ground by `MatchView`. */
export interface GhostSpec {
  kind: BuildingKindId;
  x: number;
  z: number;
  /** Base height, from the same ground fit a real building gets. */
  y: number;
  /** Metres of plinth below the base. Unused by the ghost, kept so the two specs match. */
  drop: number;
  rot: number;
  /** Green when the simulation would accept it here, red when it would not. */
  ok: boolean;
}

/** Ghost colours. Deliberately saturated: this is UI, not a building. */
const GHOST_OK = 0x6ee06e;
const GHOST_BAD = 0xe06a6a;

export interface BuildingLayerOpts {
  /** Player slot to hex colour. */
  colours: ReadonlyMap<number, number>;
  /**
   * Ground height at a point — the match's single sampler.
   *
   * Needed so the ghost sits on the terrain rather than at y = 0. Passed in rather than derived here
   * for the reason `MatchView` gives: there is ONE ground sampler in a match, and a second one is how
   * a building ends up at a different height from the ground under it.
   */
  groundAt: (x: number, z: number) => number;
  /**
   * The fog funnel. Called for every material this layer creates.
   *
   * Buildings wash out and dim rather than vanishing, because a settlement once explored stays
   * remembered — see the `building` role in `TerrainView`.
   */
  patchMaterial?: (material: Material, role: "building") => void;
}

/**
 * A proto's footprint in metres, or the kind's class box when there is no proto yet.
 *
 * Shrunk a little on purpose. Flush with the walls, the skirt's own side faces are coplanar with theirs and
 * z-fight along the whole edge; a few centimetres in tucks it under the building, which is where a plinth
 * belongs. It only has to fill the gap the ground leaves, not stand in for a wall.
 *
 * Falls back to the class box while the placeholder is showing, which is exactly what the placeholder is
 * massed to — so the skirt matches whichever of the two is on screen.
 */
function footprintExtent(
  proto: ModelProto | undefined,
  kind: BuildingKindId,
): { x: number; z: number } {
  if (!proto || proto.submeshes.length === 0) {
    const edge = footprintOf(kind) - 2 * SKIRT_INSET_M;
    return { x: edge, z: edge };
  }
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const sub of proto.submeshes) {
    sub.geometry.computeBoundingBox();
    const box = sub.geometry.boundingBox!;
    if (box.min.x < minX) minX = box.min.x;
    if (box.max.x > maxX) maxX = box.max.x;
    if (box.min.z < minZ) minZ = box.min.z;
    if (box.max.z > maxZ) maxZ = box.max.z;
  }
  return {
    x: Math.max(0.5, maxX - minX - 2 * SKIRT_INSET_M),
    z: Math.max(0.5, maxZ - minZ - 2 * SKIRT_INSET_M),
  };
}

export class BuildingLayer {
  readonly group = new Group();
  private readonly colours: ReadonlyMap<number, number>;
  private readonly patchMaterial: ((m: Material, r: "building") => void) | null;
  /** Art per `kind|state` — a placeholder from the moment a kind is requested, real art after. */
  private readonly protos = new Map<string, ModelProto>();
  /** Which entries in `protos` we built ourselves, and therefore own outright. */
  private readonly placeholders = new Set<string>();
  private readonly requested = new Set<BuildingKindId>();
  private readonly missing = new Set<string>();
  private readonly buckets = new Map<string, Bucket>();
  private readonly materials = new Map<number, MaterialPair>();
  private readonly skirtGeometry = new BoxGeometry(1, 1, 1);
  private readonly dummy = new Object3D();
  private pending = 0;
  private dirty = false;
  private readonly groundAt: (x: number, z: number) => number;
  /** The placement preview: one group, rebuilt only when the armed kind changes. */
  private readonly ghost = new Group();
  private readonly ghostMeshes: Mesh[] = [];
  /**
   * The proto the ghost's meshes were built from, compared by REFERENCE.
   *
   * Not a `${kind}` string: a kind's proto is swapped from placeholder to authored art as the GLB arrives,
   * and identity is the only thing that notices. See `setGhost`.
   */
  private ghostProto: ModelProto | null = null;
  private readonly ghostMaterial: MeshStandardMaterial;

  constructor(opts: BuildingLayerOpts) {
    this.colours = opts.colours;
    this.patchMaterial = opts.patchMaterial ?? null;
    this.groundAt = opts.groundAt;
    this.ghostMaterial = new MeshStandardMaterial({
      transparent: true,
      opacity: 0.45,
      // Not depth-written: two overlapping ghost surfaces would otherwise punch holes in each other,
      // and a preview reads better as one translucent mass than as a set of sorted panels.
      depthWrite: false,
      roughness: 0.6,
      metalness: 0,
    });
    // Deliberately NOT fog-patched. The ghost is UI drawn in the world, and it only ever appears
    // inside the player's own settlement, where nothing is hidden.
    this.ghost.visible = false;
    this.ghost.renderOrder = 3;
    this.group.add(this.ghost);
  }

  /** True while at least one kind's five states are still downloading. */
  get loading(): boolean {
    return this.pending > 0;
  }

  /**
   * Make a kind drawable: placeholders immediately, real art when it arrives.
   *
   * Called the first time a kind appears. The placeholder is installed SYNCHRONOUSLY, so the very
   * first frame after a building is placed draws something — the alternative is a building that
   * exists in the simulation and is invisible for a few hundred milliseconds, which reads as the
   * placement having failed.
   *
   * All five states are fetched at once because they are tiny: the whole authored hut is 660 kB
   * across its five states, against 2.5 MB for a single character. Loading them lazily per state
   * would risk a site reaching `stage2` before `stage2` had arrived and visibly skipping a step.
   */
  private request(kind: BuildingKindId): void {
    if (this.requested.has(kind)) return;
    this.requested.add(kind);
    const sizeClass = BUILDING_CLASS[kind];

    for (const state of BUILD_STATES) {
      const key = protoKey(kind, state);
      this.protos.set(key, placeholderBuilding(sizeClass, state));
      this.placeholders.add(key);

      this.pending++;
      void loadProto(buildingUrl(kind, state))
        .then((proto) => {
          if (!proto) {
            // Not authored yet. Logged once per state rather than per frame: most of the ten kinds
            // are still being modelled, and a per-frame warning would bury everything else.
            if (!this.missing.has(key)) {
              this.missing.add(key);
              console.warn(`[blico] building art missing, using placeholder: ${key}`);
            }
            return;
          }
          this.replaceProto(key, proto);
        })
        .finally(() => {
          this.pending--;
        });
    }
  }

  /** Swap a placeholder for real art and rebuild whatever was drawing it. */
  private replaceProto(key: string, proto: ModelProto): void {
    const previous = this.protos.get(key);
    this.protos.set(key, proto);
    if (previous && this.placeholders.has(key)) {
      disposeProto(previous);
      this.placeholders.delete(key);
    }
    // Buckets hold geometry by reference, so every one drawing this (kind, state) has to be
    // rebuilt. Dropping them is enough: `set` rebuilds what it needs on the next call.
    for (const [instance, bucket] of [...this.buckets]) {
      if (!instance.startsWith(`${key}|`)) continue;
      this.dropBucket(bucket);
      this.buckets.delete(instance);
    }
    this.dirty = true;
  }

  /**
   * True when art arrived since the last `set`, so the caller should call `set` again.
   *
   * The layer cannot re-place buildings on its own — it does not keep the list, deliberately, so
   * that there is exactly one owner of what exists. Polled once per frame by the frame driver,
   * which is cheap and keeps the asynchrony at the edge.
   */
  consumeDirty(): boolean {
    const was = this.dirty;
    this.dirty = false;
    return was;
  }

  /**
   * Place every building. Call on change, not per frame.
   *
   * `buildings` must already be visibility-filtered: a building the local player has never seen
   * must be absent from the array, not merely dimmed.
   */
  set(buildings: readonly BuildingView[]): void {
    for (const bucket of this.buckets.values()) {
      bucket.count = 0;
      for (const mesh of bucket.meshes) mesh.count = 0;
      if (bucket.skirt) bucket.skirt.count = 0;
    }

    // Count first, so a bucket is grown before any matrix is written into it — growing discards
    // the instance buffer, which would silently drop everything already placed.
    const wanted = new Map<string, number>();
    for (const view of buildings) {
      this.request(view.kind);
      const key = instanceKey(view.kind, view.state, view.owner);
      wanted.set(key, (wanted.get(key) ?? 0) + 1);
    }
    for (const [key, count] of wanted) this.ensure(key, count);

    for (const view of buildings) {
      const key = instanceKey(view.kind, view.state, view.owner);
      const bucket = this.buckets.get(key);
      if (!bucket) continue;
      const index = bucket.count++;

      this.dummy.position.set(view.x, view.y, view.z);
      this.dummy.rotation.set(0, view.rot * RADIANS_PER_STEP, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      for (const mesh of bucket.meshes) {
        mesh.setMatrixAt(index, this.dummy.matrix);
        mesh.count = index + 1;
      }

      if (bucket.skirt) {
        const depth = Math.max(MIN_SKIRT_M, view.drop);
        // A unit box scaled and centred so its TOP sits exactly at the building's base, at the extent of
        // the ART rather than of the class box — see `Bucket.skirtX`.
        this.dummy.position.set(view.x, view.y - depth / 2, view.z);
        this.dummy.rotation.set(0, view.rot * RADIANS_PER_STEP, 0);
        this.dummy.scale.set(bucket.skirtX, depth, bucket.skirtZ);
        this.dummy.updateMatrix();
        bucket.skirt.setMatrixAt(index, this.dummy.matrix);
        bucket.skirt.count = index + 1;
      }
    }

    for (const bucket of this.buckets.values()) {
      for (const mesh of bucket.meshes) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
      }
      if (bucket.skirt) {
        bucket.skirt.instanceMatrix.needsUpdate = true;
        bucket.skirt.computeBoundingSphere();
      }
    }
  }

  private ensure(key: string, capacity: number): void {
    const [kindText, state, ownerText] = key.split("|");
    const kind = Number(kindText) as BuildingKindId;
    const owner = Number(ownerText);
    const proto = this.protos.get(protoKey(kind, state as BuildState));

    const bucket = this.buckets.get(key);
    if (bucket && bucket.capacity >= capacity) return;
    if (bucket) {
      this.dropBucket(bucket);
      this.buckets.delete(key);
    }

    const room = Math.max(4, capacity);
    const pair = this.materialsFor(owner);
    const extent = footprintExtent(proto, kind);
    const built: Bucket = {
      meshes: [],
      skirt: null,
      skirtX: extent.x,
      skirtZ: extent.z,
      capacity: room,
      count: 0,
    };

    for (const sub of proto?.submeshes ?? []) {
      const material = paletteName(sub.material.name) === DARK_MATERIAL ? pair.dark : pair.light;
      const mesh = new InstancedMesh(sub.geometry, material, room);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.count = 0;
      this.group.add(mesh);
      built.meshes.push(mesh);
    }

    const skirt = new InstancedMesh(this.skirtGeometry, pair.dark, room);
    // A skirt casts no shadow: it is a few decimetres of plinth hidden under the building it
    // belongs to, and shadowing it would darken the very gap it exists to fill.
    skirt.castShadow = false;
    skirt.receiveShadow = true;
    skirt.count = 0;
    this.group.add(skirt);
    built.skirt = skirt;

    this.buckets.set(key, built);
  }

  /**
   * The owner's two materials.
   *
   * Per owner rather than per (kind, owner): the whole asset set is bound to the same two material
   * names, so one pair per player covers all ten kinds and a full eight-player match holds sixteen
   * materials rather than a hundred and sixty. Built from the spec, so it does not matter whether
   * a kind's art has loaded — see `playerPair`.
   */
  private materialsFor(owner: number): MaterialPair {
    const existing = this.materials.get(owner);
    if (existing) return existing;
    const pair = playerPair(owner, this.colours.get(owner) ?? 0xcccccc);
    // Fresh materials need the fog patch too: the funnel is only a guarantee if everything that
    // reaches the scene goes through it.
    this.patchMaterial?.(pair.light, "building");
    this.patchMaterial?.(pair.dark, "building");
    this.materials.set(owner, pair);
    return pair;
  }

  private dropBucket(bucket: Bucket): void {
    for (const mesh of bucket.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    bucket.meshes.length = 0;
    if (bucket.skirt) {
      this.group.remove(bucket.skirt);
      bucket.skirt.dispose();
      bucket.skirt = null;
    }
  }

  /**
   * Show a translucent preview of a building about to be placed, or clear it.
   *
   * Plain `Mesh`es rather than instances: there is exactly one ghost, so instancing would buy nothing
   * and cost a buffer. It reuses the `finished` proto, because what the player is deciding is where
   * the BUILDING goes — showing them a foundation would be answering a question they did not ask.
   *
   * Green or red comes from the caller, which got it from the simulation's own placement predicate.
   *
   * ## The ghost is keyed on the PROTO, not on the kind
   *
   * `request` installs a placeholder synchronously and swaps in the authored GLB when it arrives — so the
   * first time a kind is armed, the proto here is the placeholder. Keyed on the kind alone, the ghost was
   * then built once from that placeholder and never rebuilt, so the preview stayed a grey block for the rest
   * of the session while the building it previewed was the real thing.
   *
   * Worse, and invisibly: `replaceProto` DISPOSES the placeholder it replaces, so those meshes went on
   * referencing freed geometry. Comparing the proto by reference fixes both at once, because the swap is
   * exactly a change of object identity.
   */
  setGhost(spec: GhostSpec | null): void {
    if (!spec) {
      this.ghost.visible = false;
      return;
    }
    this.request(spec.kind);
    const proto = this.protos.get(protoKey(spec.kind, "finished"));
    if (!proto) {
      this.ghost.visible = false;
      return;
    }

    if (this.ghostProto !== proto) {
      // A different kind, or the same kind's art having just arrived: rebuild the meshes. Their geometry
      // belongs to the proto, so only the per-mesh wrappers are ours to drop.
      for (const mesh of this.ghostMeshes) this.ghost.remove(mesh);
      this.ghostMeshes.length = 0;
      for (const sub of proto.submeshes) {
        const mesh = new Mesh(sub.geometry, this.ghostMaterial);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        // The ghost is a UI element standing in the world, so it must not be culled by a stale
        // bounding volume as it slides across the map.
        mesh.frustumCulled = false;
        this.ghost.add(mesh);
        this.ghostMeshes.push(mesh);
      }
      this.ghostProto = proto;
    }

    // `spec.y` comes from the same ground fit a placed building gets, so the preview stands exactly
    // where the building will. Computing a height here instead is what made the ghost hover above its
    // own result.
    this.ghost.position.set(spec.x, spec.y, spec.z);
    this.ghost.rotation.set(0, spec.rot * RADIANS_PER_STEP, 0);
    this.ghostMaterial.color.setHex(spec.ok ? GHOST_OK : GHOST_BAD);
    this.ghost.visible = true;
  }

  /** Instanced draw calls and triangles this layer currently contributes. */
  get stats(): { draws: number; triangles: number } {
    let draws = 0;
    let triangles = 0;
    for (const bucket of this.buckets.values()) {
      const meshes = bucket.skirt ? [...bucket.meshes, bucket.skirt] : bucket.meshes;
      for (const mesh of meshes) {
        if (mesh.count === 0) continue;
        draws++;
        const index = mesh.geometry.index;
        const position = mesh.geometry.getAttribute("position");
        triangles += ((index ? index.count : (position?.count ?? 0)) / 3) * mesh.count;
      }
    }
    return { draws, triangles: Math.round(triangles) };
  }

  dispose(): void {
    for (const mesh of this.ghostMeshes) this.ghost.remove(mesh);
    this.ghostMeshes.length = 0;
    this.ghostMaterial.dispose();
    for (const bucket of this.buckets.values()) this.dropBucket(bucket);
    this.buckets.clear();
    for (const pair of this.materials.values()) disposePair(pair);
    this.materials.clear();
    // Proto geometry is ours either way: `loadProto` builds fresh geometry per call rather than
    // sharing a cache, and a placeholder we built outright.
    for (const proto of this.protos.values()) disposeProto(proto);
    this.protos.clear();
    this.placeholders.clear();
    this.skirtGeometry.dispose();
  }
}

/** Release a proto's geometries and its own materials. */
function disposeProto(proto: ModelProto): void {
  for (const sub of proto.submeshes) {
    sub.geometry.dispose();
    sub.material.dispose();
  }
}

function protoKey(kind: BuildingKindId, state: BuildState): string {
  return `${kind}|${state}`;
}

function instanceKey(kind: BuildingKindId, state: BuildState, owner: number): string {
  return `${kind}|${state}|${owner}`;
}
