# 3. Monorepo layout with inward-only dependencies

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor's own predecessor collapsed under a single ~500 KB engine file.
Blico 1 fixed that with a pnpm workspace split into `client` / `shared` /
`server`, and the split held: when the renderer was replaced wholesale (PixiJS →
three.js), only one file outside `client/src/editor/three/` had to change,
because `shared` had no rendering dependency to leak.

That property is worth more than the directory names, so it is the thing this ADR
protects.

## Decision

```
packages/
  shared/   Engine library: terrain, protocol schemas, seeded RNG. Pure.
  client/   Solid.js UI, three.js renderer, map editor.
  server/   Lobby + lockstep relay + content store. (Not yet created.)
```

**Dependencies point inward only.** `client` and `server` may import
`@blico/shared`; `@blico/shared` may import neither. Concretely, `shared` contains
no DOM access, no three.js, no network, and no clock — `Date.now()` and
`Math.random()` are both absent from it, because a pure engine is what makes
deterministic simulation and cheap testing possible at all.

Within `shared`, one module per concern, and **a file crossing ~400 lines is a
smell to split**. The terrain core is 15 modules for this reason.

`server` is deliberately **not created yet**. Its dev port (8887) is reserved and
its interface is anticipated (a match references a map by `bakeHash`, ADR 0005),
but an empty package would be dead scaffolding.

## Consequences

- `shared` is trivially testable: no jsdom, no mocks, no fixtures beyond plain
  arrays. The 112 terrain tests run in ~4 s in plain Node.
- The renderer can be replaced again without touching the engine.
- Adding the server later is additive; nothing in `shared` needs to change to
  accommodate it.
- The rule has to be enforced by review — nothing in the toolchain currently
  fails a build if `shared` imports from `client`.

## Known limitations

- No lint rule enforces the import direction yet. An `eslint-plugin-import`
  `no-restricted-paths` rule would make it mechanical; worth adding once the
  server package exists and there are two directions to get wrong.
