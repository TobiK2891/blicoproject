/**
 * The four goods, and who is allowed to have produced them.
 *
 * ## Why a good carries its producer
 *
 * A Collector hut and a Fishing hut both hold food, and they are still different buildings: one
 * takes food from foragers, the other from fishers. So storage acceptance is keyed on the PAIR
 * (good, producing job) rather than on the good alone. That is not decoration — it is what makes the
 * Transporter job load-bearing, because food sitting in a Collector hut is not food the settlement
 * can eat until somebody moves it to a Warehouse or the Camp.
 *
 * The job list therefore has to exist before the job SYSTEM does. It is a plain enum of who can be
 * the origin of a good, read by the acceptance table below, and the cycles that drive those jobs
 * arrive later.
 */

export const Good = {
  /** The lumberjack's log. One good, not log-and-plank: there is no sawmill. */
  Wood: 0,
  Grain: 1,
  /** The only consumable. Foragers, fishers and the bakery all make it. */
  Food: 2,
  /** Only ever spent on a new family. */
  Wool: 3,
} as const;

export type GoodId = (typeof Good)[keyof typeof Good];

export const GOOD_COUNT = 4;

/** Stable order for UI lists, icon files and i18n keys (`match.goods.<key>`). */
export const GOOD_KEYS = ["wood", "grain", "food", "wool"] as const;

export type GoodKey = (typeof GOOD_KEYS)[number];

/**
 * Every origin a good can have.
 *
 * `Carried` is the settlers' own supplies, and it is the reason a founded settlement can build
 * anything at all: at tick zero there are five families, no huts and no jobs, so without a starting
 * stock the first hut would need a lumberjack who needs a storage that needs a hut. It is a real
 * source rather than a special case, which keeps the acceptance table honest.
 */
export const JobKind = {
  None: 0,
  Carried: 1,
  Forager: 2,
  Fisher: 3,
  Lumberjack: 4,
  Forester: 5,
  Farmer: 6,
  Shepherd: 7,
  Transporter: 8,
  Baker: 9,
  Builder: 10,
} as const;

export type JobId = (typeof JobKind)[keyof typeof JobKind];

/** Stable order for UI lists and i18n keys (`match.job.<key>`). */
export const JOB_KEYS = [
  "none",
  "carried",
  "forager",
  "fisher",
  "lumberjack",
  "forester",
  "farmer",
  "shepherd",
  "transporter",
  "baker",
  "builder",
] as const;

/** What each job produces, or `null` for the ones that move and build rather than make. */
export const JOB_PRODUCES: Record<JobId, GoodId | null> = {
  [JobKind.None]: null,
  [JobKind.Carried]: null,
  [JobKind.Forager]: Good.Food,
  [JobKind.Fisher]: Good.Food,
  [JobKind.Lumberjack]: Good.Wood,
  [JobKind.Forester]: null,
  [JobKind.Farmer]: Good.Grain,
  [JobKind.Shepherd]: Good.Wool,
  [JobKind.Transporter]: null,
  [JobKind.Baker]: Good.Food,
  [JobKind.Builder]: null,
};

/** A fresh, empty stock array. One count per good, indexed by `GoodId`. */
export function emptyStock(): number[] {
  return new Array<number>(GOOD_COUNT).fill(0);
}
