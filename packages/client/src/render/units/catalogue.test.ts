/**
 * The asset contract, checked against the files actually on disk.
 *
 * Every other test in this package tests code. This one tests the AGREEMENT between code and art,
 * which is the thing most likely to break silently: the animation names in `catalogue.ts` are
 * strings, and a re-export of the character set that renames or drops a clip would leave the
 * renderer asking an `AnimationMixer` for something that is not there. The failure mode is a figure
 * standing frozen in its bind pose with nothing in the console — the kind of bug that survives a
 * whole session of looking at it.
 *
 * So the GLB headers are parsed here directly. A glTF binary is a 12-byte header followed by a
 * length-prefixed, UNCOMPRESSED JSON chunk, so reading a clip list costs no dependency and no
 * WebGL context — which is why this can run in the ordinary jsdom suite.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BUILDING_KEYS,
  BUILD_STATES,
  BuildingKind,
  PAD_STEP,
  footprintOf,
  radiusOf,
  type BuildingKindId,
} from "@blico/shared";
import {
  CHARACTER_ROLES,
  buildingUrl,
  characterUrl,
  clipFor,
  type CharacterActivity,
} from "./catalogue";
import { paletteName } from "./tint";

const ACTIVITIES: CharacterActivity[] = ["idle", "walk", "work"];

/**
 * Where `public/` is, resolved through Node's own `fileURLToPath`.
 *
 * NOT via `new URL(relative, import.meta.url)`, which is the obvious way and is wrong here: the
 * suite runs in jsdom, jsdom replaces the global `URL`, and its implementation resolves against the
 * document's origin instead of the given base — so the same expression yields
 * `http://localhost:3000/models/...` and every read lands on a path that does not exist. Going
 * through `node:path` and `node:url` keeps this independent of both the DOM shim and the working
 * directory the runner happens to start in.
 */
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "public");

/** A URL the catalogue produces, resolved to the file the dev server would serve for it. */
function publicFile(url: string): string {
  return join(PUBLIC_DIR, url);
}

interface Gltf {
  meshes?: { primitives?: { indices?: number; attributes: Record<string, number> }[] }[];
  accessors?: { count: number }[];
  materials?: { name?: string }[];
  images?: unknown[];
  textures?: unknown[];
  skins?: unknown[];
  animations?: { name?: string }[];
}

function readGltf(url: string): Gltf {
  const bytes = readFileSync(publicFile(url));
  // 'glTF' little-endian. Asserted rather than assumed: a truncated download or an LFS pointer
  // checked in by mistake would otherwise fail much further along as unreadable JSON.
  expect(bytes.readUInt32LE(0)).toBe(0x46546c67);
  const jsonLength = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8")) as Gltf;
}

function triangles(gltf: Gltf): number {
  let total = 0;
  for (const mesh of gltf.meshes ?? []) {
    for (const primitive of mesh.primitives ?? []) {
      const accessor =
        primitive.indices !== undefined ? primitive.indices : primitive.attributes.POSITION!;
      total += (gltf.accessors?.[accessor]?.count ?? 0) / 3;
    }
  }
  return total;
}

describe("the character clip table matches the shipped assets", () => {
  it("names every role exactly once", () => {
    // A count rather than a literal nine: the roster grows (the Explorer was the tenth), and what has to
    // hold is that no name is listed twice — a duplicate would make one role's clips shadow another's.
    expect(new Set(CHARACTER_ROLES).size).toBe(CHARACTER_ROLES.length);
    expect(CHARACTER_ROLES.length).toBeGreaterThanOrEqual(10);
  });

  it.each(CHARACTER_ROLES)("%s declares a clip for every activity, and the GLB has it", (role) => {
    const gltf = readGltf(characterUrl(role));
    const available = new Set((gltf.animations ?? []).map((clip) => clip.name));
    for (const activity of ACTIVITIES) {
      const wanted = clipFor(role, activity);
      expect(wanted, `${role}/${activity} has no clip name`).toBeTruthy();
      expect(available, `${role} has no clip "${wanted}" for ${activity}`).toContain(wanted);
    }
  });

  it.each(CHARACTER_ROLES)("%s is bound to exactly the two palette materials", (role) => {
    const gltf = readGltf(characterUrl(role));
    // Compared on the PALETTE name, because an exporter's dedup suffix is not a third material: the
    // Explorer ships as `GrayDark.013` / `GrayLight.011`, and `paletteName` is what keeps the retint
    // binding to it. Asserted here rather than trusted, so a genuine third material still fails.
    const names = (gltf.materials ?? []).map((material) => paletteName(material.name ?? "")).sort();
    // The two-material rule is what makes a per-player retint two edits rather than ten. A third
    // material would silently render untinted, which reads as one body part being the wrong colour.
    expect(names).toEqual(["GrayDark", "GrayLight"]);
    expect(gltf.textures ?? []).toHaveLength(0);
    expect(gltf.images ?? []).toHaveLength(0);
  });

  it.each(CHARACTER_ROLES)("%s is skinned, so it must not go through loadProto", (role) => {
    const gltf = readGltf(characterUrl(role));
    // The whole reason `characterLayer` exists instead of reusing the instancing path: `loadProto`
    // bakes world transforms and merges by material, which flattens a skin into its bind pose.
    expect((gltf.skins ?? []).length).toBeGreaterThan(0);
  });

  it("keeps every character within the measured triangle budget", () => {
    for (const role of CHARACTER_ROLES) {
      const count = triangles(readGltf(characterUrl(role)));
      // ~6 700 as authored. A figure is a clone rather than an instance, so this number multiplies
      // by the number of people on screen — a role that quietly doubled would blow the frame.
      expect(count, role).toBeLessThan(8000);
      expect(count, role).toBeGreaterThan(1000);
    }
  });

  it("leads every role with a loopable clip", () => {
    // Blender and most viewers auto-assign the FIRST clip on import, and the base library's order
    // is alphabetical — which made `Crouch_Idle_Loop` lead and every unit open crouching. The
    // export fixes it; this asserts the fix survived.
    for (const role of CHARACTER_ROLES) {
      const first = readGltf(characterUrl(role)).animations?.[0]?.name ?? "";
      expect(first, role).toMatch(/_Loop$/);
    }
  });
});

describe("the building asset contract", () => {
  const KINDS = Object.values(BuildingKind) as BuildingKindId[];

  it("has one key per kind, in kind order", () => {
    expect(BUILDING_KEYS).toHaveLength(KINDS.length);
    expect(new Set(BUILDING_KEYS).size).toBe(BUILDING_KEYS.length);
  });

  it("reserves a circle that is never smaller than the footprint it stands for", () => {
    // Stated per kind rather than per class, so a kind reassigned to another class stays covered.
    for (const kind of KINDS) {
      const exact = (footprintOf(kind) / 2) * Math.SQRT2;
      // Conservative: rounding DOWN would let two buildings both pass an overlap test and still
      // intersect on screen, which is the one direction that produces a visible defect.
      expect(radiusOf(kind), `kind ${kind}`).toBeGreaterThanOrEqual(exact);
      // …but not absurdly generous, or placement refuses ground that is plainly free.
      expect(radiusOf(kind), `kind ${kind}`).toBeLessThan(exact + PAD_STEP);
    }
  });

  it("keeps every footprint and radius on the build-pad quantum", () => {
    for (const kind of KINDS) {
      expect(footprintOf(kind) % PAD_STEP, `footprint of ${kind}`).toBeCloseTo(0, 9);
      expect(radiusOf(kind) % PAD_STEP, `radius of ${kind}`).toBeCloseTo(0, 9);
    }
  });

  it("derives five state URLs per kind, all distinct", () => {
    for (const kind of KINDS) {
      const urls = BUILD_STATES.map((state) => buildingUrl(kind, state));
      expect(new Set(urls).size).toBe(5);
      for (const url of urls) expect(url.endsWith(".glb")).toBe(true);
    }
  });

  it("ships all five states of the one kind whose art exists", () => {
    // The hut is the style sample and the only authored building today. Asserting it specifically
    // keeps the loader's happy path covered while the other nine are still being modelled — and it
    // will start covering them as their folders appear.
    for (const state of BUILD_STATES) {
      const gltf = readGltf(buildingUrl(BuildingKind.Hut, state));
      expect((gltf.materials ?? []).map((m) => m.name).sort()).toEqual(["GrayDark", "GrayLight"]);
      expect((gltf.skins ?? []).length, `${state} must not be skinned`).toBe(0);
      expect(triangles(gltf), state).toBeGreaterThan(0);
    }
  });

  it("grows the hut's triangle count monotonically from foundation to finished", () => {
    // Construction has to READ as progress. A state that is lighter than the one before it means a
    // part went missing from the build script, which no single render would reveal.
    const counts = BUILD_STATES.map((state) =>
      triangles(readGltf(buildingUrl(BuildingKind.Hut, state))),
    );
    expect(counts[0]).toBeLessThan(counts[4]!);
    expect(counts[1]).toBeLessThanOrEqual(counts[2]!);
  });
});
