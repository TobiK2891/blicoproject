import type { Material } from "three";
import type { WorldMaterialRole } from "../TerrainView";
import type { FogMask } from "./fogMask";

/**
 * Painting the fog into the world's own materials.
 *
 * ## Why not a fog plane
 *
 * The predecessor used a finite y=0 plane with a reveal texture, and its own ADR records why that
 * failed: "a peak BEHIND the plane's far edge rises past the plane's projected horizon in screen
 * space — no fog fragment covers those pixels (`depthTest: false` doesn't help)." Its real
 * concealment was never building hidden islands at all, and that lever does not transfer: Blico 2
 * has one continuous landmass with ~600 m of relief, so an unbuilt chunk is a HOLE — you see sky
 * and ocean through it, and the mountain behind becomes visible through the gap.
 *
 * So the terrain paints ITSELF. A fragment on a 600 m peak at `(x, z)` samples the mask at
 * `(x, z)` and washes out along with the ground below it. There is no fog surface, therefore no
 * horizon for anything to fall behind.
 *
 * ## Why after `<fog_fragment>`
 *
 * In r184 the fragment chain ends `<opaque_fragment>` → `<tonemapping_fragment>` →
 * `<colorspace_fragment>` → `<fog_fragment>`. Patching AFTER the last of those is what makes the
 * wash total: it runs after lighting, after shadows, after the vertex colour, after tonemapping and
 * after the colour-space transform, so NOTHING about the surface survives — no relief, no shadow
 * shape, no biome colour.
 *
 * Patching `<color_fragment>` instead — where the terrain's detail-noise patch lives — would leave
 * the sun's shading and the mountain's own shadow readable, which is precisely the silhouette leak
 * this exists to close. `shaderGuard.test.ts` asserts that ordering against r184's actual sources,
 * so a three upgrade that moved the chunk fails loudly instead of quietly leaking.
 *
 * ## Why the colour matches the sky
 *
 * `uFogColor` is set to the scene's own `FogExp2` colour, and the sky's horizon band is within a
 * few percent of it. An unexplored peak therefore becomes a flat wash almost indistinguishable
 * from the sky behind it: at any real distance it is not merely darkened, it is gone, and the
 * scene fog finishes the job. Concealment by colour matching rather than by geometry — which is
 * honest about its one limit, recorded below.
 */

/** GLSL shared by both stages: the world-space varying the fragment stage samples with. */
const VARYING = /* glsl */ `
varying vec3 vFogWorld;
`;

/**
 * Fragment prelude: sample the mask and derive the two tiers.
 *
 * Off-map is permanently unknown rather than clamped. Clamping would smear the border row outward
 * and make the ocean beyond the map look explored, which is both wrong and distracting.
 */
const FRAGMENT_PRELUDE = /* glsl */ `
uniform sampler2D uFogMask;
uniform float uFogExtent;
uniform vec3 uFogColor;
uniform float uFogDim;

void blicoFogTiers(out float known, out float seen) {
  vec2 uv = vFogWorld.xz / uFogExtent;
  bool off = any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)));
  vec2 m = off ? vec2(0.0) : texture2D(uFogMask, uv).rg;
  // "known" is a hard boundary, softened only by the texture's linear filter: a cell either has been
  // seen or has not, and the 16 m interpolation is what gives that edge its blur.
  known = smoothstep(0.35, 0.65, m.x);
  // "seen" is used RAW. It already carries the gradient the simulation computed, where a hill dims
  // and a mountain hides; a smoothstep on top would push those intermediate values back toward 0 or
  // 1 and undo exactly the softness they exist for.
  //
  // (Comments here avoid backticks: this is a template literal, and a backtick would end it.)
  seen = m.y;
}
`;

/** Vertex write. `transformed` is what `<begin_vertex>` and its successors produce. */
function vertexPatch(instanced: boolean): string {
  return instanced
    ? /* glsl */ `
#include <project_vertex>
vFogWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
`
    : /* glsl */ `
#include <project_vertex>
vFogWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
`;
}

/**
 * Terrain, buildings and water: wash out and dim. Water also goes opaque where the map is
 * unknown. Vegetation discards instead.
 *
 * A building takes the same treatment as terrain rather than the vegetation `discard`, and the
 * difference is deliberate: a settlement the player has explored stays visible once seen, because
 * a levelled site IS terrain. Its owner's people are what disappear.
 */
function fragmentPatch(role: WorldMaterialRole): string {
  if (role === "scatter") {
    return /* glsl */ `
#include <fog_fragment>
{
  float known, seen;
  blicoFogTiers(known, seen);
  // Vegetation DISCARDS rather than washing out. A fog-coloured tree on fog-coloured ground still
  // breaks the skyline, and a row of bumps along a ridge is exactly the kind of shape that leaks
  // where the terrain is.
  if (known < 0.5) discard;
  gl_FragColor.rgb *= mix(uFogDim, 1.0, seen);
}
`;
  }
  const opaque =
    role === "water"
      ? /* glsl */ `
  // Water only: force opaque where the map is unknown. Left translucent, the fogged seabed shows
  // through and darkens twice, so unexplored sea reads as a different colour from unexplored land.
  gl_FragColor.a = mix(1.0, gl_FragColor.a, known);
`
      : "";
  return /* glsl */ `
#include <fog_fragment>
{
  float known, seen;
  blicoFogTiers(known, seen);
  gl_FragColor.rgb *= mix(uFogDim, 1.0, seen);
  gl_FragColor.rgb = mix(uFogColor, gl_FragColor.rgb, known);
${opaque}}
`;
}

/**
 * Install the fog on one world material.
 *
 * Chains onto any existing `onBeforeCompile` rather than replacing it — the terrain and water
 * materials already have one, and overwriting it would silently drop the hybrid shading and the
 * Gerstner waves.
 */
export function patchFogMaterial(material: Material, fog: FogMask, role: WorldMaterialRole): void {
  const previous = material.onBeforeCompile?.bind(material);
  // Both of these draw through `InstancedMesh`, so the world position needs `instanceMatrix`.
  // Reading `modelMatrix` alone would put every instance's fog sample at the group's origin, which
  // looks like the whole layer sharing one cell's visibility.
  const instanced = role === "scatter" || role === "building";

  material.onBeforeCompile = (shader, renderer) => {
    previous?.(shader, renderer);

    Object.assign(shader.uniforms, fog.uniforms);

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VARYING}`)
      .replace("#include <project_vertex>", vertexPatch(instanced));

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${VARYING}${FRAGMENT_PRELUDE}`)
      .replace("#include <fog_fragment>", fragmentPatch(role));
  };

  // A distinct cache key, or three reuses the un-fogged program for a fogged material and the
  // editor ends up rendering through the match's shader (or the reverse).
  const previousKey = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () => `${previousKey?.() ?? ""}-blico-fog-${role}`;
  material.needsUpdate = true;
}

/**
 * Known limits, recorded rather than hidden.
 *
 * 1. Silhouette against the sky is reduced to near-invisibility by colour matching, not eliminated
 *    geometrically. A very close, very tall unexplored ridge under a dark theme could still read as
 *    a shape. If that ever leaks real information the fix is NOT a plane — it is a depth-based
 *    full-screen pass that reconstructs world XZ from the depth buffer and composites there, which
 *    covers every material automatically including future decals and particles.
 * 2. Shadows cast BY unexplored terrain still fall on explored ground, hinting at a shape off to
 *    the side. Minor, and not worth a shadow-map mask.
 * 3. Every new world material must be patched. That is the failure that produced the predecessor's
 *    leaks, and the mitigation is structural: `patchWorldMaterial` is a single funnel `TerrainView`
 *    calls for everything it constructs.
 */
export const FOG_KNOWN_LIMITS = 3;
