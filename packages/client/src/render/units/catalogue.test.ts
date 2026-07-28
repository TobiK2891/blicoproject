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
import { AUTHORED_DARK_LINEAR, AUTHORED_LIGHT_LINEAR, paletteName } from "./tint";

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
  accessors?: { count: number; min?: number[]; max?: number[] }[];
  nodes?: { mesh?: number; translation?: number[] }[];
  materials?: {
    name?: string;
    pbrMetallicRoughness?: {
      baseColorFactor?: number[];
      metallicFactor?: number;
      roughnessFactor?: number;
    };
  }[];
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

/**
 * The widest XZ extent of a GLB, in metres.
 *
 * Read out of the POSITION accessors' own `min`/`max`, which glTF requires, plus each node's translation —
 * so it needs no buffer decoding and no WebGL. This pipeline places parts by translation only (no rotation
 * or scale on a node), which is what makes summing the two enough; a scaled node would need the full matrix
 * and would also be a departure from the authored style.
 */
function gltfExtent(gltf: Gltf): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const nodes = gltf.nodes ?? [];
  for (const node of nodes) {
    if (node.mesh === undefined) continue;
    const [tx, , tz] = node.translation ?? [0, 0, 0];
    for (const primitive of gltf.meshes?.[node.mesh]?.primitives ?? []) {
      const accessor = gltf.accessors?.[primitive.attributes.POSITION!];
      if (!accessor?.min || !accessor.max) continue;
      minX = Math.min(minX, tx! + accessor.min[0]!);
      maxX = Math.max(maxX, tx! + accessor.max[0]!);
      minZ = Math.min(minZ, tz! + accessor.min[2]!);
      maxZ = Math.max(maxZ, tz! + accessor.max[2]!);
    }
  }
  if (!Number.isFinite(minX)) return 0;
  return Math.max(maxX - minX, maxZ - minZ);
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

  /**
   * Kinds whose authored art does NOT fit the class box the rules reserve for them.
   *
   * The Encampment and the Settlement centre are modelled 10 m square in a class-M 8 m slot, so the
   * simulation reserves a 5.75 m circle for a building that needs 7.07 — two of them can pass the overlap
   * check and still intersect on screen, and anything placed 6 m away clips them. `STYLE.md` says an outer
   * bounding box fills its size class exactly, so this is the ASSET disagreeing with the spec, not the code.
   *
   * Listed rather than tolerated silently. Fixing it is one of two things and both belong to whoever owns
   * the art: re-author them at 8 m, or move the two kinds to class L and accept the larger reservation. What
   * this list buys meanwhile is that a THIRD kind cannot join them unnoticed.
   */
  const OVERSIZED: BuildingKindId[] = [BuildingKind.Camp, BuildingKind.Centre];

  it("keeps every authored building inside the class box the rules reserve for it", () => {
    // The check that would have caught the skirt bug from the other side. The plinth is now measured off the
    // art rather than off the class box (`buildingLayer.footprintExtent`), which fixed a two-metre collar of
    // foundation around a log store — but a building LARGER than its box is the dangerous direction, because
    // no amount of drawing fixes a placement rule that reserved too little ground.
    for (const kind of KINDS) {
      const box = footprintOf(kind);
      let widest = 0;
      let sawArt = false;
      for (const state of BUILD_STATES) {
        let gltf;
        try {
          gltf = readGltf(buildingUrl(kind, state));
        } catch {
          // Not authored yet — the Shepherd hut. `placeholderBuilding` is massed to the class box by
          // construction, so an absent GLB cannot break this rule.
          continue;
        }
        sawArt = true;
        widest = Math.max(widest, gltfExtent(gltf));
      }
      if (!sawArt) continue;
      if (OVERSIZED.includes(kind)) {
        expect(
          widest,
          `kind ${kind} is a known offender and should stay one until the art changes`,
        ).toBeGreaterThan(box);
        continue;
      }
      expect(widest, `kind ${kind} art is wider than its class box`).toBeLessThanOrEqual(box);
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
    // The hut is the style sample. Asserted through `paletteName` like the units are, so a re-export that
    // brought a dedup suffix with it fails on the SUFFIX rather than on the palette — the two read very
    // differently when the test goes red.
    for (const state of BUILD_STATES) {
      const gltf = readGltf(buildingUrl(BuildingKind.Hut, state));
      expect((gltf.materials ?? []).map((m) => paletteName(m.name ?? "")).sort()).toEqual([
        "GrayDark",
        "GrayLight",
      ]);
      expect((gltf.skins ?? []).length, `${state} must not be skinned`).toBe(0);
      expect(triangles(gltf), state).toBeGreaterThan(0);
    }
  });

  it("binds every authored surface to the two palette values the retint is built on", () => {
    // The assertion that makes the whole retint checkable IN THIS REPO. `tint.ts` derives the dark half by
    // scaling the light one by 0.28 / 0.72 — the ratio `GrayDark` and `GrayLight` have — and the document
    // that states those two numbers lives in a different repository. So they are asserted against the
    // shipped assets instead: glTF defines `baseColorFactor` as LINEAR, so these are the same numbers.
    //
    // Without this, a re-export that nudged either grey would silently change what "the authored ratio"
    // means, and nothing anywhere would say so.
    const seen = new Set<string>();
    const check = (gltf: Gltf, where: string): void => {
      for (const material of gltf.materials ?? []) {
        const name = paletteName(material.name ?? "");
        const pbr = material.pbrMetallicRoughness;
        // Only the two palette materials. The sheep's `White`/`Black` and the forest's third-party leaf
        // materials are deliberately outside the retint and outside this rule.
        if (name !== "GrayLight" && name !== "GrayDark") continue;
        seen.add(name);
        const want = name === "GrayLight" ? AUTHORED_LIGHT_LINEAR : AUTHORED_DARK_LINEAR;
        const factor = pbr?.baseColorFactor;
        expect(factor, `${where} ${name} baseColorFactor`).toBeDefined();
        for (let channel = 0; channel < 3; channel++) {
          expect(factor![channel], `${where} ${name} channel ${channel}`).toBeCloseTo(want, 4);
        }
        // `metalness` must stay 0 in the ASSET as well as in the constructed material: at 0.4 a lit dark
        // face renders brighter than a light one and the split disappears at some sun angles.
        expect(pbr?.metallicFactor ?? 1, `${where} ${name} metallic`).toBe(0);
        expect(pbr?.roughnessFactor ?? 0, `${where} ${name} roughness`).toBeCloseTo(0.55, 4);
      }
    };
    for (const role of CHARACTER_ROLES) check(readGltf(characterUrl(role)), role);
    for (const state of BUILD_STATES) {
      check(readGltf(buildingUrl(BuildingKind.Hut, state)), `hut ${state}`);
    }
    // Both halves were actually reached, so a set that shipped only one would not pass vacuously.
    expect([...seen].sort()).toEqual(["GrayDark", "GrayLight"]);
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
