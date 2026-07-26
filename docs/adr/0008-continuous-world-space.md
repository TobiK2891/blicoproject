# 8. Continuous world space over a raster terrain

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Terrain elevation is a raster (ADR 0009). That raises the obvious question of
whether the game should be a tile game too. A discrete grid simplifies building
placement, pathfinding, fog of war, collision and checksums — it is the classic
RTS choice. The cost is that everything reads as grid-aligned, which fights the
organic look erosion exists to produce.

The predecessor used continuous float positions with radius checks throughout and
that model gave no trouble; its problems were elsewhere.

## Decision

Positions are **continuous floats** in metres. The raster is a terrain
classification, not the unit of gameplay.

- `heightAt(x, z)` is a bilinear sample of the heightfield. A unit standing on a
  slope and the triangle it is drawn on cannot disagree, because both read the
  same function.
- Slope is stored as **rise over run** (dimensionless; 1 is exactly 45°), never in
  degrees. Every threshold comparison is then pure arithmetic — no `Math.atan` in
  code the simulation depends on (ADR 0004).
- Walkability and reachability are classified on the same 16 m raster
  (`terrain/nav.ts`), with **4-neighbour** connectivity. 8-neighbour would call
  two regions touching at a single diagonal corner connected, and a unit with any
  width cannot pass through a corner.
- Build pads are axis-aligned rectangles in metres, not cell ranges (ADR 0010).

## Consequences

- Units move and turn smoothly; buildings can sit at any angle.
- The renderer and the simulation share one height function, so nothing floats or
  sinks.
- Pathfinding gets a coarse raster for the graph search and continuous steering on
  top — two systems instead of one.
- Collision needs real distance checks rather than cell occupancy.
- 16 m is a coarse navigation granularity for a unit a couple of metres wide.
  Fine for region-level routing; local avoidance has to handle the rest.

## Known limitations

- No pathfinding yet, only walkability and connected regions. The intended shape
  is A* over the nav raster plus string-pulling and local steering, which is what
  the predecessor did over its coarse water grid.
- The nav raster is rebuilt wholesale. Build pads change it locally (ADR 0010), so
  an incremental update path will be needed once buildings exist.
