import { MeshBasicMaterial, MeshStandardMaterial } from "three";

/**
 * Hybrid terrain shading: smooth normals on flat ground, faceted on steep rock
 * (ADR 0016).
 *
 * The predecessor flat-shaded everything, which suited its low-poly islands. On a
 * 16 m heightfield that draws attention to the raster instead of the landform: a
 * rolling plain becomes visibly made of triangles whose edges follow the grid, not
 * the terrain. But the crisp facets that hurt on flat ground are exactly what
 * makes an eroded ridge read as rock — so the two are blended by slope, around
 * the same threshold the biome classifier uses for rock.
 *
 * Built by extending `MeshStandardMaterial` through `onBeforeCompile` rather than
 * as a custom `ShaderMaterial`, so the scene's sun, hemisphere light, shadows and
 * fog all keep working. That depends on three's internal chunk names, so three stays
 * pinned at r184 (ADR 0002) and `shaderGuard.test.ts` asserts every chunk this file
 * patches still exists in r184's shader sources.
 *
 * The failure mode that test exists for is silent: every patch below is a
 * `String.replace` on an `#include` line, and `replace` with a needle that does not
 * match returns the input UNCHANGED. A renamed chunk would compile cleanly and
 * simply render flat, unfaceted terrain with no error anywhere.
 */

export interface TerrainMaterialOpts {
  /** Slope (rise/run) at which shading is fully faceted. Match the biome threshold. */
  rockSlope: number;
  /** Strength of the shader-side normal detail. 0 disables it. */
  detailStrength?: number;
  /** Detail wavelength in metres. */
  detailWavelength?: number;
}

const DEFAULTS = { detailStrength: 0.35, detailWavelength: 9 } as const;

/** Cheap hash-based value noise, for sub-cell colour and normal variation. */
const NOISE_GLSL = /* glsl */ `
  float blicoHash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float blicoNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = blicoHash21(i);
    float b = blicoHash21(i + vec2(1.0, 0.0));
    float c = blicoHash21(i + vec2(0.0, 1.0));
    float d = blicoHash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
`;

export interface TerrainMaterialBundle {
  material: MeshStandardMaterial;
  uniforms: {
    uFacetStart: { value: number };
    uFacetEnd: { value: number };
    uDetailStrength: { value: number };
    uDetailFreq: { value: number };
  };
}

export function createTerrainMaterial(opts: TerrainMaterialOpts): TerrainMaterialBundle {
  const strength = opts.detailStrength ?? DEFAULTS.detailStrength;
  const wavelength = opts.detailWavelength ?? DEFAULTS.detailWavelength;
  const uniforms = {
    // Faceting fades in over the upper part of the walkable slope range and is
    // complete at the rock threshold.
    uFacetStart: { value: opts.rockSlope * 0.55 },
    uFacetEnd: { value: opts.rockSlope },
    uDetailStrength: { value: strength },
    uDetailFreq: { value: 1 / wavelength },
  };

  const material = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.95,
    metalness: 0,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        varying vec3 vBlicoWorldPos;
        varying vec3 vBlicoNormal;`,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        // objectNormal comes from <beginnormal_vertex>, which three emits earlier.
        vBlicoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vBlicoNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        uniform float uFacetStart, uFacetEnd, uDetailStrength, uDetailFreq;
        varying vec3 vBlicoWorldPos;
        varying vec3 vBlicoNormal;
        ${NOISE_GLSL}`,
      )
      .replace(
        "#include <normal_fragment_begin>",
        /* glsl */ `#include <normal_fragment_begin>
        {
          // Slope as rise over run, from the analytic (raster-derived) normal —
          // so the blend does not change when a chunk switches LOD.
          float slope = length(vBlicoNormal.xz) / max(vBlicoNormal.y, 1e-4);
          float facet = smoothstep(uFacetStart, uFacetEnd, slope);

          if (facet > 0.0) {
            // Per-triangle normal from screen-space derivatives of world position.
            // The sign flip aligns it with the smooth normal: the cross product's
            // handedness depends on screen orientation, not on the surface.
            vec3 faceted = normalize(cross(dFdx(vBlicoWorldPos), dFdy(vBlicoWorldPos)));
            faceted *= sign(dot(faceted, vBlicoNormal));
            normal = normalize(mix(normal, faceted, facet));
          }

          if (uDetailStrength > 0.0) {
            // Detail as a NORMAL perturbation only, never as displacement: geometry
            // the simulation cannot see would leave buildings floating (ADR 0009).
            vec2 p = vBlicoWorldPos.xz * uDetailFreq;
            float n0 = blicoNoise(p);
            float nx = blicoNoise(p + vec2(0.5, 0.0));
            float nz = blicoNoise(p + vec2(0.0, 0.5));
            normal = normalize(normal + vec3(n0 - nx, 0.0, n0 - nz) * uDetailStrength);
          }
        }`,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
        {
          // Breaks up large uniform areas of one biome.
          float v = blicoNoise(vBlicoWorldPos.xz * uDetailFreq * 0.35);
          diffuseColor.rgb *= 0.93 + 0.14 * v;
        }`,
      );
  };

  material.customProgramCacheKey = () => `blico-terrain-${strength > 0 ? 1 : 0}`;

  return { material, uniforms };
}

/**
 * Unlit material for the analysis overlays.
 *
 * A data view wants flat, unambiguous colour: shading a moisture map makes a dry
 * south slope indistinguishable from a wet one in shadow. Swapping the material
 * is also why the overlays need no shader branch at all.
 */
export function createOverlayMaterial(): MeshBasicMaterial {
  return new MeshBasicMaterial({ vertexColors: true, fog: false });
}
