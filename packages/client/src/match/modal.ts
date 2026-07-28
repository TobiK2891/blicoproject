/**
 * The three tools that own the left mouse button, and the one ladder that keeps them apart.
 *
 * ## Why this exists at all
 *
 * There were two modal tools — the zone brush and the building placement — and their exclusivity lived in
 * three separate places: `armZone` called `placement.cancel()`, `onPointerUp` checked the brush first with a
 * comment explaining why, and Escape unwound them in a hand-written order. Three call sites agreeing by
 * convention is fine for two tools. With a third, the failure mode is a click doing the tool the player did
 * NOT pick, which produces no error anywhere — exactly the class of defect `SelectionPanel.test.tsx` was
 * written for.
 *
 * So the ladder is DATA. `onPointerUp` and Escape both read `MODAL_ORDER`, so they cannot disagree about it,
 * and `modal.test.ts` walks every arming order rather than trusting three comments to stay true.
 *
 * ## The order is specificity descending, and each rung earns its place
 *
 * - **aim** is consumed by ONE click. It was armed a moment ago from a button the player is still looking
 *   at, so it is the most recent intent and the shortest-lived.
 * - **brush** owns a whole stroke — press, drag, release — so it has to outrank the placement it disarmed.
 * - **placement** stays armed deliberately, so a player laying out a row of huts does not re-pick the kind
 *   every time. That longevity is exactly why it is last: it is the tool most likely to be armed while the
 *   player is thinking about something else.
 */

/** A tool that owns the pointer while it is armed. */
export interface ModalTool {
  /**
   * Is it armed right now?
   *
   * A method rather than a getter, so an adapter can be an object literal of two arrow functions closing
   * over the tool. A getter in a literal binds `this` to the literal, which is the trap that shape invites.
   */
  isActive(): boolean;
  /**
   * Put the tool away completely.
   *
   * "Completely" is load-bearing: the brush's own teardown is three statements — cancel the stroke, disarm
   * the kind, and clear the ground preview — and forgetting the third leaves a white outline sitting on the
   * terrain with nothing holding it. An adapter that only calls `brush.cancel()` reintroduces that.
   */
  cancel(): void;
}

/** Tool names, most specific first. Escape unwinds in this order and so does the pointer. */
export const MODAL_ORDER = ["aim", "brush", "placement"] as const;

export type ModalName = (typeof MODAL_ORDER)[number];

/**
 * The registry, and the only thing that arms or cancels a modal tool.
 *
 * Registration is separate from construction because the tools are built at different points in
 * `MatchCanvas` — the brush needs the raster size, the aim needs the driver — and a constructor taking all
 * three would force their order.
 */
export class ModalTools {
  private readonly tools = new Map<ModalName, ModalTool>();

  register(name: ModalName, tool: ModalTool): void {
    this.tools.set(name, tool);
  }

  /**
   * Make `name` the armed tool by putting every other one away.
   *
   * Does NOT arm it — the tool's own `arm` does that, because only it knows what it is being armed WITH.
   * Called by each tool's arming path, so "arming one disarms the others" is one rule in one place.
   */
  claim(name: ModalName): void {
    for (const [other, tool] of this.tools) {
      if (other !== name) tool.cancel();
    }
  }

  /** The armed tool highest up the ladder, or null. */
  topmost(): ModalName | null {
    for (const name of MODAL_ORDER) {
      if (this.tools.get(name)?.isActive()) return name;
    }
    return null;
  }

  /**
   * Put away the most specific armed tool. Returns false when nothing was armed.
   *
   * One rung per call, which is what makes Escape feel like backing out rather than like a reset: a player
   * who armed an aim while a placement was still up gets the aim back first.
   */
  cancelTopmost(): boolean {
    const name = this.topmost();
    if (!name) return false;
    this.tools.get(name)!.cancel();
    return true;
  }

  /** Is any modal tool armed? Used to decide whether the pointer belongs to a tool or to the selection. */
  get busy(): boolean {
    return this.topmost() !== null;
  }
}
