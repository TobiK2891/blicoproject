# 18. Plain CSS with design tokens

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor used plain CSS with custom properties and no framework. Its token
discipline held up unusually well: twelve tokens, ten of them themed, and a review of
its 2193-line stylesheet found no stray hex values in the shell portion — every
colour went through a token.

Two real defects were found in it, worth fixing rather than reproducing:

- `--danger` was **referenced but never defined**. A `var(--danger, #c0392b)`
  fallback masked it, so it worked and nobody noticed.
- `.music-widget` and `.music-soon` were dead rules; the component had moved to
  `.icon-button` and the CSS was never removed.

## Decision

Plain CSS with custom properties. No Tailwind, no CSS-in-JS.

- Tokens live in `styles/tokens.css`: surfaces, text, border, accent, radius, shadow,
  typography. `:root` is the light theme; `[data-theme="dark"]` overrides it.
- Theming is a `data-theme` attribute on `<html>`, set by a **synchronous inline
  script in `index.html` before any stylesheet loads**. That ordering is the whole
  point: without it a dark-theme user sees a light flash on every page load.
- The theme signal is module-global (`theme/theme.ts`), not a context provider —
  there is exactly one theme and no subtree ever wants a different one.
- `--danger` is defined, in both themes.
- `prefers-reduced-motion` disables transitions. The predecessor had no such guard.

## Consequences

- No build step for styles, no framework to upgrade, and the stylesheet is
  greppable.
- One place to change a colour.
- No compile-time check that a `var(--x)` exists — which is exactly how `--danger`
  went missing. Fallback values are therefore a smell, not a safety net: they hide
  the bug.
- Vendoring a component library later would mean reconciling two styling systems.

## Known limitations

- No focus-visible ring override, so keyboard focus uses the browser default.
- No `matchMedia` change listener, so flipping the OS theme while the app is open is
  not followed until reload.
