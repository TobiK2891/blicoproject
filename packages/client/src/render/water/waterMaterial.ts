import { Color, DoubleSide, MeshStandardMaterial } from "three";
import type { QualityPreset } from "../core/quality";

/**
 * One stylized water shader, shared by the ocean plane, the river ribbons and the
 * lake surfaces. Ported from the predecessor.
 *
 * Built on `MeshStandardMaterial` via `onBeforeCompile` so the scene's sun,
 * shadows, hemisphere light and fog still light it. Summed Gerstner waves displace
 * the surface in the vertex stage, flattening to a calm meniscus at the shore; the
 * fragment stage derives shallow-to-deep colour, animated shoreline foam and a
 * fresnel rim — all from ONE baked per-vertex attribute, `aCoastDist`.
 *
 * three's built-in reflective `Water` is deliberately not used: wrong art
 * direction, and a full reflection pass every frame.
 *
 * The fresnel term uses the analytic Gerstner normal passed as a custom varying,
 * because `MeshStandardMaterial` does not expose `vNormal` at the
 * `color_fragment` stage.
 */

export interface WaterUniforms {
  uTime: { value: number };
  uExaggeration: { value: number };
  uFoamWidth: { value: number };
  uFoamStrength: { value: number };
  uDeepDistance: { value: number };
  uShallow: { value: Color };
  uDeep: { value: Color };
  uFresnelPower: { value: number };
  uWaveScale: { value: number };
}

export interface WaterMaterialBundle {
  material: MeshStandardMaterial;
  uniforms: WaterUniforms;
}

/** Wave and colour sizes are tuned against this span and rescaled to the map. */
const REFERENCE_SPAN = 2000;

export interface WaterMaterialOpts {
  preset: QualityPreset;
  /** Map extent in metres; wave and foam sizes scale with it. */
  extent: number;
  /** Foam band width in metres. Defaults to a shore-appropriate width. */
  foamWidth?: number;
  /** Distance in metres over which the colour reaches its deep value. */
  deepDistance?: number;
  /** 0 disables wave displacement — right for rivers and lakes. */
  waveAmount?: number;
  /** Distinguishes cached shader programs; must differ per configuration. */
  cacheKey?: string;
}

export function createWaterMaterial(opts: WaterMaterialOpts): WaterMaterialBundle {
  const scale = opts.extent / REFERENCE_SPAN;
  const uniforms: WaterUniforms = {
    uTime: { value: 0 },
    uExaggeration: { value: opts.waveAmount ?? 1 },
    uFoamWidth: { value: opts.foamWidth ?? 16 * scale },
    uFoamStrength: { value: 0.9 },
    uDeepDistance: { value: opts.deepDistance ?? 240 * scale },
    uShallow: { value: new Color(0.3, 0.78, 0.8) },
    uDeep: { value: new Color(0.04, 0.18, 0.42) },
    uFresnelPower: { value: 4 },
    uWaveScale: { value: scale },
  };
  const waves = Math.max(1, Math.min(4, opts.preset.waves));

  const material = new MeshStandardMaterial({
    transparent: true,
    flatShading: true,
    roughness: 0.85,
    metalness: 0,
    // Winding-agnostic: the ocean plane, the river strips and the lake quads do
    // not all wind the same way, and the surface is near-flat regardless.
    side: DoubleSide,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        uniform float uTime;
        uniform float uExaggeration;
        uniform float uWaveScale;
        attribute float aCoastDist;
        varying float vCoastDist;
        varying vec3 vWaveNormal;
        const int WAVE_COUNT = ${waves};
        // (direction x, direction z, amplitude in metres, wavelength in metres)
        const vec4 WAVES[4] = vec4[4](
          vec4( 1.0,  0.0,  9.0, 420.0),
          vec4( 0.6,  0.8,  6.0, 260.0),
          vec4(-0.7,  0.6,  4.0, 180.0),
          vec4( 0.2, -1.0,  2.5, 120.0));`,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        vec3 transformed = vec3(position);
        vCoastDist = aCoastDist;
        vec3 waveN = vec3(0.0, 1.0, 0.0);
        if (uExaggeration > 0.0) {
          // Waves flatten toward the shore, so the surf line stays calm.
          float openWater = smoothstep(0.0, 90.0 * uWaveScale, max(aCoastDist, 0.0));
          for (int i = 0; i < WAVE_COUNT; i++) {
            vec2 dir = normalize(WAVES[i].xy);
            float A = WAVES[i].z * uWaveScale * uExaggeration * openWater;
            float L = WAVES[i].w * uWaveScale;
            float k = 6.28318530718 / L;
            float Q = 0.30 / max(k * A * float(WAVE_COUNT), 1e-3);
            float rad = k * dot(dir, transformed.xz) - sqrt(9.8 * k) * uTime;
            transformed.x += Q * A * dir.x * sin(rad);
            transformed.z += Q * A * dir.y * sin(rad);
            transformed.y += A * cos(rad);
            waveN.x -= dir.x * (k * A) * cos(rad);
            waveN.z -= dir.y * (k * A) * cos(rad);
            waveN.y -= Q * (k * A) * sin(rad);
          }
        }
        vWaveNormal = normalize(waveN);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        uniform float uTime, uFoamWidth, uFoamStrength, uDeepDistance, uFresnelPower;
        uniform vec3 uShallow, uDeep;
        varying float vCoastDist;
        varying vec3 vWaveNormal;`,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        float depthT = smoothstep(0.0, uDeepDistance, vCoastDist);
        vec3 water = mix(uShallow, uDeep, depthT);
        float anim = 0.6 + 0.4 * sin(uTime * 2.0 + vCoastDist * 0.08);
        float foam = smoothstep(uFoamWidth, 0.0, vCoastDist) * anim;
        foam += 0.5 * smoothstep(uFoamWidth * 1.8, uFoamWidth, vCoastDist);
        water = mix(water, vec3(1.0), clamp(foam, 0.0, 1.0) * uFoamStrength);
        // Stylized rim from the analytic wave normal against straight up: cheap,
        // and view-independent so it does not swim when the camera turns.
        float fres = pow(1.0 - clamp(vWaveNormal.y, 0.0, 1.0), uFresnelPower);
        water = mix(water, vec3(0.85, 0.95, 1.0), fres * 0.2);
        diffuseColor.rgb = water;
        diffuseColor.a = mix(0.72, 0.95, depthT);`,
      );
  };

  const key = opts.cacheKey ?? "ocean";
  material.customProgramCacheKey = () => `blico-water-${key}-${waves}`;

  return { material, uniforms };
}
