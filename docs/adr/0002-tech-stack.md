# 2. Tech stack

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Blico 2 is a browser-based real-time strategy game with a 3D map view, a map
editor, and (later) deterministic-lockstep multiplayer. The predecessor's stack
worked well in practice and its rough edges are known, which makes carrying it
forward the low-risk choice.

## Decision

| Concern | Choice |
| --- | --- |
| Language | TypeScript, `strict` + `noUncheckedIndexedAccess` |
| UI | Solid.js + `@solidjs/router` |
| Build | Vite |
| 3D | three.js **pinned to r184**, `@types/three` pinned to `0.184.x` |
| i18n | `@solid-primitives/i18n` (English + German) |
| Styling | Plain CSS with custom properties (see ADR 0015) |
| Validation | Zod, at every trust boundary |
| Monorepo | pnpm workspaces (see ADR 0003) |
| Tests | Vitest |
| Quality | ESLint 9 flat config + `eslint-plugin-solid`, Prettier |

Two pins are deliberate and load-bearing:

- **three r184 exactly.** The water and terrain materials extend
  `MeshStandardMaterial` through `onBeforeCompile`, which depends on the names of
  three's internal shader chunks (`begin_vertex`, `color_fragment`). A minor
  three upgrade can rename a chunk and silently produce an unlit surface. A
  shader compile smoke test guards this.
- **`@types/three` at `0.184.x`.** three r184 does not ship `.d.ts` files that
  TypeScript resolves under `moduleResolution: "bundler"`. The predecessor's
  ADR 0013 recorded this after assuming the opposite.

`noUncheckedIndexedAccess` is on despite the cost that typed-array reads in hot
loops then need `!`. The terrain core is full of raw index arithmetic over
`Float32Array`, which is exactly where an off-by-one is most expensive to find.

## Consequences

- The client bundle carries three.js (~200 KB gzipped). Acceptable for a 3D game.
- Solid's fine-grained reactivity suits an imperative three.js scene: effects
  drive selective rebuilds instead of a virtual-DOM diff.
- Both locale dictionaries ship in the main bundle. Fine at the current key count;
  worth splitting if the dictionaries grow past a few hundred keys.
- Pinning three means upgrades are a deliberate, tested step rather than a
  `pnpm update`.

## Known limitations

- No renderer-agnostic abstraction over three. The predecessor swapped PixiJS for
  three in one bounded change because the data model was renderer-free; the same
  property is preserved here (`@blico/shared` has no rendering dependency), so an
  abstraction layer would be cost without benefit.
