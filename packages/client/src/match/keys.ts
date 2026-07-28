import type { CameraDrive } from "../render/core/cameraDrive";
import type { MatchDriver } from "./driver";
import type { Placement } from "./placement";
import type { ModalTools } from "./modal";
import type { Selection } from "./selection";
import type { Unit } from "@blico/shared";

/**
 * Every key a match binds, in one place.
 *
 * Split out of `input.ts`, which passed the no-god-files rule when the aim mode arrived. The seam is a
 * natural one — this file is discrete decisions keyed to codes, that one is continuous pointer state — and it
 * makes the Escape ladder visible on its own rather than buried two hundred lines into a pointer handler.
 *
 * Deps rather than closures over a big `attachMatchInput` scope, so the handler can be read without reading
 * the pointer code and so a test could drive it. `typing` is passed in for the same reason: it is a DOM
 * question, and it is the one thing here that must be asked fresh on every event.
 */
export interface KeyDeps {
  drive: CameraDrive;
  match: MatchDriver;
  selection: Selection;
  placement: Placement;
  tools: ModalTools;
  localSlot: number;
  /** True when a text field has focus, so WASD types instead of driving the camera. */
  typing: () => boolean;
  ownUnits: () => Unit[];
  /** Centre the camera on the selection, or on everything owned if nothing is selected. */
  focusOnOwn: () => void;
  onSelectionChange: () => void;
  onBuildingPicked: (id: number | null) => void;
  /** The brush's own controls, which own the bracket keys while it is armed. */
  zone: { kind: () => number | null; resize: (delta: number) => void };
}

export function createKeyHandler(deps: KeyDeps): (e: KeyboardEvent) => void {
  const { drive, match, selection, placement, localSlot } = deps;
  const typing = deps.typing;
  const ownUnits = deps.ownUnits;
  const focusOnOwn = deps.focusOnOwn;
  const opts = deps;
  return (e: KeyboardEvent) => {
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
        // Escape backs out of the most specific armed tool first, then the selection. The ORDER lives in
        // `MODAL_ORDER` rather than here, so this and `onPointerUp` cannot disagree about which tool owns
        // the click — which they could when both spelled the order out by hand.
        if (opts.tools.cancelTopmost()) return;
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
}
