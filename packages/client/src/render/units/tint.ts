import { Color, MeshStandardMaterial } from "three";

/**
 * Recolouring the authored set in a player's colour.
 *
 * The whole asset set is bound to exactly two material names, and this module is the retint. It lives
 * apart from the two layers that need it because characters find their materials by walking a skinned
 * hierarchy while buildings find theirs in a merged submesh list, and only the colour maths is common —
 * which is also the part worth having exactly one copy of.
 *
 * ## Which name means what, and it is not the same on both
 *
 * On a BUILDING, `GrayLight` is walls, gables and — on a store — the goods inside; `GrayDark` is the roof,
 * the timber frame, the foundation and the doors.
 *
 * On a CHARACTER the split is not "walls and trim" at all: `GrayLight` is the entire mannequin body, and
 * `GrayDark` is every garment and prop — tunic, belt, boots, hat, and the axe or scythe or rod. So the
 * light half is skin and the dark half is clothing, which is the opposite of what "light = the big
 * enclosing surface" suggests. Both halves carry the owner's colour, so the distinction no longer changes
 * what is tinted — but it decides what a change to either number LOOKS like, which is why it is written
 * down here rather than discovered from a screenshot.
 */

/** Names the asset set binds every surface to. */
export const LIGHT_MATERIAL = "GrayLight";
export const DARK_MATERIAL = "GrayDark";

/**
 * A material's palette name, with an exporter's dedup suffix removed.
 *
 * glTF exporters append `.001`, `.013` and so on when two materials would otherwise share a name, and
 * the Explorer arrived carrying `GrayDark.013` / `GrayLight.011`. Both layers bind by NAME — "is this the
 * dark half of the palette?" — so an unstripped suffix does not fail loudly. It fails quietly: every
 * surface misses the dark branch and the whole figure comes out in the light shade, so the two-tone split
 * the set is built on disappears and a villager is one flat silhouette.
 *
 * Anchored at the END and digits only, so a future `GrayLightBlue` is still a third material and still
 * reads as one rather than being silently folded into the palette.
 */
export function paletteName(name: string): string {
  return name.replace(/\.\d+$/, "");
}

/**
 * The authored palette, in LINEAR values, as every shipped GLB carries them.
 *
 * glTF defines `pbrMetallicRoughness.baseColorFactor` as linear, and `catalogue.test.ts` asserts these two
 * numbers against the actual asset files. That matters more than it looks: the style spec that states them
 * lives in a different repository, so a rule checked only against a document nobody here can open is a rule
 * that drifts the first time somebody re-exports a building.
 */
export const AUTHORED_LIGHT_LINEAR = 0.72;
export const AUTHORED_DARK_LINEAR = 0.28;

/**
 * How far the light material is pushed toward its owner's colour.
 *
 * At true metric scale a villager is 1.60 m and a hut 4 m, so both are small on screen and team colour has
 * to be strong to be read at all. Mixing a quarter of the linen back in keeps a colour from going fully
 * saturated, which at this scale reads as plastic.
 *
 * This constant used to carry the claim that taking it to 1.0 would collapse the two-tone split. That was
 * never true, and it is worth correcting rather than deleting: measured against the shipped behaviour, the
 * split at strength 1.0 was 2.49 : 1 to 6.70 : 1 across the palette — narrower, never collapsed and never
 * inverted. What the split actually depended on was the dark half being a FIXED grey, which is exactly what
 * changed below.
 */
export const TINT_STRENGTH = 0.75;

/**
 * The palette's own tonal split, and now the whole of the dark half.
 *
 * `GrayDark` used to be a fixed `0x4a4a4a` for every player, so the split between the two halves depended
 * on how bright the owner's colour happened to be: measured over the eight palette entries it ran from
 * 4.05 : 1 (purple) to 7.21 : 1 (gold). Scaling the light half by the ratio the assets were authored at
 * replaces that with a uniform **2.571 : 1** — the same relationship `GrayLight` and `GrayDark` have on
 * every GLB in the set.
 *
 * The visible consequence, stated because it is the thing a reviewer will want to undo: roofs, tunics and
 * plinths get LIGHTER, because 0.389 of a tinted colour is brighter than a flat charcoal. That is the cost
 * of the dark half being a colour rather than a grey, and this is the one number to tune if the set reads
 * too pale. The tests assert the RATIO rather than the eight results, so tuning it is one edit.
 */
export const DARK_RATIO = AUTHORED_DARK_LINEAR / AUTHORED_LIGHT_LINEAR;

/**
 * The linen the tint is mixed against.
 *
 * Constructed once at module load, which matters: `Color` converts sRGB into the renderer's working space
 * on construction, so mixing against this is a mix in ONE space. Lerping against hand-written 0..1 triples
 * instead is the classic way to get a tint that looks correct while developing and washed out in a
 * colour-managed build.
 */
const LINEN = new Color(0xd0cbc0);

/** The light half of a player's pair: walls on a building, the body on a person. */
export function playerLight(colour: number): Color {
  return new Color().setHex(colour).lerp(LINEN, 1 - TINT_STRENGTH);
}

/** The dark half: roof, timber and foundation on a building; every garment and prop on a person. */
export function playerDark(colour: number): Color {
  // `multiplyScalar` is a LINEAR scale, because `Color` stores the working space — which is what makes this
  // exactly the ratio the assets were authored at rather than a guess that looks similar. Scaling the LIGHT
  // half rather than the raw hex keeps both halves on the same hue by construction: a common scale of all
  // three channels is an affine map of the encoded triple, and HSL hue is invariant under one.
  return playerLight(colour).multiplyScalar(DARK_RATIO);
}

export interface MaterialPair {
  /** Walls and bodies, in the owner's colour. */
  light: MeshStandardMaterial;
  /** Roofs, timber and clothing — the owner's colour at the palette's own ratio. */
  dark: MeshStandardMaterial;
}

/**
 * Surface values the style spec binds the entire asset set to.
 *
 * `metalness` must stay 0. At 0.4 — which the predecessor's set used harmlessly on mid-value sepia — a
 * directly lit dark face picks up enough specular to render BRIGHTER than the light one, and the tonal
 * split that the two-material palette exists for disappears at some sun angles.
 */
const SPEC = { metalness: 0, roughness: 0.55 } as const;

/**
 * Build one owner's material pair from the spec rather than by cloning a loaded asset.
 *
 * Constructing beats cloning here for two reasons. It is **order-independent**: a building whose GLB has
 * not arrived yet, or which will only ever be a procedural placeholder, gets exactly the same materials as
 * a finished one, so nothing downstream has to ask which it is. And it is **safe to do**, because the style
 * spec allows no material property beyond the base colour — so there is nothing on the authored material
 * worth carrying over.
 *
 * `flatShading` stays off deliberately: both the authored GLBs and the placeholder geometry already carry
 * per-face normals, so flat shading falls out of the mesh rather than needing the material to force it —
 * and forcing it would flatten any future smooth-shaded asset.
 */
export function playerPair(owner: number, colour: number): MaterialPair {
  const light = new MeshStandardMaterial({ ...SPEC, color: playerLight(colour) });
  light.name = `${LIGHT_MATERIAL}#${owner}`;
  const dark = new MeshStandardMaterial({ ...SPEC, color: playerDark(colour) });
  dark.name = `${DARK_MATERIAL}#${owner}`;
  return { light, dark };
}

/** Release a pair, without double-disposing the fallback case where both are the same object. */
export function disposePair(pair: MaterialPair): void {
  pair.light.dispose();
  if (pair.dark !== pair.light) pair.dark.dispose();
}
