import { footprintOf, radiusOf, type BuildingKindId } from "@blico/shared";

/**
 * Sitting a building on ground it does not level.
 *
 * A building takes the terrain as it finds it — settlement pads are still the only runtime elevation
 * change — so something has to decide how high its base goes and how far its plinth reaches down.
 * That is this, and it is the ONLY implementation: both the placed buildings and the placement ghost
 * go through it, so a preview stands exactly where the building it previews will.
 *
 * ## Four corners were not enough, and buildings floated
 *
 * The first version averaged the four footprint corners for the base and took their minimum for the
 * plinth. Four samples describe a plane, and eroded terrain is not one: a dip in the middle of an
 * edge, or anywhere inside the footprint, sits lower than every corner. The plinth stopped at the
 * lowest CORNER, the ground kept going down, and daylight showed underneath.
 *
 * `MAX_SITE_SPREAD` does not save it either — that rule bounds how much the four corners may differ
 * and says nothing about what the ground does between them.
 *
 * ## And the circle, not the box
 *
 * The base is averaged over the footprint, because that is the ground the building stands on. The
 * plinth depth is measured over the CIRCUMSCRIBED CIRCLE, because a building may be turned to any of
 * 24 angles: its rotated corners sweep that circle, and sampling only the axis-aligned box would miss
 * whichever ground the rotation actually put a corner over. Conservative in the one direction that
 * matters — too deep is invisible, too shallow is a floating building.
 */

/** Ground height at a world position — the match's single sampler. */
export type GroundAt = (x: number, z: number) => number;

export interface GroundFit {
  /** Base height: where the building's y = 0 goes. */
  y: number;
  /** Metres of plinth needed below `y` to reach the lowest ground it could show. */
  drop: number;
}

/**
 * Metres between samples.
 *
 * A PITCH, not a count, and that distinction was itself a bug. Sampling a fixed 5 × 5 grid meant a
 * 12 m warehouse got sampled every 4.25 m while a 4 m hut got every 1.5 m — so the biggest buildings,
 * which span the most ground and need the deepest plinth, were surveyed the most coarsely. Measured
 * against a rough heightfield, the warehouse's plinth stopped 0.35 m short of the ground: visible
 * daylight, and exactly the defect this is here to prevent.
 *
 * One metre bounds the error to the terrain's slope over a metre, which on a 16 m-cell heightfield is
 * a few centimetres — comfortably inside the plinth's own minimum depth.
 */
const SAMPLE_PITCH_M = 1;

/**
 * Extra depth added to the plinth, in metres.
 *
 * A grid cannot find the exact minimum of a curved surface, so the depth is padded rather than
 * trusted. The asymmetry makes this easy: extra depth is buried and invisible, while a shortfall of
 * even a few centimetres is a visible line of daylight under a wall. Measured worst-case sampling
 * error on rough terrain was ~0.16 m before this.
 */
export const PLINTH_MARGIN_M = 0.3;

/**
 * Steps across a span, so the pitch never exceeds `SAMPLE_PITCH_M`.
 *
 * Always EVEN, and that is not tidiness. An even count puts a sample exactly on the centre line of
 * each axis, which is where the extreme of the circle lies in the downhill direction — with an odd
 * count the lowest point of a uniform slope is between lattice rows and simply never sampled. The
 * warehouse, whose radius of 8.5 m gave 17 steps, floated 0.08 m on a plain hillside for exactly
 * this reason.
 */
function stepsFor(span: number): number {
  const steps = Math.max(4, Math.ceil(span / SAMPLE_PITCH_M));
  return steps % 2 === 0 ? steps : steps + 1;
}

export function fitToGround(
  kind: BuildingKindId,
  x: number,
  z: number,
  groundAt: GroundAt,
): GroundFit {
  const half = footprintOf(kind) / 2;
  const footSteps = stepsFor(2 * half);
  let sum = 0;
  let samples = 0;
  for (let i = 0; i <= footSteps; i++) {
    for (let j = 0; j <= footSteps; j++) {
      sum += groundAt(x - half + (2 * half * i) / footSteps, z - half + (2 * half * j) / footSteps);
      samples++;
    }
  }
  const y = sum / samples;

  const radius = radiusOf(kind);
  const ringSteps = stepsFor(2 * radius);
  // Starts at the base rather than at Infinity, so ground ABOVE the base never produces a negative
  // depth — the plinth only ever reaches down.
  let lowest = y;
  for (let i = 0; i <= ringSteps; i++) {
    for (let j = 0; j <= ringSteps; j++) {
      const ox = -radius + (2 * radius * i) / ringSteps;
      const oz = -radius + (2 * radius * j) / ringSteps;
      if (ox * ox + oz * oz > radius * radius) continue;
      const height = groundAt(x + ox, z + oz);
      if (height < lowest) lowest = height;
    }
  }
  // The margin goes on unconditionally, including on flat ground, where it simply sinks the plinth a
  // little. Cheaper than deciding when it is needed, and there is no case where it hurts.
  return { y, drop: y - lowest + PLINTH_MARGIN_M };
}
