import {
  AnimationMixer,
  Group,
  type AnimationAction,
  type AnimationClip,
  type Mesh,
  type Object3D,
  type Vector3,
} from "three";
import { clone as cloneSkinned } from "three/addons/utils/SkeletonUtils.js";
import { clipFor, type CharacterActivity, type CharacterRole } from "./catalogue";
import type { CharacterCatalogue } from "./characterCatalogue";
import { DARK_MATERIAL, disposePair, paletteName, playerPair, type MaterialPair } from "./tint";

/**
 * Draws animated people: one cloned skeleton and one `AnimationMixer` per figure.
 *
 * ## Why this cannot be instanced, and what that costs
 *
 * Every other layer in the renderer uses `InstancedMesh`, and this one cannot. An
 * `InstancedMesh` shares one geometry across all its instances, so all instances share one pose —
 * which is fine for a tree and useless for a crowd where each figure is at a different point in
 * a different clip. Per-instance skinning needs either a vertex-animation texture or an
 * instanced-skinning extension, neither of which is in three r184.
 *
 * So a figure costs a hierarchy (four skinned meshes, ~6 700 triangles) and a mixer. That is the
 * single most expensive thing this renderer does per unit, which is why the cap and the distance
 * tier below exist, and why P0's exit condition is a written-down measurement rather than a
 * feeling.
 *
 * ## This layer never reads the fog — and unlike the others, that is not just economy
 *
 * `update` is handed a list already filtered to what the local player may see, exactly as
 * `UnitLayer` was. For characters the filtering is the ONLY correct answer: there is no fog
 * variant of a person. Washing a figure to fog colour would still leave a moving silhouette,
 * which is the same leak the scatter patch has to `discard` to avoid. So characters have no
 * `WorldMaterialRole` and no fog patch, deliberately — see the note on that type.
 *
 * ## Pooling
 *
 * Clones are pooled per (role, owner) and hidden rather than destroyed. `SkeletonUtils.clone`
 * walks the whole hierarchy and rebuilds bone bindings, so doing it per figure per appearance
 * would be a visible hitch whenever a job cycle changes asset — and a job changes asset four
 * times per cycle.
 */

/**
 * Seconds a clip change takes to blend.
 *
 * Short: a worker swapping from carrying to depositing should read as a change of activity, not
 * as a dissolve. Long enough that the switch is not a visible pop.
 */
const CROSSFADE_SECONDS = 0.2;

/**
 * ## Measured, on a settler party in the sandbox
 *
 * | | |
 * | --- | --- |
 * | Triangles per figure | 6 862 |
 * | **Skinned draw calls per figure** | **10** |
 * | A fifteen-figure party | 150 draws · 102 930 triangles |
 * | Sub-pixel distance (1.60 m, 1080p, 50° FOV) | ~1 850 m |
 *
 * The ten draw calls are the finding. The asset is one mannequin split into ten mesh primitives
 * across four skins and two materials, so a figure costs ten draws where two would do — and
 * unlike a tree, none of it can be instanced. That, not the animation, is the cost that scales:
 * the job system will want a hundred figures, which is a thousand draw calls against a banded
 * terrain's ~1 300.
 *
 * Two consequences, both recorded rather than pre-empted:
 *
 * 1. **The fix is fewer primitives, not less animation.** Merging primitives that share a skin
 *    AND a material would take a figure from ten draws to about four. That belongs in the asset
 *    pipeline, and it is worth doing before the figure count rises.
 * 2. **The distance tier below is therefore a weak lever** and is sized accordingly. It removes
 *    mixer updates, not draws.
 */

/**
 * Beyond this distance from the camera a figure keeps its pose but stops being advanced.
 *
 * 800 m, where a 1.60 m figure is about two screen pixels — comfortably past the point where a
 * gait could be perceived, and short of the ~1 850 m where a figure vanishes entirely.
 *
 * The first version used 300 m, which measurement showed was simply wrong: the match camera orbits
 * between 50 m and 4 000 m and sits around 2 800 m when zoomed out, so at any ordinary working
 * zoom EVERY figure was frozen. It bought almost nothing — freezing removes bone-matrix
 * composition, and the draw calls above are what actually cost — while making the one thing this
 * layer exists for invisible.
 */
const ANIMATE_WITHIN_M = 800;

/**
 * Hard ceiling on figures drawn in one frame, nearest first.
 *
 * A backstop, not a budget, and sized in DRAW CALLS rather than in figures: at the measured ten
 * draws each, 120 figures is ~1 200 calls, which is already the same order as the whole banded
 * terrain. Raising it is not a matter of changing this number — it needs the primitive merge
 * described above first.
 *
 * A ceiling turns "more figures than a frame can afford" into "the distant ones are missing"
 * rather than into a stalled frame.
 */
const MAX_FIGURES = 120;

/**
 * Yaw added to every figure, because the mannequin faces −Z in its own space.
 *
 * `FigureView.yaw` means "the direction this person is HEADING", derived as
 * `atan2(dx, dz)` — which is the rotation that maps local +Z onto the direction of travel. The
 * authored set points the other way: the asset pipeline's own note is that the facade faces −Z,
 * because `export_yup=True` maps Blender's +Y front to glTF −Z, and the characters share that
 * convention. Without this correction every figure walks backwards.
 *
 * Applied HERE rather than by whoever builds the figure list, and that placement is the point: the
 * settler party, and every worker the job system adds later, all pass through this one line. Fixing
 * it at the call site would have fixed the settlers and left the same bug waiting for the workers.
 */
const MODEL_FACING_OFFSET = Math.PI;

export interface FigureView {
  /**
   * Stable identity across frames.
   *
   * Not the unit id: one simulation unit can be many figures (a settler party is fifteen), and a
   * family's figure outlives the building it is walking between. Whoever builds the list owns the
   * scheme; the layer only requires that the same figure keeps the same key, or it loses its
   * clone and its clip restarts every frame.
   */
  key: string;
  role: CharacterRole;
  /** Player slot, for the tint. */
  owner: number;
  x: number;
  y: number;
  z: number;
  /** Facing, radians. */
  yaw: number;
  activity: CharacterActivity;
  /**
   * Seconds to offset this figure's clip by.
   *
   * Fifteen settlers sharing one clip at one phase march in perfect lockstep, which reads as a
   * rendering bug. A per-figure offset is the whole fix.
   */
  phase?: number;
}

interface Figure {
  role: CharacterRole;
  owner: number;
  root: Object3D;
  mixer: AnimationMixer;
  action: AnimationAction | null;
  activity: CharacterActivity | null;
}

/** Frame statistics, for the debug overlay and for P0's write-down. */
export interface CharacterStats {
  /** Figures drawn and advanced. */
  animated: number;
  /** Figures drawn with a frozen pose. */
  frozen: number;
  /** Figures asked for whose asset has not arrived, or which fell past the ceiling. */
  skipped: number;
  /** Skinned draw calls this layer contributes. */
  draws: number;
  triangles: number;
}

export interface CharacterLayerOpts {
  catalogue: CharacterCatalogue;
  /** Player slot to hex colour. */
  colours: ReadonlyMap<number, number>;
}

export class CharacterLayer {
  readonly group = new Group();
  private readonly catalogue: CharacterCatalogue;
  private readonly colours: ReadonlyMap<number, number>;
  private readonly live = new Map<string, Figure>();
  private readonly pool = new Map<string, Figure[]>();
  /** One material pair per (role, owner) — see `materialsFor`. */
  private readonly materials = new Map<string, MaterialPair>();
  private readonly seen = new Set<string>();
  private stat: CharacterStats = {
    animated: 0,
    frozen: 0,
    skipped: 0,
    draws: 0,
    triangles: 0,
  };

  constructor(opts: CharacterLayerOpts) {
    this.catalogue = opts.catalogue;
    this.colours = opts.colours;
    // Same reasoning as `UnitLayer`: people are small and must not be occluded by the ground
    // decals and rings drawn for them.
    this.group.renderOrder = 2;
  }

  get stats(): CharacterStats {
    return this.stat;
  }

  /**
   * Place and animate every figure for this frame.
   *
   * `figures` must already be visibility-filtered — see the class header.
   */
  update(figures: readonly FigureView[], deltaSeconds: number, camera: Vector3): void {
    this.seen.clear();
    let animated = 0;
    let frozen = 0;
    let skipped = 0;
    let draws = 0;
    let triangles = 0;

    // Nearest first, so the ceiling drops the figures whose absence is least visible. Sorting a
    // few hundred entries is a few microseconds; the copy avoids mutating the caller's array.
    const ordered =
      figures.length > MAX_FIGURES
        ? [...figures]
            .sort((a, b) => distance2(a, camera) - distance2(b, camera))
            .slice(0, MAX_FIGURES)
        : figures;
    skipped += figures.length - ordered.length;

    for (const view of ordered) {
      const asset = this.catalogue.get(view.role);
      if (!asset) {
        // Not loaded yet. Ask, and draw nothing this frame rather than stalling the loop.
        this.catalogue.request(view.role);
        skipped++;
        continue;
      }

      const figure = this.acquire(view);
      figure.root.position.set(view.x, view.y, view.z);
      // Upright, never aligned to the terrain normal: a 16 m raster normal makes a figure
      // visibly tip as it crosses a cell boundary. Same rule `UnitLayer` follows.
      figure.root.rotation.set(0, view.yaw + MODEL_FACING_OFFSET, 0);
      figure.root.visible = true;

      if (figure.activity !== view.activity) {
        this.playClip(figure, view, asset.clips.get(clipFor(view.role, view.activity)));
      }

      if (distance2(view, camera) <= ANIMATE_WITHIN_M * ANIMATE_WITHIN_M) {
        figure.mixer.update(deltaSeconds);
        animated++;
      } else {
        frozen++;
      }
      draws += asset.meshes;
      triangles += asset.triangles;
      this.seen.add(view.key);
    }

    // Retire whatever was not asked for. Iterating the key list rather than the map lets the
    // recycle mutate `live` safely.
    for (const key of [...this.live.keys()]) {
      if (this.seen.has(key)) continue;
      this.recycle(key);
    }

    this.stat = { animated, frozen, skipped, draws, triangles };
  }

  /** Reuse a pooled clone for this (role, owner), or build one. */
  private acquire(view: FigureView): Figure {
    const existing = this.live.get(view.key);
    if (existing && existing.role === view.role && existing.owner === view.owner) return existing;
    // The role or owner changed under the same key — a job swapping asset mid-cycle. Give the old
    // clone back before taking a new one, or it leaks.
    if (existing) this.recycle(view.key);

    const bucket = this.bucketKey(view.role, view.owner);
    const pooled = this.pool.get(bucket)?.pop();
    if (pooled) {
      this.live.set(view.key, pooled);
      return pooled;
    }

    const asset = this.catalogue.get(view.role)!;
    const root = cloneSkinned(asset.root);
    this.applyMaterials(root, view.role, view.owner);
    root.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      mesh.castShadow = true;
      mesh.receiveShadow = false;
      // A skinned mesh's bounding volume is the bind pose's, which is wrong the moment it moves.
      // Culling against it drops figures that are on screen.
      mesh.frustumCulled = false;
    });
    const figure: Figure = {
      role: view.role,
      owner: view.owner,
      root,
      mixer: new AnimationMixer(root),
      action: null,
      activity: null,
    };
    this.group.add(root);
    this.live.set(view.key, figure);
    return figure;
  }

  private recycle(key: string): void {
    const figure = this.live.get(key);
    if (!figure) return;
    this.live.delete(key);
    figure.root.visible = false;
    // Stopping the action matters: a pooled figure resumed later must start its new clip cleanly
    // rather than blending out of one it was in minutes ago.
    figure.mixer.stopAllAction();
    figure.action = null;
    figure.activity = null;
    const bucket = this.bucketKey(figure.role, figure.owner);
    const list = this.pool.get(bucket);
    if (list) list.push(figure);
    else this.pool.set(bucket, [figure]);
  }

  private playClip(figure: Figure, view: FigureView, clip: AnimationClip | undefined): void {
    figure.activity = view.activity;
    if (!clip) return;
    const next = figure.mixer.clipAction(clip);
    next.reset();
    // Set the time AFTER reset, which zeroes it. This is what keeps a group of fifteen from
    // marching in step.
    if (view.phase) next.time = view.phase % Math.max(clip.duration, 0.001);
    next.play();
    if (figure.action && figure.action !== next) {
      next.crossFadeFrom(figure.action, CROSSFADE_SECONDS, true);
    }
    figure.action = next;
  }

  private bucketKey(role: CharacterRole, owner: number): string {
    return `${role}#${owner}`;
  }

  /**
   * Swap the template's shared materials for this owner's pair.
   *
   * `SkeletonUtils.clone` shares materials with the template, so without this every player's
   * people would be the same colour — and tinting in place would recolour all of them at once.
   * Keyed by name because the style spec binds the whole asset set to exactly two material names,
   * which is the property that makes a two-line retint possible at all.
   *
   * On a villager the dark half is every garment and prop and the light half is the body underneath, so
   * both carry the owner's colour and the split is clothing against skin. See `tint.ts`.
   */
  private applyMaterials(root: Object3D, role: CharacterRole, owner: number): void {
    const pair = this.materialsFor(role, owner);
    root.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      const current = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      mesh.material =
        current && paletteName(current.name) === DARK_MATERIAL ? pair.dark : pair.light;
    });
  }

  /**
   * The owner's two materials, per (role, owner) rather than per owner.
   *
   * Keyed with the role because the pool of cloned figures is, so a swap has to hand back the same pair the
   * pooled clone already carries. The price is ten identical pairs per player — 160 materials in a full
   * eight-player match rather than 16 — which is a few kilobytes and no extra draw calls, since instancing
   * is not what a skinned figure uses anyway.
   *
   * **No fog patch here, and that is deliberate.** Buildings go through `patchWorldMaterial` because a
   * foreign settlement is DIMMED once explored. A figure is not dimmed: `figures.ts` drops it from the list
   * entirely when the local player cannot see it, because a fog-coloured silhouette is still an intel leak
   * (ADR 0021). Absent, never tinted — so there is nothing for the funnel to do.
   */
  private materialsFor(role: CharacterRole, owner: number): MaterialPair {
    const key = this.bucketKey(role, owner);
    const existing = this.materials.get(key);
    if (existing) return existing;

    const pair = playerPair(owner, this.colours.get(owner) ?? 0xcccccc);
    this.materials.set(key, pair);
    return pair;
  }

  dispose(): void {
    for (const figure of this.live.values()) {
      figure.mixer.stopAllAction();
      this.group.remove(figure.root);
    }
    for (const list of this.pool.values()) {
      for (const figure of list) {
        figure.mixer.stopAllAction();
        this.group.remove(figure.root);
      }
    }
    this.live.clear();
    this.pool.clear();
    // Geometry belongs to the catalogue's templates; only the per-owner materials are ours.
    for (const pair of this.materials.values()) {
      disposePair(pair);
    }
    this.materials.clear();
  }
}

function distance2(at: { x: number; z: number }, camera: Vector3): number {
  const dx = at.x - camera.x;
  const dz = at.z - camera.z;
  return dx * dx + dz * dz;
}
