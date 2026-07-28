# 23. The HUD is one CSS grid with named areas

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

The predecessor's in-game UI was seventeen absolutely positioned panels across 2 735
lines, with offsets like `left: 252px` computed against the width of a neighbour. Two
things followed. Moving one panel meant re-deriving the arithmetic for the panels
beside it; and because each panel was a solid rectangle over the canvas, the world
under it was not clickable, so the layout quietly stole map area.

## Decision

One grid, nine named areas, and **`pointer-events: none` on the grid with `auto` on its
children**.

```
"top-left    top-center    top-right"
"mid-left    mid-center    mid-right"
"bottom-left bottom-center bottom-right"
```

That one property is the whole decision. The world stays clickable *through* the
layout, so a panel costs its own footprint and nothing more, and no panel's position
depends on any other panel's size.

Rules that fall out of it, and are stated in the file header so they survive:

- A panel claims a `grid-area` and **never** uses `position: absolute` inside `.hud`.
- Two panels in one cell go in a flex column (`.hud-top-stack`, `.hud-bottom-stack`).
  Two children with the same `grid-area` overlap — the grid stacks them on top of each
  other, it does not lay them out.
- **Full-screen overlays are siblings of `.hud`, not children.** An overlay inside the
  grid would inherit `pointer-events: none` and let a player issue orders through a
  pause screen while the simulation silently refused them — which reads as a frozen
  game rather than a paused one.
- `mid-left` and `mid-right` are empty and reserved for a command card and a build
  palette. Naming them now means adding them later touches CSS.

Thirteen small components instead of one file. The look reuses the editor's design
tokens, so a themed skin stays a pure-CSS change and styling never blocks function.

**The minimap runs at two rates, and that split is deliberate.** Terrain, fog and unit
dots composite into an offscreen canvas at **10 Hz**, gated on the fog revision and a
unit fingerprint, so a static scene costs nothing and a collapsed panel costs nothing
at all (the object is dropped, not merely not drawn). The view-frustum outline is drawn
**every frame** over a `drawImage` of that canvas: an outline lagging 100 ms behind a
camera pan feels broken, while 10 Hz dots are entirely fine.

Its fog layer is `FogMask.minimapPixels`, filled in the same loop as the shader's mask
texture. One pass, two write targets — so there is **no code path** by which the panel
could reveal ground the 3-D view conceals. That single choice closes the whole class of
"the minimap leaks what the fog hides".

## Consequences

- The layout is declarative and one property makes it non-blocking. There is no
  positioning arithmetic anywhere in the match UI.
- The predecessor had no minimap at all — verified, zero matches for minimap/radar in
  its repo — no edge scrolling and no camera jump. Finding your own units meant zooming
  all the way out. All three are here, and `maxDistance` is capped at
  `min(extent × 0.55, 4000)` precisely because the minimap replaces zoom-out-to-search.
- `minimapCoords.ts` holds the mapping in exactly one place, north-up with **+z
  downward** to match `createEditCamera`'s `cam.up.set(0, 0, -1)`. A round-trip test to
  half a pixel guards the mirror error, which is the bug that survives for months
  because each half looks plausible alone.

## Known limitations

- ~~`.ed-chip` / `.ed-primary` / `.ed-ghost` are generic buttons living in an
  editor-named file, and the HUD duplicates three rules rather than extracting them.
  The clean fix is `styles/controls.css` with `.ui-*` names — deferred because it means
  touching `MapEditor.tsx`, which is already 670 lines and over the no-god-files rule,
  and that invites unbounded scope. Best done together with splitting that file.~~

  **Resolved.** `styles/controls.css` exists and `MapEditor.tsx` was not touched: the base rule
  is a SELECTOR LIST including `.ed-chip` and friends, so the editor's markup needed no change and
  the scope this limitation feared never opened. The premise — that extracting the kit meant
  editing the god file — was simply wrong. Latched state moved to `[aria-pressed="true"]` at the
  same time, collapsing four bespoke modifier classes, one of them declared twice.
- ADR 0019 makes UI text globally non-selectable; chat, the event log and the desync
  checksum opt back in with `.selectable`. Those are exactly the "things a user wants to
  copy" exceptions.
- Frame time is not measurable in a non-compositing window (see `ARCHITECTURE.md`), so
  the HUD reports the measured **tick interval** against the nominal 50 ms and no fps
  figure. An fps number here would be fiction.
