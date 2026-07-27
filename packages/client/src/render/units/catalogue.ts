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
] as const;

export type CharacterRole = (typeof CHARACTER_ROLES)[number];

/** What a figure is doing, which is all the renderer needs to pick a clip. */
export type CharacterActivity = "idle" | "walk" | "work";

/**
 * Clip names per role and activity, taken from the nine GLBs as they actually are.
 *
 * Two things here are not obvious and both come from the asset set's own notes:
 *
 * **The transporters walk with `Push_Loop`, not `Walk_Loop`.** The base animation library has
 * no carry clip, and `Push_Loop` is its only braced posture. Under `Walk_Loop` both arms swing
 * freely while a log or a sack rides a shoulder nobody is holding — which reads as a bug rather
 * than as a limitation. `Push_Loop` leads the clip list in both those GLBs for this reason.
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
  GoodTransporter: { idle: "Idle_Loop", walk: "Push_Loop", work: "PickUp_Table" },
  LumberjackTransporter: { idle: "Idle_Loop", walk: "Push_Loop", work: "PickUp_Table" },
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

export function buildingUrl(kind: BuildingKindId, state: BuildState): string {
  const folder = BUILDING_FOLDER[kind];
  return `/models/buildings/${folder}/${folder}.${state}.glb`;
}

/** Every URL a kind needs, in build order. */
export function buildingUrls(kind: BuildingKindId): { state: BuildState; url: string }[] {
  return BUILD_STATES.map((state) => ({ state, url: buildingUrl(kind, state) }));
}

/** The two material names the whole set is bound to live in `tint.ts`, with the retint maths. */
