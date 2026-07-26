# Blico 2 — working rules

A browser RTS with procedurally generated, eroded landscapes. Rebuild of
`../Blico`, whose engine was a Catan-like island economy; only the content-agnostic
parts carried over.

Architecture and reasoning: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
Decisions: [`docs/adr/`](docs/adr/README.md) — **read the index before proposing an
architectural change**; it is probably already decided there.

## Commands

```bash
pnpm dev          # client on http://localhost:5273
pnpm test         # Vitest, all packages
pnpm typecheck    # tsc -b + client noEmit
pnpm lint         # ESLint, must be clean (0 warnings)
pnpm format       # Prettier
```

## Invariants — do not break these

1. **`@blico/shared` is pure.** No DOM, no three.js, no network, no clock. No
   `Date.now()`, no `Math.random()`. Dependencies point inward only: `client` and
   `server` may import `shared`; `shared` imports neither. (ADR 0003)
2. **Elevation comes only from the heightfield.** `sampleHeight` plus
   `heightWithPads` is the single source. The renderer may add detail as normals and
   colour, **never as displacement** — displaced geometry the simulation cannot see
   makes buildings float. (ADR 0009)
3. **Sea level is y = 0.** Everywhere. `h > 0` means land. (ADR 0009)
4. **Simulation maths is restricted** to `+ - * /`, `Math.sqrt`, comparisons and
   integer arithmetic. No `Math.hypot` (not bit-specified — unlike `sqrt`), no trig,
   no `Math.pow`, no `Math.random`, no `Date`. This applies to per-tick code AND to
   anything re-derived from a bake (hydrology, biomes, scatter, nav), because each
   peer runs those independently. The *generator* is exempt. (ADR 0004)
5. **Nothing derivable is stored.** Rivers, lakes, biomes, trees and the navmesh are
   functions of the bake. Hand edits live in the sparse override layer. Storing a
   scatter result is what cost the predecessor 5.44 MB per map. (ADR 0005, 0015)
6. **Water is never carved into the terrain.** Otherwise hydrology stops being a
   pure function of the bake and two peers derive different rivers. (ADR 0014)
7. **No god files.** Past ~400 lines, split. One concern per module.
8. **Bump the right version.** `TRANSPORT_VERSION` / `SIM_VERSION` /
   `MAP_FORMAT_VERSION` are separate on purpose. (ADR 0012)
9. **three.js stays pinned at r184.** The water and terrain materials patch its
   internal shader chunks by name. (ADR 0002)

## Conventions

- TypeScript strict with `noUncheckedIndexedAccess`. Typed-array reads in hot loops
  therefore need `!` — that is expected, not a smell.
- Zod at every trust boundary (loaded files, wire messages). Never `as` across one.
- Slope is **rise over run**, dimensionless. Never degrees — comparisons stay pure
  arithmetic.
- Distances in **metres**, always. 1 world unit = 1 m, 1 cell = 16 m.
- Comments explain **why**, not what. Where a decision is non-obvious, cite the ADR
  number. Those citations are load-bearing: do not renumber ADRs.
- Prefer a named constant with a comment over a magic number in an expression.

## Tuning is measured, not guessed

`packages/shared/src/terrain/budget.test.ts` measures land fraction, walkability,
river count, biome mix, bake size and runtime across seeds and map sizes. It caught
four real defects during the initial tuning (an over-steep continental profile,
octaves running below the cell size, surface detail flooding the coast, erosion
dissolving landmasses).

**Change a generator constant → run that test and read the numbers.** If a change
makes the table worse, it is wrong regardless of how it looks in one screenshot.

## Current state

- ✅ Monorepo, tooling, docs, ADRs
- ✅ Terrain core in `shared` — heightfield, noise, erosion, hydrology, biomes,
  scatter, overrides, spawns, nav, pads, recipe, bake, raycast
- ✅ Client shell — i18n with interpolation and plurals, theme, menu, settings, audio
- ✅ Renderer — chunked terrain with LOD and skirts, hybrid shading, Gerstner water,
  rivers, lakes, procedural scatter with distance bands
- ✅ Map creator — worker-driven generation, height/biome/density brushes, undo,
  spawn tool, eight analysis overlays, recipe save/load/autosave, bake + hash
- ⬜ Server: lobby, lockstep relay, bake content store, saved games
- ⬜ Simulation

154 tests. Known gaps are listed at the end of `docs/ARCHITECTURE.md`.
