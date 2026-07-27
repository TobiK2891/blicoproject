import { BoxGeometry, MeshStandardMaterial, type BufferGeometry } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { CLASS_FOOTPRINT, CLASS_RIDGE, type BuildState, type SizeClassId } from "@blico/shared";
import type { ModelProto } from "../core/models";
import { NEUTRAL_MATERIAL, TINTED_MATERIAL } from "./tint";

/**
 * The stand-in a building wears until its art is authored.
 *
 * Nine of the ten kinds have no GLB yet, and the economy has to be buildable and testable before
 * they arrive. So `BuildingLayer` falls back to this, and the fallback is deliberately not a
 * featureless block: it masses to the kind's real class box and it CHANGES SHAPE across the five
 * construction states, so the construction sequence — the thing that is easiest to get subtly
 * wrong — is verifiable for every kind from the first day rather than only for the hut.
 *
 * It also stays useful after the art lands, as the honest failure mode for a GLB that is missing
 * or broken. That is the same reasoning `settlerProto.ts` gave for building the settler group as
 * geometry: zero bytes, no licence row, per-player tint for free, and it *looks* like a
 * placeholder, which is truthful about what it is.
 *
 * Materials are named `GrayLight` and `GrayDark` to match the authored set exactly, so the tint
 * path in `tint.ts` treats a placeholder and a finished asset identically — one code path, and no
 * "is this real art" branch anywhere downstream.
 */

/**
 * How tall each state stands, as a fraction of the class ridge.
 *
 * Chosen so the five states are distinguishable at a glance from a normal camera distance: a
 * foundation is a slab, and each step is a clear jump rather than a smooth ramp.
 */
const STATE_HEIGHT: Record<BuildState, number> = {
  foundation: 0.1,
  stage1: 0.35,
  stage2: 0.62,
  stage3: 0.85,
  finished: 1,
};

/** Wall thickness of the hollow ring used for the unfinished states, in metres. */
const WALL = 0.35;

function merge(parts: BufferGeometry[]): BufferGeometry {
  const merged = mergeGeometries(parts, false);
  if (merged) {
    for (const part of parts) if (part !== merged) part.dispose();
    return merged;
  }
  return parts[0]!;
}

/** Four wall slabs enclosing a footprint, leaving the interior open. */
function wallRing(edge: number, height: number, base: number): BufferGeometry[] {
  const half = edge / 2;
  const out: BufferGeometry[] = [];
  for (const [sx, sz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const along = sx !== 0 ? WALL : edge;
    const across = sx !== 0 ? edge : WALL;
    const slab = new BoxGeometry(along, height, across);
    slab.translate(sx * (half - WALL / 2), base + height / 2, sz * (half - WALL / 2));
    out.push(slab);
  }
  return out;
}

/**
 * Build one placeholder state for a size class.
 *
 * Returned in `ModelProto` form so it drops into the same instancing path a loaded GLB uses —
 * `BuildingLayer` never learns which it got.
 *
 * The caller owns the geometries and materials and must dispose them.
 */
export function placeholderBuilding(sizeClass: SizeClassId, state: BuildState): ModelProto {
  const edge = CLASS_FOOTPRINT[sizeClass];
  /**
   * Total height this state stands to, PLINTH INCLUDED.
   *
   * Total rather than "height above the plinth", which the first version used and which pushed
   * the finished class-L placeholder 0.4 m past its class ridge — caught by the class-box test,
   * and exactly the kind of overshoot that makes a placeholder overlap a neighbour the
   * simulation says fits.
   */
  const top = CLASS_RIDGE[sizeClass] * STATE_HEIGHT[state];

  const tinted: BufferGeometry[] = [];
  const neutral: BufferGeometry[] = [];

  // Plinth, on every state. `GrayDark`, matching the authored set's foundation idiom. Capped
  // against `top` as well as absolutely, so the thinnest state is still a slab and not just plinth.
  const plinthHeight = Math.min(0.4, top * 0.6);
  const plinth = new BoxGeometry(edge, plinthHeight, edge);
  plinth.translate(0, plinthHeight / 2, 0);
  neutral.push(plinth);

  const post = Math.min(0.34, edge * 0.085);
  // What crowns this state, so the body beneath can be sized to leave room for it. Deriving the
  // body from `top` and then adding a beam on top is what broke the ridge bound.
  const crown = state === "stage3" ? WALL : state === "stage1" ? post / 2 : 0;
  const body = Math.max(0.05, top - plinthHeight - crown);

  if (state === "foundation") {
    // Corner footings on a levelled plot — a site, not a building.
    const footing = Math.min(0.9, edge * 0.22);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const stone = new BoxGeometry(footing, plinthHeight + body, footing);
        stone.translate(
          sx * (edge / 2 - footing / 2),
          (plinthHeight + body) / 2,
          sz * (edge / 2 - footing / 2),
        );
        neutral.push(stone);
      }
    }
  } else if (state === "stage1") {
    // Corner posts and a ring beam: the frame is up, nothing is enclosed.
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const column = new BoxGeometry(post, body, post);
        column.translate(sx * (edge / 2 - post), plinthHeight + body / 2, sz * (edge / 2 - post));
        neutral.push(column);
      }
    }
    for (const beam of wallRing(edge - post, post, plinthHeight + body - post / 2)) {
      neutral.push(beam);
    }
  } else if (state === "finished") {
    // Solid walls plus a hipped roof. Only the finished state closes the box.
    const wallTop = body * 0.68;
    const walls = new BoxGeometry(edge, wallTop, edge);
    walls.translate(0, plinthHeight + wallTop / 2, 0);
    tinted.push(walls);
    // A tapered box reads as a hipped roof and needs no cone, so it merges with everything else.
    const roof = new BoxGeometry(edge, body - wallTop, edge * 0.55);
    roof.translate(0, plinthHeight + wallTop + (body - wallTop) / 2, 0);
    neutral.push(roof);
  } else {
    // stage2 and stage3: a hollow ring, so the frame and the interior stay readable — the same
    // reason the authored set uses a wall ring for its open states rather than a solid box.
    for (const slab of wallRing(edge, body, plinthHeight)) tinted.push(slab);
    if (state === "stage3") {
      // A ridge beam laid across, so "closing up" reads differently from "walls going up".
      const beam = new BoxGeometry(edge, WALL, WALL);
      beam.translate(0, plinthHeight + body + WALL / 2, 0);
      neutral.push(beam);
    }
  }

  const tintedMaterial = new MeshStandardMaterial({
    // 0.72 linear grey, the value the style spec binds `GrayLight` to. Set here so an untinted
    // placeholder looks like the authored set rather than like default white.
    color: 0xb8b8b8,
    roughness: 0.55,
    metalness: 0,
    flatShading: true,
  });
  tintedMaterial.name = TINTED_MATERIAL;
  const neutralMaterial = new MeshStandardMaterial({
    color: 0x4a4a4a,
    roughness: 0.55,
    metalness: 0,
    flatShading: true,
  });
  neutralMaterial.name = NEUTRAL_MATERIAL;

  const submeshes: ModelProto["submeshes"] = [];
  if (tinted.length > 0) submeshes.push({ geometry: merge(tinted), material: tintedMaterial });
  else tintedMaterial.dispose();
  if (neutral.length > 0) submeshes.push({ geometry: merge(neutral), material: neutralMaterial });
  else neutralMaterial.dispose();

  // MEASURED, not predicted. `loadProto` measures its bounding box for the same reason, and the
  // arithmetic version of this line was wrong for three of the five states — it forgot whatever
  // crowned them. Anything scaling by `proto.height` would have silently rescaled those.
  let measured = 0;
  for (const sub of submeshes) {
    sub.geometry.computeBoundingBox();
    const max = sub.geometry.boundingBox!.max.y;
    if (max > measured) measured = max;
  }
  return { submeshes, height: Math.max(0.001, measured) };
}
