# Blico

> A browser real-time strategy game with procedurally generated, eroded landscapes.
> **Status:** terrain core complete; client shell and map creator in progress.

Blico 2 is a rebuild of [its predecessor](../Blico), which reached a working
deterministic-lockstep multiplayer game with a Catan-like island economy. The engine
is new: where that project derived elevation from island outlines, this one makes the
**heightfield the primary data** and derives coastline, rivers, lakes, biomes and
navigation from it. That is what makes hydraulic erosion, hand sculpting, and a
correct drainage network possible.

## Requirements

- Node.js **>= 20**
- pnpm **9.x** (`corepack enable`)

## Getting started

```bash
pnpm install
pnpm dev          # http://localhost:5273
```

Port 5273, not 5173: the predecessor owns 5173, and a different port means a
different browser origin — so the two projects cannot overwrite each other's
`blico-*` localStorage keys.

## Scripts

| Script | Description |
| --- | --- |
| `pnpm dev` | Start the client dev server (Vite). |
| `pnpm build` | Type-check everything and build the client. |
| `pnpm preview` | Preview the production build. |
| `pnpm test` | Run the test suite (Vitest). |
| `pnpm lint` | Lint all package sources. |
| `pnpm format` | Format with Prettier. |
| `pnpm typecheck` | Type-check the whole monorepo. |

## Layout

```
packages/
  shared/   Engine library: terrain, protocol, versions. Pure — no DOM, no
            renderer, no network, no clock.
  client/   Solid.js UI, three.js renderer, map creator.
  server/   Lobby + lockstep relay + bake store. (Not yet created.)
docs/
  ARCHITECTURE.md   How it fits together, and why.
  adr/              Architecture Decision Records, with an index.
```

## Where to start reading

1. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — the map of the territory
2. [`docs/adr/README.md`](docs/adr/README.md) — decisions, with a suggested order
3. [`packages/shared/src/terrain/field.ts`](packages/shared/src/terrain/field.ts) —
   the raster everything else derives from
4. [`packages/shared/src/terrain/budget.test.ts`](packages/shared/src/terrain/budget.test.ts) —
   what a default map actually measures, and the guards that keep it that way

## License

Proprietary — All Rights Reserved. See [`LICENSE`](LICENSE).
Third-party asset licences are recorded in each asset directory's `CREDITS.md`.
