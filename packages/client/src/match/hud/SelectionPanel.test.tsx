/**
 * The selection panel's buttons must reach the LIVE match, not a stub.
 *
 * This exists because of a defect that produced no error anywhere and cost a while to find. The
 * canvas built its `HudActions` as a `let` full of no-ops and reassigned it once the driver existed —
 * but `actions={actions}` is a bare identifier, and Solid's compiler only wraps a JSX attribute in a
 * getter when the expression looks reactive. So the object was read once, at markup creation, and
 * every component kept the stubs for the whole match. "Found settlement", "centre camera" and both
 * pause buttons silently did nothing; the simulation never even saw a command to refuse.
 *
 * The fix is that the object handed to the markup has a FIXED identity and delegates through a
 * mutable target. What is tested here is that property — a click has to land on whatever is live at
 * the moment of the click, not on what was live when the markup was built.
 */

import { render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../../i18n";
import { createHudModel, type HudActions } from "./model";
import { SelectionPanel } from "./SelectionPanel";

/** The delegating shape `MatchCanvas` uses: stable identity, mutable target. */
function delegating(): { actions: HudActions; setLive: (next: HudActions) => void } {
  let live: HudActions | null = null;
  return {
    setLive: (next) => {
      live = next;
    },
    actions: {
      foundSettlement: () => live?.foundSettlement(),
      centreCamera: () => live?.centreCamera(),
      pause: () => live?.pause(),
      resume: () => live?.resume(),
      leave: () => live?.leave(),
      arm: (kind) => live?.arm(kind),
      upgradeCentre: () => live?.upgradeCentre(),
      cancelBuilding: (id) => live?.cancelBuilding(id),
      demolishBuilding: (id) => live?.demolishBuilding(id),
      armZone: (kind) => live?.armZone(kind),
      toggleErase: () => live?.toggleErase(),
      setBrushMode: (mode) => live?.setBrushMode(mode),
      brushBy: (delta) => live?.brushBy(delta),
      setJob: (f, j, z, tgt) => live?.setJob(f, j, z, tgt),
      clearZone: (id) => live?.clearZone(id),
      buyFamily: () => live?.buyFamily(),
      buySettlers: () => live?.buySettlers(),
      buyExplorer: () => live?.buyExplorer(),
      armAim: (familyId, kind) => live?.armAim(familyId, kind),
      chooseAim: (zoneId, job) => live?.chooseAim(zoneId, job),
      showFamilyHome: (familyId) => live?.showFamilyHome(familyId),
    },
  };
}

function noop(): HudActions {
  return {
    foundSettlement: () => {},
    centreCamera: () => {},
    pause: () => {},
    resume: () => {},
    leave: () => {},
    arm: () => {},
    upgradeCentre: () => {},
    cancelBuilding: () => {},
    demolishBuilding: () => {},
    armZone: () => {},
    toggleErase: () => {},
    setBrushMode: () => {},
    brushBy: () => {},
    setJob: () => {},
    clearZone: () => {},
    buyFamily: () => {},
    buySettlers: () => {},
    buyExplorer: () => {},
    armAim: () => {},
    chooseAim: () => {},
    showFamilyHome: () => {},
  };
}

describe("the selection panel", () => {
  it("says nothing is selected when nothing is", () => {
    const model = createHudModel();
    render(() => (
      <I18nProvider>
        <SelectionPanel model={model} actions={noop()} />
      </I18nProvider>
    ));
    expect(document.querySelectorAll(".hud-selection button")).toHaveLength(0);
  });

  it("reaches an implementation installed AFTER the markup was built", () => {
    // THE regression. The panel is rendered while the match is still loading — exactly as it is in
    // a real session, where the driver does not exist until a map has been downloaded and analysed.
    const model = createHudModel();
    const { actions, setLive } = delegating();
    render(() => (
      <I18nProvider>
        <SelectionPanel model={model} actions={actions} />
      </I18nProvider>
    ));
    model.setSelectedCount(1);
    model.setSelectedParties(1);

    let founded = 0;
    let centred = 0;
    setLive({ ...noop(), foundSettlement: () => founded++, centreCamera: () => centred++ });

    screen.getByRole("button", { name: /gr(ü|u)nden|found/i }).click();
    screen.getByRole("button", { name: /zentrieren|centre|center/i }).click();
    expect(founded).toBe(1);
    expect(centred).toBe(1);
  });

  it("follows a later swap of the implementation", () => {
    // A resync or a rejoin replaces the driver mid-match, so the target changes more than once.
    const model = createHudModel();
    const { actions, setLive } = delegating();
    render(() => (
      <I18nProvider>
        <SelectionPanel model={model} actions={actions} />
      </I18nProvider>
    ));
    model.setSelectedCount(1);
    model.setSelectedParties(1);

    let first = 0;
    let second = 0;
    setLive({ ...noop(), foundSettlement: () => first++ });
    screen.getByRole("button", { name: /gr(ü|u)nden|found/i }).click();
    setLive({ ...noop(), foundSettlement: () => second++ });
    screen.getByRole("button", { name: /gr(ü|u)nden|found/i }).click();
    expect(first).toBe(1);
    expect(second).toBe(1);
  });

  it("withholds founding from an explorer", () => {
    // Not a mirrored rule but a structural one: an explorer cannot found ANYWHERE, so an enabled button
    // would be a control whose every use comes back refused. The simulation refuses it on the same
    // `UnitKind`, which is what keeps the two from drifting.
    const model = createHudModel();
    render(() => (
      <I18nProvider>
        <SelectionPanel model={model} actions={noop()} />
      </I18nProvider>
    ));
    model.setSelectedCount(1);
    model.setSelectedExplorers(1);
    const found = screen.getByRole("button", { name: /gr(ü|u)nden|found/i });
    expect((found as HTMLButtonElement).disabled).toBe(true);
    // And the panel names it as an explorer rather than as a settler group, so the disabled button
    // has a visible reason beside it.
    expect(document.querySelector(".hud-selection")!.textContent).toMatch(/Kundschafter|explorer/i);
  });

  it("disables founding while the selection is walking", () => {
    // The site must be unambiguous: by the time a command applies, a walking party has moved, so the
    // player would not get the spot they asked for. The simulation refuses it too — this only keeps
    // the button from inviting a refusal.
    const model = createHudModel();
    render(() => (
      <I18nProvider>
        <SelectionPanel model={model} actions={noop()} />
      </I18nProvider>
    ));
    model.setSelectedCount(1);
    model.setSelectedParties(1);
    model.setOrder("moving");
    const button = screen.getByRole("button", { name: /gr(ü|u)nden|found/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
