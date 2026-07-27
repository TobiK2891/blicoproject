import type { PerspectiveCamera } from "three";
import type { MapControls } from "three/addons/controls/MapControls.js";
import { radiusOf, sampleHeight, SETTLER_RADIUS, zoneCellSizeOf, type Unit } from "@blico/shared";
import type { CameraDrive } from "../render/core/cameraDrive";
import { screenToGround } from "../render/core/coords";
import { pickAtScreen, pickInRect, type PickTarget } from "../render/core/pick";
import { CHARACTER_HEIGHT_M } from "../render/units/catalogue";
import type { MatchView } from "../render/MatchView";
import type { MatchDriver } from "./driver";
import type { Placement } from "./placement";
import type { ZoneBrush } from "./zoneBrush";
import {
  CLICK_TOL_PX,
  MARQUEE_MIN_PX,
  rectFrom,
  rectSpan,
  type Rect,
  type Selection,
} from "./selection";

/**
 * All pointer and keyboard handling for a match.
 *
 * Split out of the canvas component so that component keeps only the lifecycle — building
 * the scene, driving one animation frame, tearing everything down. Input is the larger and
 * more rule-laden half, and mixing the two put the file past the four-hundred-line limit
 * (CLAUDE.md invariant 7).
 *
 * ## The mouse map, and why it differs from the editor's
 *
 * LEFT selects and drags a marquee, RIGHT issues orders, MIDDLE rotates. The editor binds
 * LEFT to the brush and RIGHT to panning, so the two schemes disagree deliberately — the
 * `F1` sheet exists to make that discoverable. The predecessor bound RIGHT to panning and
 * then had to tell an order from a pan by distance travelled on every right-click, which
 * loses the order whenever a hand shakes.
 */

export interface MatchInputOpts {
  dom: HTMLElement;
  camera: PerspectiveCamera;
  controls: MapControls;
  drive: CameraDrive;
  match: MatchDriver;
  view: MatchView;
  selection: Selection;
  /** The slot this client controls. */
  localSlot: number;
  /** Called whenever the selection or what it is doing may have changed. */
  onSelectionChange: () => void;
  /** Current marquee rectangle, or null. Drives the DOM overlay. */
  onMarquee: (rect: Rect | null) => void;
  /** Build mode. While a kind is armed, LEFT places instead of selecting. */
  placement: Placement;
  /** A building was clicked, or the selection was cleared. */
  onBuildingPicked: (id: number | null) => void;
  /**
   * Zone mode: the brush, and the state that says whether it is armed.
   *
   * A third claimant on the left button, after selection and placement, so the three are resolved in
   * one place — `onPointerUp` — rather than each guessing whether the others are active.
   */
  zone: {
    brush: ZoneBrush;
    /** Armed kind, or null when the tool is off. */
    kind: () => number | null;
    /** Brush radius in cells. */
    radius: () => number;
    /**
     * Called with true while shift is held.
     *
     * Reports the KEY, not the resulting mode: the caller latches a rubber of its own and shift
     * inverts it, so deciding here what the stroke will do would put the same rule in two places.
     */
    setShiftErase: (down: boolean) => void;
    /** Stroke finished — send it. */
    commit: () => void;
    /** Put the tool away. */
    disarm: () => void;
    /** Step the radius. */
    resize: (delta: number) => void;
  };
}

/**
 * Metres above the ground to aim a building's pick point.
 *
 * Mid-height for the smallest class, so a click on a hut's wall lands on it. Buildings are 4–12 m and
 * the projected circle does most of the work, so one value covers every kind.
 */
const BUILDING_AIM_LIFT = 2;

/** True when a text field has focus, so WASD types instead of driving the camera. */
function typing(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || (el as HTMLElement).isContentEditable;
}

/**
 * Attach every listener. Returns the detach function; the caller must call it in
 * `onCleanup`, or a route change leaves handlers driving a disposed scene.
 */
export function attachMatchInput(opts: MatchInputOpts): () => void {
  const { dom, camera, controls, drive, match, view, selection, localSlot } = opts;
  /**
   * The heights the terrain is DRAWN from, read fresh every time.
   *
   * Not captured once: levelling a build pad replaces the heightfield object, so a reference taken at
   * attach time would go stale the moment the first settlement was founded — and every raycast after
   * that would test the bake instead of the ground on screen.
   */
  const field = () => view.terrain.field;
  const placement = opts.placement;

  const ownUnits = (): Unit[] => match.state.units.filter((u) => u.owner === localSlot);

  /**
   * Buildings as pick targets, by their own radius.
   *
   * A separate pass from units rather than one merged list, because the two id spaces are separate
   * and a merged list would need tagging. Units win a tie: a party standing in front of its own Camp
   * is what the player means to click, and it is the thing that can be ordered.
   */
  const buildingTargets = (): PickTarget[] =>
    match.state.buildings.map((building) => ({
      id: building.id,
      x: building.x,
      y: view.groundHeight(building.x, building.z) + BUILDING_AIM_LIFT,
      z: building.z,
      radius: radiusOf(building.kind),
    }));

  /**
   * Pick targets from the RENDERED positions, so a click agrees with the picture rather
   * than with a simulation state the player has not been shown yet. Falls back to the sim
   * position on the first frame, before the render loop has interpolated anything.
   */
  const pickTargets = (): PickTarget[] => {
    const out: PickTarget[] = [];
    for (const unit of match.state.units) {
      const at = view.unitPositions.get(unit.id);
      const x = at?.x ?? unit.x;
      const z = at?.z ?? unit.z;
      const y = at?.y ?? sampleHeight(field(), x, z);
      // Aim at mid-body, not at the feet: a unit on a slope has its feet partly buried and
      // clicking its silhouette has to work. At true metric scale that is 0.8 m rather than the
      // 3.5 m the old oversized placeholder needed.
      //
      // `radius` is what makes the party clickable at all. A settler party is fifteen figures
      // spread across its footprint, so zoomed in it covers well over a hundred screen pixels;
      // without this the only clickable part was the middle of the crowd and clicking a settler
      // at its edge selected nothing.
      out.push({ id: unit.id, x, y: y + CHARACTER_HEIGHT_M * 0.5, z, radius: SETTLER_RADIUS });
    }
    return out;
  };

  const issueMove = (clientX: number, clientY: number, queue: boolean) => {
    if (selection.size === 0) return;
    const ground = screenToGround(clientX, clientY, dom, camera, field());
    if (!ground) return;
    // No client-side reachability pre-check here. It would be O(1) via `pathGrid.region`,
    // but running it on ground the player has not explored would leak knowledge they do not
    // have. The simulation answers instead and returns a route that walks as far as it can.
    // Once fog exists this pre-check returns — for EXPLORED ground only.
    match.submit({
      type: "moveUnits",
      owner: localSlot,
      unitIds: selection.list(),
      x: ground.x,
      z: ground.z,
      queue,
    });
  };

  const focusOnOwn = () => {
    const chosen = ownUnits().filter((u) => selection.size === 0 || selection.has(u.id));
    if (chosen.length === 0) return;
    let sx = 0;
    let sz = 0;
    for (const u of chosen) {
      sx += u.x;
      sz += u.z;
    }
    drive.focusOn(sx / chosen.length, sz / chosen.length, camera, controls);
  };

  let dragFrom: { x: number; y: number } | null = null;
  let dragButton = -1;

  const onKey = (e: KeyboardEvent) => {
    if (typing()) return;
    if (e.type === "keydown") {
      if (e.code === "Home") {
        drive.resetAzimuth();
        return;
      }
      if (e.code === "Space") {
        focusOnOwn();
        e.preventDefault();
        return;
      }
      if (e.code === "KeyA" && (e.ctrlKey || e.metaKey)) {
        selection.set(ownUnits().map((u) => u.id));
        opts.onSelectionChange();
        e.preventDefault();
        return;
      }
      // Q and E turn the armed building. Handled before anything else, because while placing they
      // must not fall through to whatever else those keys might do later.
      if (placement.active && (e.code === "KeyQ" || e.code === "KeyE")) {
        placement.turn(e.code === "KeyE" ? 1 : -1);
        return;
      }
      // The brush's size, while it is armed. Bracket keys because they are what every paint program
      // uses for a brush, and because nothing else in the match wants them.
      if (opts.zone.kind() !== null && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        opts.zone.resize(e.code === "BracketRight" ? 1 : -1);
        return;
      }
      if (e.code === "Escape") {
        // Escape backs out of the most specific thing first: the brush, then build mode, then the
        // selection. One key, three depths, and never two at once.
        if (opts.zone.kind() !== null) {
          opts.zone.brush.cancel();
          opts.zone.disarm();
          view.setZonePreview([]);
          return;
        }
        if (placement.active) {
          placement.cancel();
          return;
        }
        selection.clear();
        opts.onBuildingPicked(null);
        opts.onSelectionChange();
        return;
      }
      if (e.code === "KeyB") {
        // Found a settlement with the lowest-id selected unit. Whether it is ALLOWED — standing
        // still, clear of other settlements, on suitable ground — is the simulation's decision,
        // and duplicating those rules here would be two answers that could disagree.
        const own = ownUnits().filter((u) => selection.has(u.id));
        if (own.length > 0) {
          match.submit({ type: "foundSettlement", owner: localSlot, unitId: own[0]!.id });
        }
        return;
      }
      if (e.code === "KeyP") {
        // One key toggles, because the two commands are mutually exclusive by definition.
        // Whether it is ALLOWED is the simulation's decision — the cooldown and the
        // free-resume window live there, and duplicating them here would be two rules that
        // could disagree.
        match.submit(
          match.state.pause
            ? { type: "resumeMatch", owner: localSlot }
            : { type: "pauseMatch", owner: localSlot },
        );
        return;
      }
    }
    drive.setKey(e.code, e.type === "keydown");
  };

  const onPointerDown = (e: PointerEvent) => {
    drive.setPointerDown(true);
    drive.cancelAzimuthReset();
    if (e.button === 0 || e.button === 2) {
      dragFrom = { x: e.clientX, y: e.clientY };
      dragButton = e.button;
      dom.setPointerCapture(e.pointerId);
      // Start the stroke on the way DOWN and paint the first cell immediately, so a single click
      // paints rather than needing a wiggle to register.
      if (e.button === 0 && opts.zone.kind() !== null) {
        opts.zone.setShiftErase(e.shiftKey);
        opts.zone.brush.begin();
        paintAt(e.clientX, e.clientY);
      }
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const rect = dom.getBoundingClientRect();
    drive.setPointer(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, true);
    if (placement.active) placement.aim(e.clientX, e.clientY);

    if (opts.zone.kind() !== null) {
      opts.zone.setShiftErase(e.shiftKey);
      // Painting continues on every move while the button is down, so a drag lays a continuous band
      // rather than dotting the cells the events happened to land on.
      if (opts.zone.brush.painting) paintAt(e.clientX, e.clientY);
      // The cursor, painting or not. Shown while merely hovering too, because that is the only way to
      // learn how wide the brush is before committing a stroke with it.
      previewAt(e.clientX, e.clientY);
      // No marquee while the brush owns the button: the two would draw over each other.
      return;
    }

    if (dragFrom && dragButton === 0) {
      const box = rectFrom(dragFrom.x, dragFrom.y, e.clientX, e.clientY);
      opts.onMarquee(rectSpan(box) >= MARQUEE_MIN_PX ? box : null);
    }
  };

  /** Show what the stroke would take if it ended here. */
  const previewAt = (clientX: number, clientY: number): void => {
    const cell = cellUnder(clientX, clientY);
    if (!cell) {
      view.setZonePreview([]);
      return;
    }
    view.setZonePreview(opts.zone.brush.preview(cell.i, cell.j, opts.zone.radius()));
  };

  /** The zone cell under the cursor, or null when the pointer is off the ground. */
  const cellUnder = (clientX: number, clientY: number): { i: number; j: number } | null => {
    const ground = screenToGround(clientX, clientY, dom, camera, field());
    if (!ground) return null;
    // ZONE cells (8 m), which is the grid a zone's cells are indexed in. Reading them on the nav grid
    // would paint at half resolution and put every stroke at half its intended distance from the cursor.
    //
    // FLOOR, not round. Cell `k` occupies `[k·step, (k+1)·step)` — that is what `zoneCellAt` buckets
    // trees by and what the overlay draws — so the cell CONTAINING the cursor is `floor(x/step)`.
    // Rounding named the nearest cell BOUNDARY instead, which put the cursor and everything it painted
    // half a cell (4 m) up and to the right of the pointer.
    const step = zoneCellSizeOf(match.runtime.ctx.cellSize);
    return { i: Math.floor(ground.x / step), j: Math.floor(ground.z / step) };
  };

  /** Project the cursor onto the ground and add its disc of cells to the stroke. */
  const paintAt = (clientX: number, clientY: number): void => {
    const cell = cellUnder(clientX, clientY);
    if (!cell) return;
    opts.zone.brush.paint(cell.i, cell.j, opts.zone.radius());
  };

  const onPointerUp = (e: PointerEvent) => {
    drive.setPointerDown(false);
    const from = dragFrom;
    const button = dragButton;
    dragFrom = null;
    dragButton = -1;
    opts.onMarquee(null);
    if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
    if (!from) return;

    const travelled = Math.max(Math.abs(e.clientX - from.x), Math.abs(e.clientY - from.y));

    // Zone mode owns both buttons the same way build mode does, and is checked FIRST because arming a
    // brush disarms a placement — so if both looked active, the brush is the one the player last asked
    // for. LEFT ends the stroke and sends it; RIGHT puts the tool away.
    if (opts.zone.kind() !== null) {
      if (button === 2) {
        opts.zone.brush.cancel();
        opts.zone.disarm();
        view.setZonePreview([]);
      } else {
        opts.zone.commit();
        // Re-shown at the release point, so the cursor survives the stroke it just finished.
        previewAt(e.clientX, e.clientY);
      }
      return;
    }

    // Build mode owns both buttons: LEFT puts the building down, RIGHT disarms. Disarming on RIGHT is
    // the RTS convention and it matters here — without it the only way out would be Escape, and a
    // player who armed a kind by accident would issue a move order trying to get rid of it.
    if (placement.active) {
      if (button === 2) placement.cancel();
      else if (travelled <= CLICK_TOL_PX) {
        // Aim at the CLICK, not at wherever the last `pointermove` left the ghost. Two reasons, and
        // the second is the one that matters: a building belongs where the player clicked, and a
        // click that never had a preceding move over the canvas — arming from the menu and clicking
        // straight through, a touch tap, a pointer that entered over a HUD panel — would otherwise
        // have no aim point at all and silently do nothing.
        placement.aim(e.clientX, e.clientY);
        placement.place();
      }
      return;
    }

    if (button === 2) {
      // A right-DRAG is still an order: RIGHT is not bound to panning, so there is no
      // gesture to disambiguate from, and a shaky click must not be silently lost.
      issueMove(e.clientX, e.clientY, e.shiftKey);
      return;
    }

    if (travelled >= MARQUEE_MIN_PX) {
      const box = rectFrom(from.x, from.y, e.clientX, e.clientY);
      // Own units only. A marquee that grabbed an opponent's unit would let a player try to
      // order it, and filtering once here beats a rule repeated at every command site.
      const owned = new Set(ownUnits().map((u) => u.id));
      const hit = pickInRect(box, dom, camera, pickTargets()).filter((id) => owned.has(id));
      if (e.shiftKey) selection.toggle(hit);
      else selection.set(hit);
      opts.onSelectionChange();
      return;
    }

    if (travelled > CLICK_TOL_PX) return;
    const picked = pickAtScreen(e.clientX, e.clientY, dom, camera, pickTargets(), field());
    const owned = picked !== null && ownUnits().some((u) => u.id === picked);
    if (picked !== null && owned) {
      if (e.shiftKey) selection.toggle([picked]);
      else selection.set([picked]);
      // A unit and a building are different selections, and only one can be shown.
      opts.onBuildingPicked(null);
      opts.onSelectionChange();
      return;
    }

    // No unit there. A building, then — checked second so a party in front of its own Camp is the
    // thing that gets selected, since it is the thing that can be ordered.
    const building = pickAtScreen(e.clientX, e.clientY, dom, camera, buildingTargets(), field());
    if (building !== null) {
      selection.clear();
      opts.onBuildingPicked(building);
      opts.onSelectionChange();
      return;
    }
    if (!e.shiftKey) {
      selection.clear();
      opts.onBuildingPicked(null);
    }
    opts.onSelectionChange();
  };

  const onContextMenu = (e: Event) => e.preventDefault();
  const onPointerLeave = () => drive.clearPointer();
  const onWheel = () => drive.cancelAzimuthReset();
  const onBlur = () => drive.setWindowFocused(false);
  const onFocus = () => drive.setWindowFocused(true);

  window.addEventListener("keydown", onKey);
  window.addEventListener("keyup", onKey);
  window.addEventListener("blur", onBlur);
  window.addEventListener("focus", onFocus);
  dom.addEventListener("pointermove", onPointerMove);
  dom.addEventListener("pointerleave", onPointerLeave);
  dom.addEventListener("pointerdown", onPointerDown);
  dom.addEventListener("pointerup", onPointerUp);
  dom.addEventListener("pointercancel", onPointerUp);
  dom.addEventListener("contextmenu", onContextMenu);
  dom.addEventListener("wheel", onWheel, { passive: true });

  return () => {
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("keyup", onKey);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("focus", onFocus);
    dom.removeEventListener("pointermove", onPointerMove);
    dom.removeEventListener("pointerleave", onPointerLeave);
    dom.removeEventListener("pointerdown", onPointerDown);
    dom.removeEventListener("pointerup", onPointerUp);
    dom.removeEventListener("pointercancel", onPointerUp);
    dom.removeEventListener("contextmenu", onContextMenu);
    dom.removeEventListener("wheel", onWheel);
  };
}
