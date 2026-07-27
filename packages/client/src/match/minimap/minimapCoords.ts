/**
 * The minimap's coordinate mapping, in exactly one place.
 *
 * North-up, with **+z pointing down**. That matches `createEditCamera`'s `cam.up.set(0, 0, -1)`, so the
 * minimap and the editor's top-down view agree — a minimap mirrored against the view it belongs to is
 * the kind of bug that survives for months because both halves look plausible alone.
 *
 * One function each way, and a round-trip test to half a pixel. Anything that needs the mapping calls
 * these; the moment a second copy exists, one of them will be the wrong one.
 */

export interface MinimapBox {
  /** Side length in CSS pixels. Square, because the map is. */
  size: number;
  /** World extent in metres, `extentOf(field)`. */
  extent: number;
}

export interface Pixel {
  px: number;
  py: number;
}

export function worldToMinimap(box: MinimapBox, x: number, z: number): Pixel {
  return { px: (x / box.extent) * box.size, py: (z / box.extent) * box.size };
}

export function minimapToWorld(box: MinimapBox, px: number, py: number): { x: number; z: number } {
  return { x: (px / box.size) * box.extent, z: (py / box.size) * box.extent };
}

/** Clamp a click to the map, so a drag off the edge still gives a legal target. */
export function clampToMap(extent: number, x: number, z: number): { x: number; z: number } {
  return {
    x: x < 0 ? 0 : x > extent ? extent : x,
    z: z < 0 ? 0 : z > extent ? extent : z,
  };
}
