/**
 * A working family's cycle, and the reasons one can be stuck.
 *
 * ## Four phases, and why they are not the builder's five
 *
 * A gatherer walks out, works, walks back and puts its load down. A builder walks to the STORE
 * first, loads, walks to the site, unloads, and then stays for a minute putting the building up.
 * The two look similar and are not the same shape: the builder's first leg starts at a store and the
 * gatherer's ends at one, and the builder has a final phase with no counterpart.
 *
 * So they are separate machines on separate fields, and a family is in at most one of them —
 * `siteId` set means building, `job` set means working, and the command layer refuses both at once.
 * Overloading one `phase` field with two enums would make every read ambiguous and every checksum
 * mismatch harder to attribute, which is a bad trade for two integers per family.
 *
 * ## A stall is a state, not an error
 *
 * When a job cannot proceed — its zone was erased, its store is full, its wood is gone — the family
 * goes idle-but-assigned and records WHY. Nothing is auto-repaired: the player brushed the zone and
 * the player fixes it. That is a deliberate choice against helpfulness, because a job that silently
 * re-targets itself is a job whose behaviour cannot be predicted from what is on screen.
 */

export const WorkPhase = {
  /** Not working. Either no job, or stalled — `stall` says which. */
  Idle: 0,
  /** Walking from the store to the cell being worked. */
  ToWork: 1,
  /** At the cell, doing the work. */
  Working: 2,
  /** Carrying the result back. */
  ToStore: 3,
  /** Handing it over. */
  Depositing: 4,
} as const;

export type WorkPhaseId = (typeof WorkPhase)[keyof typeof WorkPhase];

/**
 * Why a family with a job is not working.
 *
 * Every one of these is a condition the PLAYER created and can undo, which is what makes showing the
 * reason worth the field. There is deliberately no "unknown".
 */
export const Stall = {
  None: 0,
  /** The zone was erased, or never existed. */
  NoZone: 1,
  /** Nowhere to put what this job makes: no accepting store, or every one full. */
  StoreFull: 2,
  /** A deforestation zone with nothing left standing. */
  NoTrees: 3,
  /** A transporter whose source building is gone. */
  NoSource: 4,
  /** A transporter whose source holds nothing the destination would take. */
  NoGoods: 5,
  /** The family has no home, so it has nowhere to start from. */
  NoHome: 6,
  /** A farmer whose field is sown and not yet ripe. The one stall that clears itself. */
  Ripening: 7,
  /** A baker with no grain anywhere in the settlement to bake. */
  NoGrain: 8,
  /** A baker with no bakery — it was demolished, or never built. */
  NoWorkplace: 9,
  /** A forester whose nursery has a tree in every cell. Nothing left to plant. */
  NoSpace: 10,
} as const;

export type StallId = (typeof Stall)[keyof typeof Stall];

/** Stable order for i18n keys (`match.stall.<key>`). */
export const STALL_KEYS = [
  "none",
  "noZone",
  "storeFull",
  "noTrees",
  "noSource",
  "noGoods",
  "noHome",
  "ripening",
  "noGrain",
  "noWorkplace",
  "noSpace",
] as const;

/** Is this family doing something right now? */
export function isWorking(phase: WorkPhaseId): boolean {
  return phase !== WorkPhase.Idle;
}

/**
 * `Family.carrying` when the family's hands are empty.
 *
 * **Not zero**, and that is the whole point of it existing. Every other "nothing" in the state is 0
 * because ids start at 1 — `siteId`, `zoneId`, `targetId` all work that way. Good ids do NOT: `Wood`
 * is 0, because it indexes `Building.stock`. Using 0 here made a lumberjack holding a log
 * indistinguishable from one holding nothing, so every delivery silently succeeded without moving any
 * wood, and a full store never stalled anybody.
 *
 * Caught by the first end-to-end cycle test, which is the argument for driving those cycles through
 * `step` rather than asserting on the phase machine directly.
 */
export const CARRYING_NONE = -1;
