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
  | "unsuitable-ground";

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
    }
  | { ok: false; reason: RejectReason; command: Command };
