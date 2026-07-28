/**
 * What kinds of building exist, how big they are, and nothing else yet.
 *
 * This is the **asset contract**: the size-class ladder — excerpted in `docs/STYLE.md`, authoritative
 * in `Blico Assets\STYLE.md` — says every building fills its class box exactly, so a kind's footprint is simultaneously an art
 * requirement, a placement rule and a render dimension. One home for the number, for the same
 * reason `protocol/limits.ts` exists — a footprint that lived in the renderer and again in the
 * validator would eventually disagree, and the symptom would be a building you can place but
 * that visibly overlaps its neighbour.
 *
 * Capacities, costs and the storage acceptance table arrive with the economy (P1). They are
 * absent rather than stubbed, because a capacity of `0` that nothing reads is indistinguishable
 * from one that is wrong.
 *
 * ## The circumscribed radius, and why it exists
 *
 * A building may be rotated freely in 15° steps, and computing a rotated corner needs `cos`
 * and `sin` — which CLAUDE.md invariant 4 forbids in simulation maths, because trigonometry is
 * not bit-specified across engines. So every simulation RULE (does it fit, does it overlap, is
 * it inside the settlement radius, is the ground level enough) tests the circle that encloses
 * the footprint instead. That is rotation-independent by construction, so rotation provably
 * cannot change any outcome, and `shared/sim` stays free of trigonometry entirely. Only the
 * renderer knows the real angle.
 *
 * The radii are rounded UP to the 0.25 m pad quantum. Up rather than to-nearest on purpose:
 * the reserved circle must never be smaller than the box it stands for, or two buildings could
 * both pass the overlap test and still intersect on screen.
 */

import { Good, JobKind, type GoodId, type JobId } from "./goods";

/** Size classes from the asset style spec. The footprint is in metres and is square. */
export const SizeClass = {
  /** 4 × 4 m, ridge ≤ 4.5 m — hut, shed, well house. */
  S: 0,
  /** 5 × 5 m, ridge ≤ 7.0 m — town house; tiles into blocks. */
  T: 1,
  /** 8 × 8 m, ridge ≤ 7.0 m — house, smithy, storage. */
  M: 2,
  /** 12 × 12 m, ridge ≤ 10.0 m — town hall, church nave. */
  L: 3,
} as const;

export type SizeClassId = (typeof SizeClass)[keyof typeof SizeClass];

/** Square footprint edge in metres, per class. */
export const CLASS_FOOTPRINT: Record<SizeClassId, number> = {
  [SizeClass.S]: 4,
  [SizeClass.T]: 5,
  [SizeClass.M]: 8,
  [SizeClass.L]: 12,
};

/**
 * Tallest point a class may reach, in metres.
 *
 * Not a simulation rule — nothing in `step` reads a height. It is here because the renderer's
 * placeholder needs to mass an unbuilt kind at roughly the size its art will be, and putting the
 * number next to the footprint keeps the two halves of one class definition together.
 */
export const CLASS_RIDGE: Record<SizeClassId, number> = {
  [SizeClass.S]: 4.5,
  [SizeClass.T]: 7,
  [SizeClass.M]: 7,
  [SizeClass.L]: 10,
};

/**
 * Radius of the circle enclosing the footprint, in metres, rounded up to 0.25 m.
 *
 * `edge / 2 × √2`, precomputed as exact quarter-metre literals so no `Math.sqrt` runs per
 * validity check and no float differs by an ulp between peers.
 */
export const CLASS_RADIUS: Record<SizeClassId, number> = {
  [SizeClass.S]: 3, // 2.8284 → 3.00
  [SizeClass.T]: 3.75, // 3.5355 → 3.75
  [SizeClass.M]: 5.75, // 5.6569 → 5.75
  [SizeClass.L]: 8.5, // 8.4853 → 8.50
};

/**
 * Every building kind, as small integers so the checksum needs no string hashing — the same
 * reason `UnitKind` is numeric.
 *
 * `Camp` and `Centre` are the two stages of one structure and deliberately separate kinds
 * rather than a stage field on one: they have different capacities and different art, and an
 * upgrade is then a kind change rather than a conditional read at every capacity lookup.
 */
export const BuildingKind = {
  /** Stage 1 of a settlement's core: 5 housing, 50 storage. Arrives with the founding. */
  Camp: 0,
  /** Stage 2: no housing, keeps its storage, distributes food. */
  Centre: 1,
  /** Living quarters for one family. The only kind whose art exists today. */
  Hut: 2,
  Granary: 3,
  LogStorage: 4,
  Warehouse: 5,
  FishingHut: 6,
  ShepherdHut: 7,
  CollectorHut: 8,
  Bakery: 9,
} as const;

export type BuildingKindId = (typeof BuildingKind)[keyof typeof BuildingKind];

/**
 * Stable order for UI lists, i18n keys (`match.build.<key>`) and asset folders.
 *
 * The folder name is the PascalCase form of the key, so `catalogue.ts` derives
 * `models/buildings/Hut/Hut.finished.glb` from this list rather than from a second table.
 */
export const BUILDING_KEYS = [
  "camp",
  "centre",
  "hut",
  "granary",
  "logStorage",
  "warehouse",
  "fishingHut",
  "shepherdHut",
  "collectorHut",
  "bakery",
] as const;

export type BuildingKey = (typeof BUILDING_KEYS)[number];

/**
 * Which asset folder holds a kind's five states.
 *
 * Four of these do not match their code name, and the mapping exists rather than the folders being
 * renamed: renaming a delivered asset to match a code name is how an art pipeline and a repository
 * drift apart. So `Camp` is `Encampment`, `CollectorHut` is `ForagingHut`, `Hut` is `LivingQuarter1`,
 * and `Centre` is `SettlementCenter` — with the American spelling the art uses, against the British
 * one the code uses everywhere else.
 *
 * `ShepherdHut` names a folder that does not exist yet; the render catalogue falls back to the
 * procedural placeholder for it and says so once.
 */
export const BUILDING_FOLDER: Record<BuildingKindId, string> = {
  [BuildingKind.Camp]: "Encampment",
  [BuildingKind.Centre]: "SettlementCenter",
  [BuildingKind.Hut]: "LivingQuarter1",
  [BuildingKind.Granary]: "Granary",
  [BuildingKind.LogStorage]: "LogStorage",
  [BuildingKind.Warehouse]: "Warehouse",
  [BuildingKind.FishingHut]: "FishingHut",
  [BuildingKind.ShepherdHut]: "ShepherdHut",
  [BuildingKind.CollectorHut]: "ForagingHut",
  [BuildingKind.Bakery]: "Bakery",
};

/** Size class per kind — the box the art must fill exactly. */
export const BUILDING_CLASS: Record<BuildingKindId, SizeClassId> = {
  [BuildingKind.Camp]: SizeClass.M,
  [BuildingKind.Centre]: SizeClass.M,
  [BuildingKind.Hut]: SizeClass.S,
  [BuildingKind.Granary]: SizeClass.M,
  [BuildingKind.LogStorage]: SizeClass.M,
  [BuildingKind.Warehouse]: SizeClass.L,
  [BuildingKind.FishingHut]: SizeClass.S,
  [BuildingKind.ShepherdHut]: SizeClass.S,
  [BuildingKind.CollectorHut]: SizeClass.S,
  [BuildingKind.Bakery]: SizeClass.M,
};

/**
 * Orientations a building may take: 24 steps of 15°.
 *
 * A rule-adjacent number rather than a rule — no simulation check reads a rotation, because every one
 * uses the circle enclosing the footprint. It lives here because the command schema, the validator
 * and the renderer all have to agree on how many steps there are, and three copies of 24 is three
 * chances to disagree.
 */
export const BUILDING_ROTATIONS = 24;

/**
 * The five construction states, in build order.
 *
 * Every building ships as five separate assets rather than one finished model — the style spec
 * calls that binding, and it is what lets a placed site read as progress instead of popping
 * into existence.
 */
export const BUILD_STATES = ["foundation", "stage1", "stage2", "stage3", "finished"] as const;

export type BuildState = (typeof BUILD_STATES)[number];

/** Square footprint edge of a kind, in metres. */
export function footprintOf(kind: BuildingKindId): number {
  return CLASS_FOOTPRINT[BUILDING_CLASS[kind]];
}

/** Radius every simulation rule uses for a kind — see the header. */
export function radiusOf(kind: BuildingKindId): number {
  return CLASS_RADIUS[BUILDING_CLASS[kind]];
}

/* ------------------------------------------------------------------ what a building DOES */

/**
 * The four functions a building can have.
 *
 * A kind has exactly one. That is a real constraint and it is what keeps the rules small: a
 * building either houses families, stores goods, refines one good into another, or is special. The
 * Camp looks like a counter-example — it houses AND stores — and is not one: it is a `Special`, and
 * its housing and storage are properties of that particular special building rather than a general
 * ability to combine roles.
 */
export const BuildingRole = {
  Living: 0,
  Storage: 1,
  Refinery: 2,
  Special: 3,
} as const;

export type BuildingRoleId = (typeof BuildingRole)[keyof typeof BuildingRole];

export const BUILDING_ROLE: Record<BuildingKindId, BuildingRoleId> = {
  [BuildingKind.Camp]: BuildingRole.Special,
  [BuildingKind.Centre]: BuildingRole.Special,
  [BuildingKind.Hut]: BuildingRole.Living,
  [BuildingKind.Granary]: BuildingRole.Storage,
  [BuildingKind.LogStorage]: BuildingRole.Storage,
  [BuildingKind.Warehouse]: BuildingRole.Storage,
  [BuildingKind.FishingHut]: BuildingRole.Storage,
  [BuildingKind.ShepherdHut]: BuildingRole.Storage,
  [BuildingKind.CollectorHut]: BuildingRole.Storage,
  [BuildingKind.Bakery]: BuildingRole.Refinery,
};

/** Families a kind can house. */
export const HOUSING: Record<BuildingKindId, number> = {
  // The Camp shelters the party that founded it, which is what makes the opening playable — and
  // losing that shelter is the whole cost of upgrading to a Centre.
  [BuildingKind.Camp]: 5,
  [BuildingKind.Centre]: 0,
  [BuildingKind.Hut]: 1,
  [BuildingKind.Granary]: 0,
  [BuildingKind.LogStorage]: 0,
  [BuildingKind.Warehouse]: 0,
  [BuildingKind.FishingHut]: 0,
  [BuildingKind.ShepherdHut]: 0,
  [BuildingKind.CollectorHut]: 0,
  [BuildingKind.Bakery]: 0,
};

/** Total goods a kind can hold, counting every good together. */
export const CAPACITY: Record<BuildingKindId, number> = {
  [BuildingKind.Camp]: 50,
  // Kept across the upgrade. Only the housing is given up.
  [BuildingKind.Centre]: 50,
  [BuildingKind.Hut]: 0,
  [BuildingKind.Granary]: 20,
  [BuildingKind.LogStorage]: 20,
  [BuildingKind.Warehouse]: 100,
  [BuildingKind.FishingHut]: 20,
  [BuildingKind.ShepherdHut]: 20,
  [BuildingKind.CollectorHut]: 20,
  // A refinery is not a store: its grain comes from the settlement and its bread goes to a store.
  [BuildingKind.Bakery]: 0,
};

/** Wood a kind costs to put up. The Centre's is the price of the upgrade. */
export const COST_WOOD: Record<BuildingKindId, number> = {
  // Not built — it arrives with the founding.
  [BuildingKind.Camp]: 0,
  [BuildingKind.Centre]: 5,
  [BuildingKind.Hut]: 3,
  [BuildingKind.Granary]: 3,
  [BuildingKind.LogStorage]: 3,
  [BuildingKind.Warehouse]: 8,
  [BuildingKind.FishingHut]: 3,
  [BuildingKind.ShepherdHut]: 3,
  [BuildingKind.CollectorHut]: 3,
  [BuildingKind.Bakery]: 3,
};

/** Kinds a player may place from the build menu. */
export const PLACEABLE_KINDS: BuildingKindId[] = [
  BuildingKind.Hut,
  BuildingKind.Granary,
  BuildingKind.LogStorage,
  BuildingKind.Warehouse,
  BuildingKind.FishingHut,
  BuildingKind.ShepherdHut,
  BuildingKind.CollectorHut,
  BuildingKind.Bakery,
];

/**
 * What each storage accepts, as (good, allowed origins).
 *
 * `null` origins mean "from anywhere", which is what separates a general store from a specialist
 * one: a Warehouse and the Camp take everything from everyone, and that is precisely why they are
 * the only places the settlement can eat from. A Collector hut and a Fishing hut both hold food and
 * are still different buildings, because each takes it from one job only.
 *
 * `Carried` is admitted everywhere a good is admitted at all, so the settlers' own supplies can be
 * put down in the Camp they just founded — and later refunded into whatever store has room.
 */
const ACCEPTS: Record<BuildingKindId, { good: GoodId; from: readonly JobId[] | null }[]> = {
  [BuildingKind.Camp]: [
    { good: Good.Wood, from: null },
    { good: Good.Grain, from: null },
    { good: Good.Food, from: null },
    { good: Good.Wool, from: null },
  ],
  [BuildingKind.Centre]: [
    { good: Good.Wood, from: null },
    { good: Good.Grain, from: null },
    { good: Good.Food, from: null },
    { good: Good.Wool, from: null },
  ],
  [BuildingKind.Hut]: [],
  [BuildingKind.Granary]: [{ good: Good.Grain, from: [JobKind.Farmer, JobKind.Carried] }],
  [BuildingKind.LogStorage]: [{ good: Good.Wood, from: [JobKind.Lumberjack, JobKind.Carried] }],
  [BuildingKind.Warehouse]: [
    { good: Good.Wood, from: null },
    { good: Good.Grain, from: null },
    { good: Good.Food, from: null },
    { good: Good.Wool, from: null },
  ],
  [BuildingKind.FishingHut]: [{ good: Good.Food, from: [JobKind.Fisher, JobKind.Carried] }],
  [BuildingKind.ShepherdHut]: [{ good: Good.Wool, from: [JobKind.Shepherd, JobKind.Carried] }],
  [BuildingKind.CollectorHut]: [{ good: Good.Food, from: [JobKind.Forager, JobKind.Carried] }],
  [BuildingKind.Bakery]: [],
};

/** Would this kind take that good from that origin? Says nothing about whether it has room. */
export function accepts(kind: BuildingKindId, good: GoodId, from: JobId): boolean {
  for (const rule of ACCEPTS[kind]) {
    if (rule.good !== good) continue;
    if (rule.from === null) return true;
    for (const origin of rule.from) if (origin === from) return true;
  }
  return false;
}

/**
 * Can the settlement EAT from this kind?
 *
 * Only a Warehouse and the settlement's own core. Food in a Collector hut is not yet food anybody
 * can be fed with, which is the rule that gives the Transporter something to do — and the reason a
 * settlement can starve beside a full fishing shed.
 */
export function distributesFood(kind: BuildingKindId): boolean {
  return (
    kind === BuildingKind.Warehouse || kind === BuildingKind.Camp || kind === BuildingKind.Centre
  );
}

/** Is this kind one of the two stages of a settlement's core? */
export function isCore(kind: BuildingKindId): boolean {
  return kind === BuildingKind.Camp || kind === BuildingKind.Centre;
}
