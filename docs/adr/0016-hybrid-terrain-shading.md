# 16. Hybrid terrain shading: soft ground, faceted rock

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor rendered terrain flat-shaded with vertex colours: every triangle a
single facet, biome colour from height and slope. It suited the low-poly asset set
and it was cheap.

With a 16 m heightfield and real erosion the character changes. Flat shading a
1025² field draws attention to the raster — a gently rolling plain becomes visibly
made of triangles, because the facet edges follow the grid rather than the
landform. Meanwhile the crisp facets that hurt on flat ground are exactly what makes
an eroded ridge read as rock.

## Decision

**One material, two shading behaviours selected by slope.** Flat ground gets smooth
normals and a soft colour gradient; steep ground gets faceted normals. The
transition is a smooth ramp around the same `rockSlope` threshold the biome
classifier uses, so shading and biome agree.

Implemented by extending `MeshStandardMaterial` through `onBeforeCompile`, the same
technique as the water material — the scene's sun, hemisphere light, shadows and
fog all keep working, which a custom `ShaderMaterial` would give up.

Biome colour arrives as a **vertex attribute** rather than being recomputed in the
shader, so the CPU-side classification (including painted overrides) is what gets
drawn, with no chance of the two disagreeing.

High-frequency detail is added in the shader as **normal perturbation and colour
variation only, never as displacement** (ADR 0009). Displacing geometry the
simulation cannot see would leave buildings floating and units clipping hillsides.

## Consequences

- Plains read as landscape; ridges and cliffs read as rock.
- Mesh geometry stays at raster resolution while looking finer than it is.
- The existing low-poly trees and rocks stay stylistically consistent — no new asset
  pipeline.
- Two shading paths in one shader, plus a slope-derived blend, is more complex than
  either alone.
- `onBeforeCompile` depends on three's internal chunk names, so three stays pinned
  and a compile smoke test guards the upgrade path (ADR 0002).

## Known limitations

- The smooth/faceted blend is per-fragment on a mesh whose vertex normals were
  computed once. A very sharp landform gets a smooth-ish normal from the geometry
  and faceting only from the shader term.
- No triplanar texturing, so steep rock has no surface texture beyond the detail
  normal. Acceptable for the stylized look; a triplanar rock texture is the obvious
  upgrade if it reads as flat.
