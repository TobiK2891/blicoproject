import { UnitKind, type UnitKindId } from "@blico/shared";
import type { GroundSampler } from "../core/models";
import type { CharacterRole } from "./catalogue";
import type { FigureView } from "./characterLayer";

/**
 * Turning a unit into the people it is: fifteen for a settler party, one for an explorer.
 *
 * A settler party is ONE simulation unit — one position, one path, one selection target — and
 * fifteen figures on screen, three per family for the five families it carries. The split is the
 * point: the simulation stays as cheap as it was when the party was a single procedural cart, and
 * the renderer is where the party gains a body.
 *
 * ## Why fifteen figures and not a taller marker
 *
 * The first pass drew the party as a 7 m placeholder so it stayed clickable across an 8 km map.
 * That was the wrong trade once real art existed: at 7 m a villager towers over his own 4 m house,
 * and the whole authored set is built to true metres against a 0.25 m build quantum. So everything
 * is drawn at its authored size and the party is made findable by being a CROWD instead of a
 * giant — fifteen figures spread over ~9 m read at a distance where one 1.6 m figure does not.
 * Picking compensates separately, in screen space, which is where it always belonged.
 *
 * ## Every figure gets its own ground height
 *
 * Not the group's. Fifteen figures sharing one `y` on a slope leaves the downhill ones floating
 * and buries the uphill ones to the knee — and this terrain has 600 m of relief. Fifteen bilinear
 * samples per party per frame is nothing next to what it buys.
 */

/** Figures drawn per party — three per family, five families. */
export const SETTLER_FIGURES = 15;

/** Families a party carries, and therefore the housing a founded Camp must provide. */
export const SETTLER_FAMILIES = 5;

/**
 * Formation offsets in metres as `[forward, right]`, local to the direction of travel.
 *
 * Hand-placed rather than generated, in loose rows of one, two and then threes so the party reads
 * as a caravan with a leader rather than as a marching block. The irregularity is deliberate and
 * fixed: a *random* jitter would have to be stable per figure across frames anyway, so a table is
 * both simpler and easier to tune.
 *
 * The furthest figure sits ~4.4 m from the centre, inside the 6 m footprint radius the simulation
 * uses for separation — so the crowd never spills outside the space the simulation thinks it
 * occupies.
 */
const FORMATION: readonly (readonly [number, number])[] = [
  [3.6, 0.2],
  [2.1, -1.2],
  [2.4, 1.1],
  [0.8, 0],
  [0.6, -2],
  [1, 2.1],
  [-0.7, -1.1],
  [-0.5, 1.3],
  [-1, 3],
  [-2, 0.1],
  [-2.3, -2.2],
  [-1.8, 2],
  [-3.4, -0.9],
  [-3.6, 1.2],
  [-3.2, -2.6],
];

/**
 * Seconds of gait offset per figure.
 *
 * Fifteen figures on one clip at one time march in perfect lockstep, which reads as a rendering
 * bug rather than as discipline. A per-index offset is the entire fix; the value is deliberately
 * not a neat fraction of any clip length so the pattern does not re-align.
 */
const GAIT_STEP = 0.37;

/** Distance below which a unit counts as standing still, in metres per tick. */
const MOVING_EPSILON = 0.001;

export interface UnitView {
  id: number;
  owner: number;
  /**
   * Which kind, because it decides how many figures the unit IS.
   *
   * A party is a crowd of fifteen and an explorer is one person. Branching on the kind here is what
   * lets a second unit kind arrive without this file learning anything about the economy.
   */
  kind: UnitKindId;
  /** Position this tick. */
  x: number;
  z: number;
  /** Position last tick, for interpolation. */
  prevX: number;
  prevZ: number;
}

/**
 * Builds figure lists for settler parties, and remembers their facing.
 *
 * Stateful for one reason: a unit that stops has no direction of travel to derive a facing from,
 * and snapping it back to north on arrival is jarring. So the last real heading is kept.
 */
export class SettlerParties {
  private readonly lastYaw = new Map<number, number>();
  private readonly resolved = new Map<number, { x: number; y: number; z: number }>();
  private readonly figures: FigureView[] = [];

  /**
   * Interpolated group centres from the most recent `build`, keyed by unit id.
   *
   * What picking, selection rings and order markers aim at — the party as one thing, which is what
   * it is to the simulation and to the player.
   */
  get positions(): ReadonlyMap<number, { x: number; y: number; z: number }> {
    return this.resolved;
  }

  /**
   * Expand every unit into its figures.
   *
   * `units` must already be visibility-filtered. The returned array is reused between calls, so
   * the caller must consume it before the next `build` — which the frame loop does by handing it
   * straight to `CharacterLayer.update`.
   */
  build(units: readonly UnitView[], alpha: number, groundAt: GroundSampler): FigureView[] {
    this.figures.length = 0;
    this.resolved.clear();

    for (const unit of units) {
      const x = unit.prevX + (unit.x - unit.prevX) * alpha;
      const z = unit.prevZ + (unit.z - unit.prevZ) * alpha;
      this.resolved.set(unit.id, { x, y: groundAt(x, z), z });

      const dx = unit.x - unit.prevX;
      const dz = unit.z - unit.prevZ;
      const moving = dx * dx + dz * dz > MOVING_EPSILON * MOVING_EPSILON;
      const yaw = this.yawFor(unit.id, dx, dz, moving);
      // Trigonometry is fine here: CLAUDE.md invariant 4 restricts SIMULATION maths, and a facing
      // is not simulation state — no rule reads it.
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);

      // A party is a crowd, an explorer is one person walking alone — which is also what makes the two
      // readable as different things on the ground with no label anywhere.
      const party = unit.kind === UnitKind.Settlers;
      const count = party ? SETTLER_FIGURES : 1;
      const role: CharacterRole = party ? "Settler" : "Explorer";

      for (let index = 0; index < count; index++) {
        const [forward, right] = party ? FORMATION[index]! : ([0, 0] as const);
        // Local (right, forward) into world, matching three's Y rotation of a local point:
        // (lx, lz) → (lx·cos + lz·sin, −lx·sin + lz·cos).
        const fx = x + right * cos + forward * sin;
        const fz = z - right * sin + forward * cos;
        this.figures.push({
          key: `s${unit.id}:${index}`,
          role,
          owner: unit.owner,
          x: fx,
          y: groundAt(fx, fz),
          z: fz,
          yaw,
          activity: moving ? "walk" : "idle",
          phase: index * GAIT_STEP,
        });
      }
    }
    return this.figures;
  }

  private yawFor(id: number, dx: number, dz: number, moving: boolean): number {
    if (!moving) return this.lastYaw.get(id) ?? 0;
    const yaw = Math.atan2(dx, dz);
    this.lastYaw.set(id, yaw);
    return yaw;
  }

  /** Forget a unit's remembered facing. Called when a party is consumed by founding. */
  forget(id: number): void {
    this.lastYaw.delete(id);
    this.resolved.delete(id);
  }

  dispose(): void {
    this.lastYaw.clear();
    this.resolved.clear();
    this.figures.length = 0;
  }
}
