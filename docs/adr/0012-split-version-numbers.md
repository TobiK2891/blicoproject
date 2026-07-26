# 12. Split transport, simulation and map format versions

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor had one number, `PROTOCOL_VERSION`, covering the wire format, the
simulation rules and the map format together. It reached 20.

Reading its changelog, nearly every bump was a gameplay change: a new resource, a
new building, a troop mechanic, a balance tweak. But the number also gated match
resumption — `restore.ts` demoted any persisted match whose protocol did not match
the current one to unresumable history. The result is visible on disk: of 27 saved
matches, every single one sits at protocol 12–19 and none can be loaded.

Adding a resource threw away everyone's save files.

## Decision

Three independent constants in `shared/src/version.ts`, each with its own
changelog, each bumped for exactly one reason:

| Constant | Gates | Bump when |
| --- | --- | --- |
| `TRANSPORT_VERSION` | the handshake | client and server could not talk: message shapes, framing, handshake order |
| `SIM_VERSION` | resuming a saved match | stored state would step differently than it was recorded |
| `MAP_FORMAT_VERSION` | reading a stored map | the recipe or bake layout changed incompatibly |

`BLICO_VERSION` stays as the human-facing build string.

The bake carries its own `BAKE_FORMAT_VERSION` in its binary header, and the
recipe its own `RECIPE_FORMAT_VERSION`, so the two halves of a map can evolve
separately too.

## Consequences

- A balance change no longer invalidates the map library or the save files.
- A transport fix no longer forces a resave.
- Three numbers to keep straight instead of one, and the discipline to pick the
  right one. The table above and the changelog comments are the mitigation.
- A saved match still needs `SIM_VERSION` to match, which is unavoidable: if the
  rules changed, the recorded state genuinely would replay differently.

## Known limitations

- No migration path, only compatibility gates. A stored artifact whose version is
  too old is rejected rather than upgraded. The predecessor had a `migrateMap`
  function that accepted any older map version and normalized it; that pattern is
  worth reviving once the format has actually changed once.
- Nothing enforces that a change to the simulation bumps `SIM_VERSION`. That is
  a review responsibility.
