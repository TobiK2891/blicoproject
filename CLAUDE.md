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
pnpm dev:server   # server on http://localhost:8887 (HTTP + WebSocket, one port)
pnpm test         # Vitest, all packages
pnpm typecheck    # tsc -b + client noEmit
pnpm lint         # ESLint, must be clean (0 warnings)
pnpm format       # Prettier
```

Multiplayer needs both running. Two browser windows on 5273 is the supported way to
play-test; tokens are kept per tab in `sessionStorage` precisely so that works.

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
   `MAP_FORMAT_VERSION` are separate on purpose. (ADR 0012) The golden-run test is what
   enforces the `SIM_VERSION` half: change the simulation and it fails until you bump.
9. **three.js stays pinned at r184.** The water and terrain materials patch its
   internal shader chunks by name. (ADR 0002) `shaderGuard.test.ts` asserts every
   patched chunk name still exists.
10. **Every protocol bound lives in `protocol/limits.ts`.** One home, imported by the
    schema AND by the code that enforces it. The predecessor's command cap existed in a
    schema and was never wired to the server. (ADR 0024)
11. **A client never steps from local input.** A command goes out for a future tick and
    affects this tab only when it comes back inside `tickCommands`. That is what makes
    dropping a late command deterministic, and what removes any need for rollback.
    (ADR 0024)
12. **Nothing in the UI may reveal what the fog hides.** Visibility is filtered once per
    frame into one array; no render layer reads the fog itself, the minimap's overlay is
    written in the same pass as the shader's mask, and every log entry carries
    `visibleTo` as a required field. (ADR 0021) That pass is `FogMask.writeMinimapPixel` —
    the ONE place a minimap pixel is decided. Any new minimap overlay goes through it, or
    the property stops being structural.
13. **Only the trees that CHANGED are stored**, as two sets plus one clock: `state.felled` (packed
    tree keys), `state.planted` (zone cells) and `state.plantedTick` (index-aligned with it). All
    three are path-dependent, so none is derivable. Everything else about a tree — position, mature
    size, model — stays derived, and growth is applied in exactly one place (`plantedByChunk`).
    Because they are sets and not counters, the tree a lumberjack takes can be chosen by geography:
    the standing one nearest its store, and only if it has grown. (ADR 0028, ADR 0033)
14. **A good exists in exactly one place: `Building.stock`.** There is no resource pool;
    a settlement's totals are a sum, computed when asked. Wood is spendable from any store,
    food is edible only from a Warehouse or the core — and that asymmetry is what the
    Transporter job exists for. (ADR 0031)
15. **Two grids, and the conversion lives in one module.** Navigation is 16 m; zones are
    8 m (`sim/zones/grid.ts`). Reading a `workCell` on the nav grid puts a worker at a
    quarter of its true distance — a wrong number, not a crash, so nothing reports it.
    Ground is still sampled per nav vertex; the finer grid buys the SHAPE of a selection,
    never finer terrain. (ADR 0030)
16. **Workers are not units.** An employed family is a record with a phase and two timers:
    no position, no vision, no per-tick path query, not clickable. Its figure is an
    animation the client interpolates along a route it re-derives. (ADR 0027)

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

## Tuning is measured, part two

**And read what the measurement actually measures.** `zoneStrokeMs` derived a brush stroke's cost from
a per-cell query loop that walked 6 400 m out of the 512 m chunk it had just derived, so a number
documented as the warm marginal cost was mostly cold chunk derivation — it read 6 ms, 61 ms and 97 ms
for unchanged code depending on run order, and looked like a flaky bound rather than a broken figure.
A guard that only holds on an idle machine is reporting load; fix the measurement before the bound.

`packages/shared/src/sim/budget.test.ts` does for the simulation what `terrain/budget`
does for the generator: `analyseBake` ms, context build ms, held bytes, corner-to-corner
`findPath` ms **and expansions used**, pad application ms including the navigation
relabel, 1 000 ticks of `step`, checksum ms, snapshot bytes, fog cells revealed per 100 m
walked, canonical tree derivation, a whole brush stroke, an owner-map rebuild, and the
economy's per-tick passes at full scale. It caught a 48.5 ms path query — one whole tick,
with sixteen allowed.

## Tests are typechecked too

`tsc -b` excludes `*.test.ts` from the shared build, because test files have no business in
the `dist` the client consumes. For three milestones that left them typechecked by nothing,
and ten real errors accumulated — including fixtures missing fields the simulation requires.
`packages/shared/tsconfig.test.json` is a no-emit pass over them, wired into `pnpm typecheck`
alongside the client's. **A shared test that does not typecheck is a broken test**, even when
it passes.

## Current state

- ✅ Monorepo, tooling, docs, 31 ADRs
- ✅ Terrain core in `shared` — heightfield, noise, erosion, hydrology, biomes,
  scatter, overrides, spawns, nav, pads, recipe, bake, raycast, `analyseBake`
- ✅ Simulation in `shared/sim` — state, commands, one A\*, movement, pause,
  settlements, fog, checksum, snapshot, golden run
- ✅ Client shell — i18n with interpolation and plurals, theme, menu, settings, audio
- ✅ Renderer — chunked terrain, hybrid shading, Gerstner water, rivers, lakes,
  procedural scatter with distance bands, fog in the materials
- ✅ Map creator — worker-driven generation, height/biome/density brushes, undo,
  spawn tool, eight analysis overlays, recipe save/load/autosave, bake + hash
- ✅ Server — lobby with three join routes, relay with a submit deadline, authoritative
  simulation, content-addressed bake store, match persistence, dormant matches
- ✅ Match UI — HUD grid, minimap, camera, selection, orders, pause, F1 sheet
- ✅ Economy — four goods, ten building kinds, storage keyed on (good, producing job),
  reserve-at-placement construction with hauled wood
- ✅ Zones — six kinds on an 8 m grid, brushed freehand or by rectangle, erasable in part, with a
  two-layer owner map so a nursery can share ground with a wood
- ✅ Jobs — Forager, Fisher, Lumberjack, Forester, Farmer (two-stage field), Shepherd,
  Transporter, Baker, and the implicit Builder. Gathering is capped by zone area; a forester's
  trees are world state, so wood is renewable
- ✅ Growth — per-family food upkeep, `buyFamily`, `buySettlers`, the centre upgrade
- ✅ Explorer — a second unit kind at 8 m/s that cannot found, bought with food, wool and one
  household; one figure where a party draws fifteen
- ✅ Trees grow — `state.plantedTick` ages every planted tree, five minutes to maturity, and a
  lumberjack will not take a sapling. A forester plants two a minute and never walks home
- ✅ Crops and flocks — wheat in two stages on a field, ten sheep per shepherd on a pasture, both
  derived from the zone and instanced
- ✅ Field parcels — 50 cells each, sown, ripened and reaped on their own deadline, so a field's
  worker cap is its parcel count and three farmers earn three times what one does. One world clock
  (`grownTicks`) now carries crop, tree growth and hunger, and a pause stops all three (ADR 0034)
- ✅ Job allocation by clicking the house — resident rows arm a target mode, then the world click
  resolves work, storage or a new home; one armed tool at a time, and a store the player may
  choose that rides on `setJob` rather than on new state (ADR 0035)
- ✅ Both palette halves carry the player's colour, at the authored 0.28/0.72 ratio (ADR 0036)
- ✅ A HUD that fits 1280×720 with nothing scrolling and nothing clipped, in both locales, over a
  `.ui-*` control kit in `styles/controls.css`
- ⬜ Combat and victory conditions

845 tests. Known gaps are listed at the end of `docs/ARCHITECTURE.md`.
