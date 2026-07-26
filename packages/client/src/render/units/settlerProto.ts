import {
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  MeshStandardMaterial,
  type BufferGeometry,
} from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { ModelProto } from "../core/models";

/**
 * The settler-group placeholder: a hand-cart with three figures behind it.
 *
 * ## Why procedural and not an asset
 *
 * The predecessor has `units/citizen.glb` (1 197 564 bytes, Poly Pizza CC-BY) and it
 * is the wrong thing to reach for here. It is SKINNED, and `loadProto` bakes world
 * transforms and merges by material — so it would import a static bind pose plus a
 * licence obligation that `public/models/CREDITS.md` requires in the same commit.
 * Building the shape costs eighty lines, zero bytes and no attribution row, it tints
 * per player for free, and it *looks* like a placeholder, which is honest about what
 * it is. Swapping in real art later changes this one function.
 *
 * ## Two submeshes, on purpose
 *
 * The player's colour has to read at a glance from several hundred metres, so it goes
 * on the figures and the cart body while wheels and shafts stay neutral dark. Two
 * materials means two instanced draws per player colour — sixteen for a full eight-
 * player match, which is nothing next to the terrain's hundreds.
 *
 * ## Scale
 *
 * Built in arbitrary units with its base at y = 0; `buildInstances` scales it by
 * `targetHeight / proto.height`. The caller asks for ~7 m, which is deliberately not
 * naturalistic — a 1.8 m human is sub-pixel on an 8 km map, and anything smaller than
 * half a 16 m cell is hard to acquire with the mouse. Verify by screenshot at all
 * three map sizes rather than trusting that arithmetic.
 */

/** Reference height of the built shape, in its own units. */
const UNIT_HEIGHT = 2.2;

/**
 * Merge a group of primitives into one geometry.
 *
 * Every three.js primitive carries position, normal and uv, so they merge without
 * stripping attributes — unlike the glTF path in `models.ts`, which has to reduce to
 * position+normal because model authors are inconsistent.
 */
function merge(parts: BufferGeometry[]): BufferGeometry {
  const merged = mergeGeometries(parts, false);
  if (merged) {
    for (const p of parts) if (p !== merged) p.dispose();
    return merged;
  }
  // A failed merge would mean mismatched attributes, which cannot happen for
  // primitives — but returning one part beats returning nothing.
  return parts[0]!;
}

/** One standing figure: tapered body plus a head, placed at (x, z). */
function figure(x: number, z: number, scale: number): BufferGeometry[] {
  const bodyHeight = 1.5 * scale;
  const body = new CylinderGeometry(0.16 * scale, 0.26 * scale, bodyHeight, 7);
  body.translate(x, bodyHeight / 2, z);
  const head = new ConeGeometry(0.19 * scale, 0.42 * scale, 7);
  head.translate(x, bodyHeight + 0.19 * scale, z);
  return [body, head];
}

/**
 * Build the settler-group proto in a player's colour.
 *
 * Returns the `ModelProto` shape so it drops straight into the existing instancing
 * machinery — same geometry/material grouping and the same `buildInstances` path the
 * scatter layer uses, rather than a second way of drawing things.
 *
 * The caller owns the returned geometries and materials and must dispose them.
 */
export function createSettlerProto(color: number): ModelProto {
  const tinted: BufferGeometry[] = [];
  const neutral: BufferGeometry[] = [];

  // Cart bed, sitting forward of the group and slightly raised on its wheels.
  const bed = new BoxGeometry(1.1, 0.3, 0.75);
  bed.translate(0, 0.52, -0.5);
  tinted.push(bed);

  // A low canopy hoop, which is what makes the silhouette read as a cart rather than
  // a crate at distance.
  const hoop = new CylinderGeometry(0.42, 0.42, 0.7, 9, 1, true, 0, Math.PI);
  hoop.rotateZ(Math.PI / 2);
  hoop.translate(0, 0.67, -0.5);
  tinted.push(hoop);

  // Wheels and shafts stay neutral so the tint stays legible.
  for (const side of [-1, 1]) {
    const wheel = new CylinderGeometry(0.34, 0.34, 0.12, 10);
    wheel.rotateX(Math.PI / 2);
    wheel.translate(side * 0.42, 0.34, -0.5);
    neutral.push(wheel);
  }
  const shaft = new BoxGeometry(0.08, 0.08, 0.9);
  shaft.translate(0, 0.5, 0.35);
  neutral.push(shaft);

  // Three figures, staggered so the group is not a symmetric block.
  tinted.push(...figure(-0.38, 0.55, 1));
  tinted.push(...figure(0.36, 0.7, 0.94));
  tinted.push(...figure(0.02, 1.0, 0.88));

  // `flatShading` suits the faceted look the terrain material already uses on rock,
  // and it costs nothing at this triangle count.
  const tintedMaterial = new MeshStandardMaterial({
    color,
    roughness: 0.62,
    metalness: 0,
    flatShading: true,
  });
  const neutralMaterial = new MeshStandardMaterial({
    color: 0x3a3630,
    roughness: 0.8,
    metalness: 0,
    flatShading: true,
  });

  return {
    submeshes: [
      { geometry: merge(tinted), material: tintedMaterial },
      { geometry: merge(neutral), material: neutralMaterial },
    ],
    height: UNIT_HEIGHT,
  };
}

/**
 * The settlement placeholder: a plinth with a pitched roof, for a founded settlement.
 *
 * Lives beside the settler for the same reasons — no bytes, no licence, per-player
 * tint. Sized to read from the air at ~12 m; it sits on a levelled build pad, so
 * unlike a unit it does not need to cope with sloped ground.
 */
export function createSettlementProto(color: number): ModelProto {
  const tinted: BufferGeometry[] = [];
  const neutral: BufferGeometry[] = [];

  const walls = new BoxGeometry(1.5, 0.9, 1.2);
  walls.translate(0, 0.45, 0);
  tinted.push(walls);

  // A four-sided pyramid reads as a roof and needs no UV work.
  const roof = new ConeGeometry(1.15, 0.7, 4);
  roof.rotateY(Math.PI / 4);
  roof.translate(0, 1.25, 0);
  tinted.push(roof);

  const base = new BoxGeometry(1.9, 0.16, 1.6);
  base.translate(0, 0.08, 0);
  neutral.push(base);

  const post = new CylinderGeometry(0.07, 0.07, 1.6, 7);
  post.translate(0.85, 0.8, 0.7);
  neutral.push(post);

  const tintedMaterial = new MeshStandardMaterial({
    color,
    roughness: 0.6,
    metalness: 0,
    flatShading: true,
  });
  const neutralMaterial = new MeshStandardMaterial({
    color: 0x4a453d,
    roughness: 0.85,
    metalness: 0,
    flatShading: true,
  });

  return {
    submeshes: [
      { geometry: merge(tinted), material: tintedMaterial },
      { geometry: merge(neutral), material: neutralMaterial },
    ],
    height: 1.6,
  };
}

/** Release a proto's geometries and materials. */
export function disposeProto(proto: ModelProto): void {
  for (const s of proto.submeshes) {
    s.geometry.dispose();
    s.material.dispose();
  }
}
