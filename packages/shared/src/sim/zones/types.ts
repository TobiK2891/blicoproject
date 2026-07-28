/**
 * What kinds of work zone exist, and which job each one feeds.
 *
 * ## A zone is a brushed cell set, not a rectangle
 *
 * The player paints on the 16 m navigation grid, so a zone is a set of cell indices. That is what
 * lets a wood follow the shape of the wood rather than the shape of a box, and it is why the snapshot
 * run-length encodes it exactly as `explored` already does — a brushed disc is long runs of
 * consecutive cells, so RLE is a good fit rather than a hopeful one.
 *
 * ## Six kinds, one job each
 *
 * The pairing is one-to-one and total in one direction: every zone kind has exactly one job that
 * works it, and the three jobs that move, bake and build need no zone at all. Keeping that as a table
 * rather than a convention means the UI can offer "assign a Lumberjack" from the zone and "brush a
 * Deforestation zone" from the job without either side hard-coding the other.
 *
 * Agriculture and Meadow are paintable before the Farmer and Shepherd exist. That is deliberate: the
 * validity rules are all written and tested together, because they are one body of reasoning about
 * what ground is good for, and splitting them across milestones would mean writing the same biome
 * predicates twice.
 */

import { JobKind, type JobId } from "../econ/goods";

export const ZoneKind = {
  /** Gathering from standing woodland — needs trees, and leaves them standing. */
  Foraging: 0,
  /** Felling. The only kind whose work REMOVES what it works on. */
  Deforestation: 1,
  /** Planting. What makes wood renewable rather than a finite deposit. */
  Reforestation: 2,
  Fishing: 3,
  Agriculture: 4,
  Meadow: 5,
} as const;

export type ZoneKindId = (typeof ZoneKind)[keyof typeof ZoneKind];

export const ZONE_COUNT = 6;

/** Stable order for UI lists and i18n keys (`match.zone.<key>`). */
export const ZONE_KEYS = [
  "foraging",
  "deforestation",
  "reforestation",
  "fishing",
  "agriculture",
  "meadow",
] as const;

export type ZoneKey = (typeof ZONE_KEYS)[number];

/** The job that works each kind. */
export const ZONE_JOB: Record<ZoneKindId, JobId> = {
  [ZoneKind.Foraging]: JobKind.Forager,
  [ZoneKind.Deforestation]: JobKind.Lumberjack,
  [ZoneKind.Reforestation]: JobKind.Forester,
  [ZoneKind.Fishing]: JobKind.Fisher,
  [ZoneKind.Agriculture]: JobKind.Farmer,
  [ZoneKind.Meadow]: JobKind.Shepherd,
};

/**
 * The kind a job needs, or `null` for the jobs that need no ground.
 *
 * Derived from `ZONE_JOB` rather than written out again, so the two can never disagree about a
 * pairing — the failure that a second hand-maintained table invites.
 */
export const JOB_ZONE: Record<JobId, ZoneKindId | null> = buildJobZone();

function buildJobZone(): Record<JobId, ZoneKindId | null> {
  const table = {} as Record<JobId, ZoneKindId | null>;
  for (const job of Object.values(JobKind)) table[job] = null;
  for (const kind of Object.values(ZoneKind)) table[ZONE_JOB[kind]] = kind;
  return table;
}

/**
 * Kinds a player may brush from the zone tool.
 *
 * All six, including Agriculture and Meadow, whose jobs arrive with the Farmer and the Shepherd. The
 * same arrangement `PLACEABLE_KINDS` has for the build menu: one list the UI reads, so a kind can be
 * withheld without touching the enum.
 */
export const PAINTABLE_ZONES: ZoneKindId[] = [
  ZoneKind.Deforestation,
  ZoneKind.Foraging,
  ZoneKind.Reforestation,
  ZoneKind.Fishing,
  ZoneKind.Agriculture,
  ZoneKind.Meadow,
];

/**
 * What one PARCEL of a field has growing in it.
 *
 * Derived, not stored: `stageOf` reads it off the parcel's ripening tick and the current world clock. It was
 * a stored field once, per zone rather than per parcel, and the change of shape is the whole of ADR 0034.
 *
 * Three stages rather than a continuous "growth" value, because the player's decision is binary — is there
 * anything to reap — and a percentage would invite a UI that reports it, which is a number nobody can act
 * on. `ticksToRipe` exists for a panel that ever wants the countdown anyway.
 */
export const FieldStage = {
  /** Bare earth. The farmer's next trip sows it. */
  Unsown: 0,
  /** Sown and growing. Ripens on its own after `RIPEN_TICKS`, farmer or no farmer. */
  Sown: 1,
  /** Ready. The farmer's next trip reaps one grain and leaves it bare again. */
  Ripe: 2,
} as const;

export type FieldStageId = (typeof FieldStage)[keyof typeof FieldStage];

/** Does this kind hold a crop that ripens? */
export function growsCrop(kind: ZoneKindId): boolean {
  return kind === ZoneKind.Agriculture;
}

/**
 * Zone cells one worker of this kind needs to itself, or 0 for no limit.
 *
 * ## Why gathering is capped and the rest is not
 *
 * Foraging and fishing take from a stock the ground replenishes on its own, and the simulation does not
 * model that stock — a forager produces one food per cycle for ever, wherever it stands. Without a limit
 * the optimal play is therefore a single small zone with twenty families in it, which is both absurd and
 * boring. The cap makes AREA the input: more food means more ground, which means brushing more of the map
 * and defending it.
 *
 * Felling and planting need no cap because the trees actually there are one, and a pasture — like foraging —
 * is unbounded deliberately, because wool buys families and a second limit on population growth would
 * compound with the housing one.
 *
 * **A field is zero here and is nonetheless capped**, which is the one entry that needs explaining. It used
 * to be zero because "a field is bounded by its own ripening clock", and that was true and was the problem:
 * the clock bounded the FIELD, so a second farmer on one raced the first rather than adding to it. A field's
 * cap is now a count of PARCELS and it lives in `crowdingOf`, not here — because this table is POOLED across
 * a settlement's zones of a kind, and a parcel belongs to exactly one zone. See `zones/parcels.ts`, ADR 0034.
 *
 * At 8 m cells, 100 cells is 6 400 m² — an 80 m square — and 50 cells is half that. A fisher gets the
 * smaller share because a fishing zone is water, and a shoreline strip wide enough to hold 100 cells is
 * rare enough that the stricter number is the more permissive rule in practice.
 */
export const CELLS_PER_WORKER: Record<ZoneKindId, number> = {
  [ZoneKind.Foraging]: 100,
  [ZoneKind.Fishing]: 50,
  [ZoneKind.Deforestation]: 0,
  [ZoneKind.Reforestation]: 0,
  /** Not "uncapped" — capped by parcel count, in `crowdingOf`. See the note above. */
  [ZoneKind.Agriculture]: 0,
  [ZoneKind.Meadow]: 0,
};

/**
 * How many families the pooled AREA of a kind supports. `Infinity` for the kinds this rule does not govern.
 *
 * Floor, not a rounded-up minimum: "one forager per 100 cells" is a DENSITY, and a 99-cell zone that
 * supported one worker would break it. The consequence is real and intended — a foraging zone smaller than
 * an 80 m square supports nobody, which the panel says out loud so it reads as a rule rather than a bug.
 *
 * A field's cap is deliberately NOT here. Its rule rounds the other way and does not pool, and putting it in
 * this function would mean `kindCrowding` — which calls this with the cells of every field in the settlement
 * added together — computing a number no rule uses and the panel showing it.
 */
export function workerCapOf(kind: ZoneKindId, cells: number): number {
  const per = CELLS_PER_WORKER[kind];
  if (per <= 0) return Infinity;
  return Math.floor(cells / per);
}

/**
 * May these two kinds share the same ground?
 *
 * ## Planting is a layer, not a land use
 *
 * Every other zone kind says what a piece of ground IS FOR, and two of those cannot both be true — a cell
 * is a wood or a field, not both. Planting is different in kind: it is something done TO ground that is
 * already being used, and the case that makes it obvious is the one this exists for. A managed wood is a
 * Deforestation zone and a Reforestation zone on the same cells: a lumberjack fells, a forester replants,
 * and the wood sustains itself. Forcing them apart made that arrangement impossible to express.
 *
 * So a nursery may share with any kind whose own rules do not contradict a tree standing there:
 *
 * | with | shares | why |
 * | --- | --- | --- |
 * | Deforestation | yes | the managed wood this exists for |
 * | Foraging | yes | foraging needs a tree within reach; planting provides one |
 * | Meadow | yes | pasture with standing timber is a real thing, and neither rule excludes the other |
 * | Agriculture | **no** | a field's own rule is "no trunk within `FIELD_CLEARANCE`", so this would contradict itself |
 * | Fishing | **no** | water. A nursery's ground rule already refuses it; stated so the table is total |
 * | Reforestation | **no** | one tree per cell is the density cap (ADR 0028) |
 *
 * Symmetric, so the paint validator asks the same question whichever kind arrives second — which matters,
 * because otherwise a field could be brushed over an empty nursery that a tree was about to appear in.
 */
export function mayShare(a: ZoneKindId, b: ZoneKindId): boolean {
  const aNursery = a === ZoneKind.Reforestation;
  const bNursery = b === ZoneKind.Reforestation;
  // Exactly one of the two must be the layer. Two nurseries collide, and two land uses collide.
  if (aNursery === bNursery) return false;
  const other = aNursery ? b : a;
  return other !== ZoneKind.Agriculture && other !== ZoneKind.Fishing;
}

/** Does this kind's work consume the trees it stands on? Only felling does. */
export function fellsTrees(kind: ZoneKindId): boolean {
  return kind === ZoneKind.Deforestation;
}

/** Does this kind's work add trees? Only planting does. */
export function plantsTrees(kind: ZoneKindId): boolean {
  return kind === ZoneKind.Reforestation;
}
