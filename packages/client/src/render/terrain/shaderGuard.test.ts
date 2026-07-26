/**
 * Guards the `onBeforeCompile` patch points against a three upgrade.
 *
 * `terrainMaterial.ts` claims "`assertTerrainShaderCompiles` guards the upgrade
 * path". It did not: that was a comment with no implementation behind it. This file
 * is that guard, written before the fog of war adds a SECOND patch site to three
 * materials and doubles the exposure.
 *
 * The risk is specific and silent. Every patch is a `String.replace` on an
 * `#include <chunk>` line. `String.replace` with a string needle that does not match
 * returns the input **unchanged** — so if three renames or removes a chunk, the
 * material compiles fine and simply renders without our shading. No error, no
 * warning: flat terrain, no faceted rock, no fog. That is why three is pinned at
 * r184 (ADR 0002) and why this test exists to make the pin enforceable.
 *
 * Deliberately pure string assertions against three's own shader sources: no WebGL
 * context, no canvas, runs in jsdom like the other two client tests. A real compile
 * check would need a GPU and would not run in CI.
 */

import { describe, expect, it } from "vitest";
import { ShaderChunk, ShaderLib } from "three";

/**
 * Chunks patched by `createTerrainMaterial` and `createWaterMaterial`, plus the two
 * the fog patch will use. Listed with their stage so a failure says which shader.
 *
 * `<fog_fragment>` and `<project_vertex>` are here ahead of their first use on
 * purpose — the fog design depends on `<fog_fragment>` running LAST (after
 * tonemapping and the colour-space transform), which is what makes an unexplored
 * mountain wash out completely rather than keep its shadow shape.
 */
const PATCHED = [
  { chunk: "common", stage: "both" },
  { chunk: "begin_vertex", stage: "vertex" },
  { chunk: "project_vertex", stage: "vertex" },
  { chunk: "normal_fragment_begin", stage: "fragment" },
  { chunk: "color_fragment", stage: "fragment" },
  { chunk: "fog_fragment", stage: "fragment" },
] as const;

describe("three r184 still provides every chunk we patch", () => {
  for (const { chunk } of PATCHED) {
    it(`exports ShaderChunk.${chunk}`, () => {
      expect(ShaderChunk[chunk as keyof typeof ShaderChunk]).toBeTypeOf("string");
    });
  }

  const vertex = ShaderLib.physical.vertexShader;
  const fragment = ShaderLib.physical.fragmentShader;

  for (const { chunk, stage } of PATCHED) {
    const needle = `#include <${chunk}>`;
    if (stage === "vertex" || stage === "both") {
      it(`meshphysical vertex shader includes <${chunk}>`, () => {
        expect(vertex).toContain(needle);
      });
    }
    if (stage === "fragment" || stage === "both") {
      it(`meshphysical fragment shader includes <${chunk}>`, () => {
        expect(fragment).toContain(needle);
      });
    }
  }
});

describe("the fragment chunk order the fog patch relies on", () => {
  const fragment = ShaderLib.physical.fragmentShader;
  const at = (chunk: string) => fragment.indexOf(`#include <${chunk}>`);

  it("runs <fog_fragment> after lighting, tonemapping and the colour-space transform", () => {
    // THE assumption behind the fog design. Patching after `<fog_fragment>` is what
    // makes an unexplored 600 m peak a flat wash instead of a shaded silhouette: at
    // that point nothing about the surface — relief, shadow, biome colour — survives.
    // If a future three moves this chunk earlier, the fog stops concealing shape and
    // starts merely tinting it, which is the leak the predecessor shipped.
    for (const earlier of ["opaque_fragment", "tonemapping_fragment", "colorspace_fragment"]) {
      expect(at(earlier)).toBeGreaterThanOrEqual(0);
      expect(at("fog_fragment")).toBeGreaterThan(at(earlier));
    }
  });

  it("runs <color_fragment> before lighting, where the terrain detail patch sits", () => {
    // The existing detail-noise patch needs the opposite property: it must land
    // BEFORE lighting so the sun still shades what it writes.
    expect(at("color_fragment")).toBeGreaterThanOrEqual(0);
    expect(at("color_fragment")).toBeLessThan(at("opaque_fragment"));
  });
});
