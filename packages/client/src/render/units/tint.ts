import { Color, MeshStandardMaterial, type Material } from "three";

/**
 * Recolouring the authored set in a player's colour.
 *
 * The whole asset set is bound to exactly two material names — `GrayLight` for walls, gables and
 * tunics, `GrayDark` for roofs, timber, foundations and boots. That constraint exists in
 * `STYLE.md` precisely so the set can be retinted, and this module is the retint. It lives apart
 * from the two layers that need it because characters find their materials by walking a skinned
 * hierarchy while buildings find theirs in a merged submesh list, and only the colour maths is
 * common — which is also the part worth having exactly one copy of.
 */

/** Names the asset set binds every surface to. */
export const TINTED_MATERIAL = "GrayLight";
export const NEUTRAL_MATERIAL = "GrayDark";

/**
 * A material's palette name, with an exporter's dedup suffix removed.
 *
 * glTF exporters append `.001`, `.013` and so on when two materials would otherwise share a name, and
 * the Explorer arrived carrying `GrayDark.013` / `GrayLight.011`. Since both layers bind by NAME —
 * "is this the dark half of the palette?" — an unstripped suffix does not fail loudly. It fails
 * quietly and completely: every surface misses the neutral branch, so the figure's boots, hair and
 * belt come out in the player colour along with its tunic and the two-tone split the whole set is
 * built on disappears.
 *
 * Anchored at the END and digits only, so a future `GrayLightBlue` is still a third material and
 * still reads as one rather than being silently folded into the palette.
 */
export function paletteName(name: string): string {
  return name.replace(/\.\d+$/, "");
}

/**
 * How far the light material is pushed toward its owner's colour.
 *
 * At true metric scale a villager is 1.60 m and a hut 4 m, so both are small on screen and team
 * colour has to be strong to be read at all. Taken to 1.0 though, the asset's two-tone split
 * collapses: walls and roof stop separating tonally and the silhouette turns into one lozenge.
 * Mixing a quarter of the linen back in is what keeps the roof reading as a roof.
 */
export const TINT_STRENGTH = 0.75;

/**
 * The linen the tint is mixed against.
 *
 * Constructed once at module load, which matters: `Color` converts sRGB into the renderer's
 * working space on construction, so mixing against this is a mix in ONE space. Lerping against
 * hand-written 0..1 triples instead is the classic way to get a tint that looks correct while
 * developing and washed out in a colour-managed build.
 */
const LINEN = new Color(0xd0cbc0);

/** A player's wall/tunic colour. */
export function playerTint(colour: number): Color {
  return new Color().setHex(colour).lerp(LINEN, 1 - TINT_STRENGTH);
}

export interface MaterialPair {
  /** Walls and tunics, in the owner's colour. */
  tinted: Material;
  /** Roof, timber and boots — never tinted, so the tonal split survives. */
  neutral: Material;
}

/**
 * Surface values the style spec binds the entire asset set to.
 *
 * `metalness` must stay 0. At 0.4 — which the predecessor's set used harmlessly on mid-value
 * sepia — a directly lit `GrayDark` face picks up enough specular to render BRIGHTER than
 * `GrayLight`, and the tonal split that the two-material palette exists for disappears at some
 * sun angles.
 */
const SPEC = { metalness: 0, roughness: 0.55 } as const;

/**
 * Build one owner's material pair from the spec rather than by cloning a loaded asset.
 *
 * Constructing beats cloning here for two reasons. It is **order-independent**: a building whose
 * GLB has not arrived yet, or which will only ever be a procedural placeholder, gets exactly the
 * same materials as a finished one, so nothing downstream has to ask which it is. And it is
 * **safe to do**, because the style spec allows no material property beyond the base colour — so
 * there is nothing on the authored material worth carrying over.
 *
 * `flatShading` stays off deliberately: both the authored GLBs and the placeholder geometry
 * already carry per-face normals, so flat shading falls out of the mesh rather than needing the
 * material to force it — and forcing it would flatten any future smooth-shaded asset.
 */
export function playerPair(owner: number, colour: number): MaterialPair {
  const tinted = new MeshStandardMaterial({ ...SPEC, color: playerTint(colour) });
  tinted.name = `${TINTED_MATERIAL}#${owner}`;
  const neutral = new MeshStandardMaterial({ ...SPEC, color: NEUTRAL_COLOUR });
  neutral.name = `${NEUTRAL_MATERIAL}#${owner}`;
  return { tinted, neutral };
}

/** `GrayDark` — roof, timber, foundation, boots. Never tinted. */
const NEUTRAL_COLOUR = 0x4a4a4a;

/** Release a pair, without double-disposing the fallback case where both are the same object. */
export function disposePair(pair: MaterialPair): void {
  pair.tinted.dispose();
  if (pair.neutral !== pair.tinted) pair.neutral.dispose();
}
