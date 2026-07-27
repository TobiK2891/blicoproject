# 22. Selection and orders pick against simulation state, not against meshes

- **Status:** Accepted
- **Date:** 2026-07-27

## Context

A click has to answer two questions: which unit is under the cursor, and where on the
ground did the cursor land. The obvious answer is three.js's `Raycaster` against the
scene graph, which needs either real geometry to hit or invisible hit cylinders to
stand in for it.

`coords.ts` already decided the second question differently, before there were any
units: `raycastTerrain` marches the ray through the heightfield itself. Exact, no BVH
to keep in step, and — the load-bearing part — it **cannot disagree with the
simulation**, because it reads the same array the simulation reads.

## Decision

Extend that principle to units. Picking is **screen-space projection of simulation
positions**, plus one `raycastTerrain` to check that the winner is not behind a hill.

1. Project every candidate unit's `(x, unitHeightAt(x, z), z)` to screen space.
2. Take the nearest to the cursor within `CLICK_TOL_PX`.
3. Raycast the terrain once, to reject a winner the ground occludes.

Consequences that follow immediately:

- **`InstancedMesh` stays possible.** A raycaster-based design would need per-instance
  hit geometry, which is precisely what instancing exists to avoid.
- **Height is not guessed.** A fixed-y projection misses a unit standing on a 400 m
  ridge; `unitHeightAt` is the same function the renderer uses to place it.
- **A marquee is a rectangle test in screen space**, not a frustum intersection
  against meshes.

**Mouse layout is RTS standard: LEFT selects and drags the marquee, RIGHT orders,
MIDDLE rotates.** No right-drag panning. The predecessor bound RIGHT to pan and then
had to distinguish an order from a pan on every right-click; edge scrolling, keyboard
panning and minimap dragging replace it, and those three were the biggest gaps in its
camera. A `CLICK_TOL_PX = 4` guard stays anyway, so a shaky click is an order rather
than a lost one.

**Order rejection is fog-aware, and this is the interesting part.** The client warns
in advance — a toast, a red flash, no command sent — **only when the target cell is
explored.** Then it may consult `nav.region`, which answers reachability in O(1). If
the target is unexplored, **nothing is suppressed and nothing is warned**: the command
goes out, the simulation returns a partial path to the nearest reachable node, and the
unit walks until it meets the obstacle. A UI that refused the order would be telling
the player something the player has not discovered.

## Consequences

- Picking is exact and cheap, and there is no second spatial structure to invalidate
  when a unit moves.
- The UI cannot select something the simulation does not have, because the list it
  projects *is* the simulation's list.
- Fog filtering happens once per frame, into one flat array that every layer reads.
  A hidden unit is absent, never tinted — a fog-coloured silhouette is still an intel
  leak. It also avoids the predecessor's `O(entities × stamps)` cost, where six render
  memos each scanned the reveal-circle list.
- Waypoint queueing (shift-right-click) is about thirty lines and is the one command
  feature that makes a single scout genuinely pleasant: send it on patrol and watch
  the fog open.

## Known limitations

- Screen-space distance picks by *projected* proximity, so with two units at very
  different depths under one cursor position, the nearer-on-screen wins rather than
  the nearer-to-camera. With one unit per player this is unobservable.
- No control groups and no double-click-select-type. Both are dead code with one unit
  kind and one unit per player; the keys are reserved in `keymap.ts` so adding them
  touches data rather than the input module.
- **No path preview.** Drawing a straight line to the destination would lie, since the
  simulation's polyline is not sent to the client. The target is drawn, not the route.
