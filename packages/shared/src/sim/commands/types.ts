/**
 * The command set, as plain TypeScript.
 *
 * Deliberately NOT Zod. The wire schema lives in `protocol/` and validates at the socket
 * boundary; the simulation's hot path carries no schema code and `sim/` never imports
 * Zod. A compile-time assertion test keeps the two from drifting.
 */

import type { BuildPad } from "../../terrain/pads";

/**
 * Owner value for commands the RELAY injects rather than a player sending them.
 *
 * Unforgeable by construction: the relay filters every incoming batch to
 * `c.owner === slot` with `slot >= 0`, so `-1` can never survive a client submission.
 * This replaces the predecessor's trick of appending system commands onto the
 * lowest-numbered connected slot's array, which was structurally forgeable — a client
 * that happened to be slot 0 could send one.
 */
export const SYSTEM_SLOT = -1;

/**
 * A rectangle of navigation cells, in cell coordinates.
 *
 * `w` and `h` are counts, not offsets, so a single cell is `{ w: 1, h: 1 }` rather than a zero-sized
 * rect nobody can decide the meaning of.
 */
export interface ZoneRect {
  i: number;
  j: number;
  w: number;
  h: number;
}

export type Command =
  | {
      type: "moveUnits";
      owner: number;
      unitIds: number[];
      x: number;
      z: number;
      /** Append to the units' existing route instead of replacing it. */
      queue: boolean;
    }
  | { type: "stopUnits"; owner: number; unitIds: number[] }
  | { type: "foundSettlement"; owner: number; unitId: number }
  | {
      type: "placeBuilding";
      owner: number;
      settlementId: number;
      kind: number;
      x: number;
      z: number;
      /** One of 24 fifteen-degree steps. No rule reads it — see `Building.rot`. */
      rot: number;
    }
  /** Abandon a site that has not finished. Refunds its wood and frees its family. */
  | { type: "cancelBuilding"; owner: number; buildingId: number }
  | { type: "demolishBuilding"; owner: number; buildingId: number }
  /** Camp → Centre: gives up the housing, keeps the storage. */
  | { type: "upgradeCentre"; owner: number; settlementId: number }
  /**
   * Brush cells into a work zone.
   *
   * Rectangles rather than cells because a whole stroke travels as ONE command: the client
   * accumulates the drag and coalesces it on pointer-up. A cell-per-command scheme would blow the
   * 16-command-per-tick cap on any real brush stroke.
   *
   * Cells that are unsuitable or already zoned are SKIPPED, not refused — a stroke that clips the
   * edge of an existing zone should paint what it legally can, the way a paint tool behaves. The
   * command only fails when nothing at all could be painted.
   */
  | {
      type: "paintZone";
      owner: number;
      settlementId: number;
      kind: number;
      rects: ZoneRect[];
    }
  /** Unpaint cells. Removes from whichever of the player's zones holds them; empties are deleted. */
  | { type: "eraseZone"; owner: number; settlementId: number; rects: ZoneRect[] }
  /**
   * Put a family to work, or take it off work with `job: 0`.
   *
   * `zoneId` names the ground for the jobs that need ground; `targetId` names the store to empty for a
   * Transporter. Exactly one of the two is read, decided by the job — a single polymorphic field would
   * be smaller and would make every read ambiguous.
   */
  | {
      type: "setJob";
      owner: number;
      familyId: number;
      job: number;
      zoneId: number;
      targetId: number;
    }
  /** Move a family into different living quarters. */
  | { type: "relocateFamily"; owner: number; familyId: number; homeId: number }
  /** Raise a family: food, wool and a free roof. */
  | { type: "buyFamily"; owner: number; settlementId: number }
  /**
   * Send out a new settler party.
   *
   * Costs five idle families AND the supplies they will put down when they found — see
   * `commands/growth.ts` for why the second half is not optional.
   */
  | { type: "buySettlers"; owner: number; settlementId: number }
  /** Recruit one explorer: food, wool, and one idle family who goes. */
  | { type: "buyExplorer"; owner: number; settlementId: number }
  | { type: "pauseMatch"; owner: number }
  | { type: "resumeMatch"; owner: number }
  | { type: "setControl"; owner: typeof SYSTEM_SLOT; slot: number; control: 0 | 1 };

/**
 * Commands that remain valid while the match is paused.
 *
 * Everything else is refused. Otherwise a player could call a pause and spend it queueing
 * orders at leisure — which would turn the anti-grief cooldown into a way to buy thinking
 * time, and make pausing worth doing for advantage rather than for a phone call.
 */
export const PAUSED_COMMANDS: readonly CommandType[] = ["pauseMatch", "resumeMatch", "setControl"];

export type CommandType = Command["type"];

/** Why a command was refused. Surfaced to the player as a toast, never silently. */
export type RejectReason =
  | "no-such-unit"
  | "not-owner"
  | "not-controlled"
  | "out-of-bounds"
  | "no-standing-room"
  | "path-budget"
  | "no-path"
  | "empty-selection"
  | "too-many-units"
  | "paused"
  | "not-paused"
  | "already-paused"
  | "pause-cooldown"
  | "pause-too-recent"
  | "must-stand-still"
  | "too-close-to-settlement"
  | "settlement-limit"
  | "settlement-budget"
  | "unsuitable-ground"
  | "no-such-settlement"
  | "no-such-building"
  | "unknown-building-kind"
  | "bad-rotation"
  | "out-of-settlement-range"
  | "overlaps-building"
  | "ground-too-steep"
  | "not-enough-wood"
  | "no-idle-family"
  | "too-many-sites"
  | "building-limit"
  | "already-built"
  | "core-not-upgradable"
  | "families-not-housed"
  | "unknown-zone-kind"
  | "too-many-rects"
  | "rect-too-large"
  /** Nothing in the stroke could be painted: wrong ground, out of range, or already zoned. */
  | "no-zonable-cells"
  | "zone-full"
  | "too-many-zones"
  | "no-such-family"
  | "unknown-job"
  | "family-is-building"
  | "no-such-zone"
  | "wrong-zone-kind"
  | "no-housing"
  /** A Baker pointed at a building that is not a Bakery. */
  | "wrong-workplace"
  /**
   * A store told to take a good it would never accept from this job.
   *
   * Its own reason rather than a widened `wrong-workplace`, whose string is "That is not a bakery" and is
   * exactly right for the case it covers. A `RejectReason` member is one union line and two i18n lines; it
   * is not a wire enum and not `GameState`, so it costs no version bump.
   */
  | "wrong-store"
  /** A gathering zone is at its area cap, or every parcel of a field is taken. */
  | "zone-crowded"
  | "not-enough-food"
  | "not-enough-wool"
  /** A unit was told to do something only another kind can — founding, asked of an explorer. */
  | "wrong-unit-kind";

/**
 * A validated command plus everything expensive that validation already worked out.
 *
 * The split matters: `validate` is read-only and does ALL the deciding, `apply` is total
 * and cannot fail. So a rejected command costs zero mutation and `apply` contains no
 * branch on a game rule — which is what makes it impossible for it to half-apply.
 *
 * Pathfinding runs in `validate`, because "can this order be carried out" IS the
 * decision, and its result is exactly what `apply` needs to write.
 */
export type Plan =
  | {
      ok: true;
      command: Command;
      /** Indices into `state.units`, ascending — resolved once, reused by `apply`. */
      unitIndices: number[];
      /** For `moveUnits`: the route every selected unit adopts. */
      path?: readonly { x: number; z: number }[];
      /** False when the route only gets as close to the target as it can. */
      complete?: boolean;
      /** For `foundSettlement`: the quantized pad, already validated and levelled. */
      pad?: BuildPad;
      /**
       * For `placeBuilding`: the quantized site and how much wood it needs.
       *
       * Worked out by `validate` because deciding whether the wood exists and deciding where it
       * comes from are the same question — and `apply` must not be able to discover, halfway
       * through, that it cannot pay.
       */
      site?: { x: number; z: number; cost: number; familyIndex: number };
      /**
       * For `foundSettlement` and `placeBuilding`: `state.felled` with the trees under the footprint
       * added, or the array unchanged when nothing stood there.
       *
       * Computed here for the same reason the pad and the site are: it needs the tree index and the
       * context, which `apply` does not have — and because deriving the canonical trees is the
       * expensive half, so doing it once on the command that was accepted beats doing it again.
       *
       * Unchanged means the SAME array reference, which is what keeps `felledSetFor`'s memoisation
       * from being thrown away by every hut raised on open grass.
       */
      clearedTrees?: number[];
      /**
       * For `paintZone` and `eraseZone`: exactly which cells change, and for a paint, which zone
       * they join.
       *
       * Worked out by `validate` for the usual reason — deciding whether a stroke is legal IS
       * deciding which of its cells are, and re-deriving that in `apply` would mean running every
       * ground rule twice and being free to reach a different answer the second time.
       *
       * `zoneIndex` is an index into `state.zones` for a paint that extends an existing zone, or
       * -1 when a new zone is to be created.
       */
      zoneCells?: number[];
      zoneIndex?: number;
      /**
       * For `setJob` and `relocateFamily`: which family, and everything the assignment worked out.
       *
       * `travelTicks` in particular came from the one path query this whole phase adds, run here
       * because "can this job be done" and "how far is the walk" are answered by the same search.
       */
      assignment?: {
        familyIndex: number;
        workCell?: number;
        targetId?: number;
        travelTicks?: number;
      };
      /**
       * For `buySettlers`: indices into `state.families` of the five who leave. For `buyExplorer`: the one.
       *
       * Chosen by `validate` for the usual reason, with a specific one on top: between validation and
       * application a family must not be able to have taken a job, and resolving the set once is what
       * makes "exactly these five" a fact rather than a second search that could answer differently.
       */
      party?: number[];
    }
  | { ok: false; reason: RejectReason; command: Command };
