import { render, screen } from "@solidjs/testing-library";
import { describe, it, expect } from "vitest";
import { MenuButton } from "./MenuButton";

describe("MenuButton", () => {
  it("renders the title and subtitle", () => {
    render(() => (
      <MenuButton title="Map Creator" subtitle="Generate a landscape" onClick={() => {}} />
    ));
    expect(screen.getByText("Map Creator")).toBeTruthy();
    expect(screen.getByText("Generate a landscape")).toBeTruthy();
  });

  it("omits the subtitle element when none is given", () => {
    render(() => <MenuButton title="Play" onClick={() => {}} />);
    expect(document.querySelector(".menu-button-subtitle")).toBeNull();
  });

  it("invokes onClick when pressed", () => {
    let clicked = false;
    render(() => <MenuButton title="Play" onClick={() => (clicked = true)} />);
    screen.getByRole("button", { name: /play/i }).click();
    expect(clicked).toBe(true);
  });

  it("does not invoke onClick while disabled", () => {
    let clicked = false;
    render(() => <MenuButton title="Later" disabled onClick={() => (clicked = true)} />);
    screen.getByRole("button", { name: /later/i }).click();
    expect(clicked).toBe(false);
  });
});
