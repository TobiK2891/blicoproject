/**
 * The exclusivity ladder, on its own.
 *
 * This is the test worth having for the reason `SelectionPanel.test.tsx` exists: the failure mode is a click
 * doing the tool the player did NOT pick, and it produces no error anywhere. Before the ladder was data, the
 * rule lived in three places — `armZone`, `onPointerUp` and the Escape handler — and every one of them agreed
 * with the others only by having been written on the same day.
 *
 * Fakes rather than the real tools, deliberately: what is under test is the registry, and a real `Placement`
 * would drag in a camera, a driver and a WebGL view for a question about a `Map` of three entries.
 */

import { describe, expect, it } from "vitest";
import { MODAL_ORDER, ModalTools, type ModalName, type ModalTool } from "./modal";

/** A tool that remembers whether it is armed and counts how often it was put away. */
function fake(): ModalTool & { armed: boolean; cancels: number } {
  const self = {
    armed: false,
    cancels: 0,
    isActive: (): boolean => self.armed,
    cancel: (): void => {
      self.cancels++;
      self.armed = false;
    },
  };
  return self;
}

function withAll(): { tools: ModalTools; fakes: Record<ModalName, ReturnType<typeof fake>> } {
  const tools = new ModalTools();
  const fakes = {} as Record<ModalName, ReturnType<typeof fake>>;
  for (const name of MODAL_ORDER) {
    fakes[name] = fake();
    tools.register(name, fakes[name]);
  }
  return { tools, fakes };
}

describe("arming one tool puts the others away", () => {
  it("holds for every one of them, in every order", () => {
    // Every arming order, not a representative one: three tools is six sequences and the whole point is that
    // no pair of them can be armed at once however the player got there.
    for (const first of MODAL_ORDER) {
      for (const second of MODAL_ORDER) {
        const { tools, fakes } = withAll();
        fakes[first].armed = true;
        tools.claim(first);
        fakes[second].armed = true;
        tools.claim(second);
        for (const name of MODAL_ORDER) {
          expect(fakes[name].armed, `${first} then ${second}: ${name}`).toBe(name === second);
        }
      }
    }
  });

  it("does not put away the tool doing the claiming", () => {
    // The claim happens from inside the tool's own `arm`, which has already set its state — so cancelling it
    // here would disarm the very thing the player just asked for.
    const { tools, fakes } = withAll();
    fakes.brush.armed = true;
    tools.claim("brush");
    expect(fakes.brush.cancels).toBe(0);
    expect(fakes.brush.armed).toBe(true);
  });
});

describe("which tool owns the click", () => {
  it("follows MODAL_ORDER rather than the order things were registered", () => {
    // Forced into an impossible state on purpose. `claim` should make this unreachable, and the point is that
    // if it ever stops doing so, the answer is DECIDED — by the declared order — rather than left to whichever
    // block in `onPointerUp` happened to come first.
    const { tools, fakes } = withAll();
    fakes.placement.armed = true;
    fakes.brush.armed = true;
    fakes.aim.armed = true;
    expect(tools.topmost()).toBe("aim");
    fakes.aim.armed = false;
    expect(tools.topmost()).toBe("brush");
    fakes.brush.armed = false;
    expect(tools.topmost()).toBe("placement");
  });

  it("is nobody when nothing is armed", () => {
    const { tools } = withAll();
    expect(tools.topmost()).toBeNull();
    expect(tools.busy).toBe(false);
  });
});

describe("Escape backs out one rung at a time", () => {
  it("unwinds most specific first and reports when there is nothing left", () => {
    // One rung per press is what makes Escape feel like backing out rather than like a reset — a player who
    // armed an aim over a still-armed placement gets the aim back first.
    const { tools, fakes } = withAll();
    fakes.placement.armed = true;
    fakes.aim.armed = true;

    expect(tools.cancelTopmost()).toBe(true);
    expect(fakes.aim.armed).toBe(false);
    expect(fakes.placement.armed, "the placement survives the first press").toBe(true);

    expect(tools.cancelTopmost()).toBe(true);
    expect(fakes.placement.armed).toBe(false);

    // False, which is what lets the caller fall through to clearing the selection.
    expect(tools.cancelTopmost()).toBe(false);
  });
});

describe("the order itself", () => {
  it("puts the shortest-lived tool first and the longest-lived last", () => {
    // Asserted rather than left to the comment: an aim is consumed by one click, a brush owns a stroke, and a
    // placement stays armed on purpose so a row of huts can be laid out. Reordering these is a behaviour
    // change and should fail here.
    expect([...MODAL_ORDER]).toEqual(["aim", "brush", "placement"]);
  });
});
