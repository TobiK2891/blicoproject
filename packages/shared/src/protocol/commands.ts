/**
 * Zod schemas for the command set — the wire boundary.
 *
 * The TypeScript `Command` union lives in `sim/commands/types.ts`, and deliberately does not import
 * Zod: the simulation's hot path carries no schema code. `commands.test.ts` asserts the two are
 * structurally identical, so they cannot drift apart silently.
 *
 * `setControl` is absent from this union on purpose. It is a SYSTEM command with `owner === -1`, and
 * the relay filters every incoming batch to `owner === slot` with `slot >= 0` — so a client cannot
 * express it, and the schema not admitting it is the second lock on the same door. The predecessor
 * injected system commands onto the lowest connected slot's array, which a client that happened to
 * be slot 0 could forge.
 */

import { z } from "zod";
import { MAX_SELECTION } from "./limits";

const UnitIds = z
  .array(z.number().int().nonnegative())
  .min(1)
  .max(MAX_SELECTION);

const Coord = z.number().finite();

export const CommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("moveUnits"),
    owner: z.number().int().nonnegative(),
    unitIds: UnitIds,
    x: Coord,
    z: Coord,
    queue: z.boolean(),
  }),
  z.object({
    type: z.literal("stopUnits"),
    owner: z.number().int().nonnegative(),
    unitIds: UnitIds,
  }),
  z.object({
    type: z.literal("foundSettlement"),
    owner: z.number().int().nonnegative(),
    unitId: z.number().int().nonnegative(),
  }),
  z.object({ type: z.literal("pauseMatch"), owner: z.number().int().nonnegative() }),
  z.object({ type: z.literal("resumeMatch"), owner: z.number().int().nonnegative() }),
]);

/** A command as it may arrive from a client. */
export type WireCommand = z.infer<typeof CommandSchema>;
