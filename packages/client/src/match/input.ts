import type { PerspectiveCamera } from "three";
import type { MapControls } from "three/addons/controls/MapControls.js";
import { sampleHeight, type Heightfield, type Unit } from "@blico/shared";
import type { CameraDrive } from "../render/core/cameraDrive";
import { screenToGround } from "../render/core/coords";
import { pickAtScreen, pickInRect, type PickTarget } from "../render/core/pick";
import { SETTLER_VISUAL_HEIGHT } from "../render/units/unitLayer";
import type { MatchView } from "../render/MatchView";
import type { LocalMatch } from "./localMatch";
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
  match: LocalMatch;
  view: MatchView;
  selection: Selection;
  field: Heightfield;
  /** The slot this client controls. */
  localSlot: number;
  /** Called whenever the selection or what it is doing may have changed. */
  onSelectionChange: () => void;
  /** Current marquee rectangle, or null. Drives the DOM overlay. */
  onMarquee: (rect: Rect | null) => void;
}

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
  const { dom, camera, controls, drive, match, view, selection, field, localSlot } = opts;

  const ownUnits = (): Unit[] => match.state.units.filter((u) => u.owner === localSlot);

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
      const y = at?.y ?? sampleHeight(field, x, z);
      // Aim at mid-body, not at the feet: a unit on a slope has its feet partly buried and
      // clicking its silhouette has to work.
      out.push({ id: unit.id, x, y: y + SETTLER_VISUAL_HEIGHT * 0.5, z });
    }
    return out;
  };

  const issueMove = (clientX: number, clientY: number, queue: boolean) => {
    if (selection.size === 0) return;
    const ground = screenToGround(clientX, clientY, dom, camera, field);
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
      if (e.code === "Escape") {
        selection.clear();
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
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    const rect = dom.getBoundingClientRect();
    drive.setPointer(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height, true);
    if (dragFrom && dragButton === 0) {
      const box = rectFrom(dragFrom.x, dragFrom.y, e.clientX, e.clientY);
      opts.onMarquee(rectSpan(box) >= MARQUEE_MIN_PX ? box : null);
    }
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
    const picked = pickAtScreen(e.clientX, e.clientY, dom, camera, pickTargets(), field);
    const owned = picked !== null && ownUnits().some((u) => u.id === picked);
    if (picked !== null && owned) {
      if (e.shiftKey) selection.toggle([picked]);
      else selection.set([picked]);
    } else if (!e.shiftKey) {
      selection.clear();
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
