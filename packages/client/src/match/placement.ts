import type { PerspectiveCamera } from "three";
import {
  BUILDING_ROTATIONS,
  placeProblem,
  type BuildingKindId,
  type RejectReason,
  type Settlement,
} from "@blico/shared";
import { screenToGround } from "../render/core/coords";
import type { MatchDriver } from "./driver";
import type { MatchView } from "../render/MatchView";
import type { ModalTools } from "./modal";

/**
 * Arming a building, aiming it, turning it, putting it down.
 *
 * ## The ghost asks the simulation, not a copy of it
 *
 * Validity comes from `placeProblem` in `@blico/shared` — the very function `validate` calls. So the
 * ghost turning green is a promise the simulation keeps, and there is no second set of placement
 * rules to drift out of step with the first. That matters more than it sounds: a menu or a preview
 * with its own rules eventually offers something the simulation refuses, and the player has no way to
 * tell which of the two is wrong.
 *
 * Reading state per pointer move is affordable because `placeProblem` is ordered cheapest-first and
 * touches nothing but state and the derived terrain.
 *
 * ## Rotation lives only here
 *
 * Q and E step through 24 orientations. The simulation stores the index and never reads it — every
 * rule uses the circle enclosing the footprint — so this is the only place the number becomes an
 * angle, and the only place that needs to know 15° is a fifteenth of a turn.
 */

export interface PlacementHost {
  driver: MatchDriver;
  view: MatchView;
  /**
   * The ladder the three modal tools share.
   *
   * Arming has to go through it, or exclusivity is only as good as whichever call site remembered: before
   * this, `aim.arm` claimed and `armZone` cancelled the placement by hand, and arming the PLACEMENT told
   * nobody — so a player could have a job aim and a building ghost live at the same time, and one click
   * would do whichever block `onPointerUp` reached first.
   */
  tools: ModalTools;
  /** The WebGL canvas, for projecting the cursor onto the ground. */
  dom: HTMLElement;
  camera: PerspectiveCamera;
  /** Which settlement is building. Null when the player has none selected. */
  settlement: () => Settlement | null;
  /** Called whenever the armed kind, the rotation or the current problem changes. */
  onChange: () => void;
  /**
   * A click that could not place anything, with the reason.
   *
   * Separate from `onChange` because it is an EVENT, not a state: the player needs telling once, at
   * the cursor, that the click they just made did nothing. Without this the only feedback is a small
   * warning in the build menu on the other side of the screen, which is indistinguishable from the
   * build system being broken.
   */
  onRefused: (reason: RejectReason) => void;
}

export class Placement {
  private kindArmed: BuildingKindId | null = null;
  private rotation = 0;
  private problemNow: RejectReason | null = null;
  private cursor: { x: number; z: number } | null = null;
  private readonly host: PlacementHost;

  constructor(host: PlacementHost) {
    this.host = host;
  }

  get kind(): BuildingKindId | null {
    return this.kindArmed;
  }

  get rot(): number {
    return this.rotation;
  }

  /** Why the building cannot go where the cursor is, or null. Null with no kind armed. */
  get problem(): RejectReason | null {
    return this.problemNow;
  }

  get active(): boolean {
    return this.kindArmed !== null;
  }

  /** Arm a kind, or disarm by passing the one already armed — so the menu button toggles. */
  arm(kind: BuildingKindId | null): void {
    this.kindArmed = this.kindArmed === kind ? null : kind;
    if (this.kindArmed === null) {
      this.cancel();
      return;
    }
    this.host.tools.claim("placement");
    this.host.onChange();
  }

  cancel(): void {
    this.kindArmed = null;
    this.problemNow = null;
    this.cursor = null;
    this.host.view.setGhost(null);
    this.host.onChange();
  }

  /** Turn by one step. `+1` for E, `-1` for Q. */
  turn(direction: number): void {
    if (this.kindArmed === null) return;
    this.rotation = (this.rotation + direction + BUILDING_ROTATIONS) % BUILDING_ROTATIONS;
    this.refresh();
    this.host.onChange();
  }

  /** The cursor moved. Cheap enough to call from `pointermove`. */
  aim(clientX: number, clientY: number): void {
    if (this.kindArmed === null) return;
    // The heights the terrain is DRAWN from, not the bake's: inside a settlement the two differ by
    // the height of the levelled pad, so raycasting the bake would put the ghost — and the building —
    // metres from where the cursor is.
    const ground = screenToGround(
      clientX,
      clientY,
      this.host.dom,
      this.host.camera,
      this.host.view.terrain.field,
    );
    this.cursor = ground ? { x: ground.x, z: ground.z } : null;
    this.refresh();
  }

  /**
   * Put it down. Returns the reason it was refused, or null if the command went out.
   *
   * The command is submitted even though the ghost already knows the answer — the simulation decides,
   * and this tab does not act on local input (invariant 11). What the local check buys is a red ghost
   * instead of a click that silently does nothing.
   */
  place(): RejectReason | null {
    if (this.kindArmed === null) return null;
    const refuse = (reason: RejectReason): RejectReason => {
      this.host.onRefused(reason);
      return reason;
    };
    const settlement = this.host.settlement();
    if (!settlement) return refuse("no-such-settlement");
    // No ground under the cursor at all — the pointer is over the sky, or over a chunk that has not
    // been built. Reported rather than ignored: a click that lands nowhere still deserves an answer.
    if (!this.cursor) return refuse("out-of-bounds");
    if (this.problemNow) return refuse(this.problemNow);

    this.host.driver.submit({
      type: "placeBuilding",
      owner: this.host.driver.localSlot,
      settlementId: settlement.id,
      kind: this.kindArmed,
      x: this.cursor.x,
      z: this.cursor.z,
      rot: this.rotation,
    });
    // Stays armed, so a player laying out a row of huts does not re-pick the kind every time. Escape
    // or a right-click disarms.
    return null;
  }

  /** Recompute the problem and move the ghost. Called on aim, turn, and every tick. */
  refresh(): void {
    if (this.kindArmed === null) return;
    const settlement = this.host.settlement();
    if (!settlement || !this.cursor) {
      this.problemNow = settlement ? null : "no-such-settlement";
      this.host.view.setGhost(null);
      return;
    }
    const before = this.problemNow;
    this.problemNow = placeProblem(
      this.host.driver.state,
      this.host.driver.runtime,
      settlement,
      this.kindArmed,
      this.cursor.x,
      this.cursor.z,
    );
    this.host.view.setGhost({
      kind: this.kindArmed,
      x: this.cursor.x,
      z: this.cursor.z,
      rot: this.rotation,
      ok: this.problemNow === null,
    });
    if (before !== this.problemNow) this.host.onChange();
  }
}
