import { BUILD_STATES, BUILDING_FOLDER, type BuildingKindId, type BuildState } from "@blico/shared";

/**
 * Where every character and building asset lives, and which animation clip plays when.
 *
 * The single place that knows about files on disk. Everything downstream takes a role or a
 * kind, never a URL — so moving the asset tree, or an author renaming a folder, is one edit
 * here. The predecessor spread model paths through the layers that used them and had three
 * different spellings of its tree directory.
 *
 * ## Roles are art, not gameplay
 *
 * A role is one authored GLB. It is deliberately NOT a job: the Farmer uses `Sower` while
 * sowing and `Harvester` while reaping, and every job swaps to `GoodTransporter` for its loaded
 * walk home. So the job → role mapping belongs with the jobs (P2) and this file only has to
 * say what each role can do.
 */

export const CHARACTER_ROLES = [
  "Settler",
  "Inhabitant",
  "Collector",
  "Fisher",
  "Lumberjack",
  "Sower",
  "Harvester",
  "GoodTransporter",
  "LumberjackTransporter",
  "Explorer",
] as const;

export type CharacterRole = (typeof CHARACTER_ROLES)[number];

/** What a figure is doing, which is all the renderer needs to pick a clip. */
export type CharacterActivity = "idle" | "walk" | "work";

/**
 * Clip names per role and activity, taken from the nine GLBs as they actually are.
 *
 * Two things here are not obvious and both come from the asset set's own notes:
 *
 * **Everybody walks with `Walk_Loop`, transporters included.** The two carrying GLBs also have
 * `Push_Loop`, which is the library's only braced posture and was used here on the theory that a
 * free-swinging arm under a shouldered log reads as a bug. Seen in motion it is the other way
 * round: a push has a cart in it, so a figure pushing nothing crosses the map leaning into thin
 * air, which is a stranger picture than the arm. Walking with a load is the smaller lie.
 *
 * **The work clips are stand-ins.** `Sword_Attack` is the axe chop, the scythe sweep and the
 * fishing cast; `Fixing_Kneeling` is hoeing. None were authored for these tools, so a tool will
 * not meet the ground the way a purpose-made clip would. Recorded here rather than discovered
 * later while staring at a lumberjack.
 */
const CLIPS: Record<CharacterRole, Record<CharacterActivity, string>> = {
  Settler: { idle: "Idle_Loop", walk: "Walk_Loop", work: "Fixing_Kneeling" },
  Inhabitant: { idle: "Idle_Loop", walk: "Walk_Loop", work: "Interact" },
  Collector: { idle: "Idle_Loop", walk: "Walk_Loop", work: "PickUp_Table" },
  Fisher: { idle: "Idle_Loop", walk: "Walk_Loop", work: "Sword_Attack" },
  Lumberjack: { idle: "Idle_Loop", walk: "Walk_Loop", work: "Sword_Attack" },
  Sower: { idle: "Idle_Loop", walk: "Walk_Loop", work: "Fixing_Kneeling" },
  Harvester: { idle: "Idle_Loop", walk: "Walk_Loop", work: "Sword_Attack" },
  GoodTransporter: { idle: "Idle_Loop", walk: "Walk_Loop", work: "PickUp_Table" },
  LumberjackTransporter: { idle: "Idle_Loop", walk: "Walk_Loop", work: "PickUp_Table" },
  // An explorer JOGS, and that is the third non-obvious row. It is the one unit whose speed is its
  // whole point, and a walk cycle under a figure crossing the ground at 8 m/s slides — the feet lose
  // the floor, which is the tell that a clip and a speed disagree. Its `work` clip is a placeholder
  // it should never reach: an explorer has no work.
  Explorer: { idle: "Idle_Loop", walk: "Jog_Fwd_Loop", work: "Interact" },
};

/** The clip a role plays for an activity. Every role has all three; a test asserts it. */
export function clipFor(role: CharacterRole, activity: CharacterActivity): string {
  return CLIPS[role][activity];
}

export function characterUrl(role: CharacterRole): string {
  return `/models/units/${role}.glb`;
}

/**
 * Authored height of every character, in metres.
 *
 * All nine are the same mannequin rescaled to 1.60 m by the build script, which asserts it — so
 * this is one constant rather than a per-role measurement, and a figure that came out the wrong
 * size is an asset bug rather than something to compensate for here.
 */
export const CHARACTER_HEIGHT_M = 1.6;

/**
 * A crop variant's GLB.
 *
 * Under `misc/` rather than `buildings/` because the two variants are GROWTH stages, not construction
 * states — the asset project makes the same distinction, and putting it here would have implied a
 * `BuildingKind` that does not exist.
 */
export function cropUrl(variant: "low" | "high"): string {
  return `/models/misc/Wheat/Wheat.${variant}.glb`;
}

/**
 * The sheep's GLB.
 *
 * Under `units/` because that is where the asset project keeps it, and it is a skinned character rig like
 * the villagers — but it is NOT a `CharacterRole`: it has no walk and no work clip, and every role in that
 * table is a person with all three. `sheepLayer.ts` freezes it instead.
 */
export function sheepUrl(): string {
  return "/models/units/Sheep.glb";
}

export function buildingUrl(kind: BuildingKindId, state: BuildState): string {
  const folder = BUILDING_FOLDER[kind];
  return `/models/buildings/${folder}/${folder}.${state}.glb`;
}

/** Every URL a kind needs, in build order. */
export function buildingUrls(kind: BuildingKindId): { state: BuildState; url: string }[] {
  return BUILD_STATES.map((state) => ({ state, url: buildingUrl(kind, state) }));
}

/** The two material names the whole set is bound to live in `tint.ts`, with the retint maths. */
