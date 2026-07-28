/**
 * Drawing the people who work: a figure per family, walking a route this client re-derives.
 *
 * ## Nothing here is state, and that is the whole design (ADR 0027)
 *
 * An employed family is a record with a phase and two timers. It has no position, casts no vision and
 * cannot be clicked. Its figure is an animation, and where that figure IS comes from three things the
 * simulation already has: the two endpoints of the leg it is on, and how far through the leg its timer
 * says it is. So twenty families cost twenty integer decrements per tick in the simulation and a handful
 * of interpolations per frame here — against twenty units with twenty paths, which is what this
 * arrangement exists to avoid.
 *
 * ## One clock per walk, and it is the simulation's
 *
 * Every leg below divides `phaseProgress` by the duration the SIMULATION gave that leg. Reading a different
 * pair of numbers is not a rounding error: a builder's haul read the work cycle's `travelTicks`/`workTicks`,
 * which are 1 and 0 for a builder, so the fraction walked was always 1 and the figure sat at its destination
 * for the whole leg. The haul looked like teleporting between the store and the site.
 *
 * ## One figure per family, where the settler party draws three
 *
 * A party is fifteen figures because everybody is travelling; a working family sends one person out and
 * the rest are at home. That reading happens to be the measured choice as well: at the ten skinned draw
 * calls a figure costs (`characterLayer.ts`), three per family would put a two-settlement player at
 * ~1 200 draws — the cliff that file warns about — for no extra information on screen.
 *
 * ## The three companions
 *
 * - `route.ts` — the re-derived walk and its cache
 * - `spots.ts` — the geometry of standing somewhere: a door, a tree, an idle ring
 * - `roles.ts` — which authored figure a job shows
 */

import {
  COST_WOOD,
  haulPhaseTicks,
  TICK_RATE,
  WorkPhase,
  BuildPhase,
  FieldStage,
  JobKind,
  workSpotOf,
  ZoneKind,
  parcelOfCell,
  stageOf,
  type Building,
  type Family,
  type GameState,
  type SimRuntime,
} from "@blico/shared";
import type { GroundSampler } from "../../render/core/models";
import type { CharacterActivity, CharacterRole } from "../../render/units/catalogue";
import type { FigureView } from "../../render/units/characterLayer";
import { phaseProgress, pointAlong, RouteCache, type Spot } from "./route";
import { besideTree, doorOf, facing, ringSpot } from "./spots";
import { roleFor } from "./roles";

/** Gait offset per family, so neighbours are not in lockstep. Not a neat fraction of any clip. */
const GAIT_STEP = 0.41;

export interface WorkerDeps {
  state: GameState;
  runtime: SimRuntime;
  localSlot: number;
  groundAt: GroundSampler;
  /**
   * True where the local player may see right now.
   *
   * The same filter units get, and for the same reason: a figure the player cannot see is ABSENT, never
   * dimmed, because a fog-coloured silhouette is still an intel leak. Own families skip it.
   */
  visible: (x: number, z: number) => boolean;
}

/** Where a figure stands, which way it looks, and what it is doing there. */
interface Placement {
  x: number;
  z: number;
  yaw: number;
  role: CharacterRole;
  activity: CharacterActivity;
}

export class WorkerFigures {
  private readonly routes = new RouteCache();
  private readonly figures: FigureView[] = [];
  /** The exact point each family is working, frozen for the length of its cycle. See `workSpot`. */
  private readonly spots = new Map<number, { cell: number; x: number; z: number }>();

  /**
   * Every family's figure for this frame.
   *
   * The array is reused between calls, so the caller must consume it before the next `build` — which the
   * frame loop does by handing it straight on.
   */
  build(deps: WorkerDeps): FigureView[] {
    this.figures.length = 0;
    const { state } = deps;

    for (let index = 0; index < state.families.length; index++) {
      const family = state.families[index]!;
      const spot = this.locate(deps, family, index);
      if (!spot) continue;
      if (family.owner !== deps.localSlot && !deps.visible(spot.x, spot.z)) continue;
      this.figures.push({
        key: `w${family.id}`,
        role: spot.role,
        owner: family.owner,
        x: spot.x,
        y: deps.groundAt(spot.x, spot.z),
        z: spot.z,
        yaw: spot.yaw,
        activity: spot.activity,
        phase: index * GAIT_STEP,
      });
    }
    return this.figures;
  }

  /** Forget every cached route and work spot. After a resync the endpoints may all be different. */
  invalidate(): void {
    this.routes.clear();
    this.spots.clear();
  }

  private locate(deps: WorkerDeps, family: Family, index: number): Placement | null {
    // Building takes precedence and has its own machine — a family cannot be in both.
    if (family.siteId !== 0) return this.locateBuilder(deps, family);
    if (family.job !== JobKind.None && family.workPhase !== WorkPhase.Idle) {
      return this.locateWorker(deps, family);
    }
    return this.locateIdle(deps, family, index);
  }

  /** A family hauling to, and then raising, a building site. */
  private locateBuilder(deps: WorkerDeps, family: Family): Placement | null {
    const site = buildingById(deps.state, family.siteId);
    if (!site) return null;
    const store = buildingById(deps.state, site.sourceId);
    // No store — demolished under the site — collapses every leg to the site, which matches the
    // simulation collapsing its durations to the minimum. The figure then stands still rather than
    // shuttling to a building that is not there.
    const from = store ?? site;
    // Both ends are DOORS, not centres: a log is picked up at the edge of the shed and put down at the edge
    // of the site. Walking to the middle of a building put the figure inside the model.
    const siteDoor = doorOf(site, from.x, from.z);
    const storeDoor = store ? doorOf(store, site.x, site.z) : siteDoor;
    // The FIRST trip starts at the family's own door, every later one at the site it just left. Without
    // this the figure popped to the site the instant a foundation was placed and walked back from a
    // building it had never been to.
    //
    // Unless home IS the store, which it is for every family until the Camp is upgraded — then there is no
    // outbound walk to draw, because the family is already standing in the building the wood is in. Drawing
    // it anyway sent the figure from one side of the Camp to the other, straight through the model, which
    // is the same "walked to a centre" mistake in a less obvious dress.
    const home = buildingById(deps.state, family.homeId);
    const firstTrip = site.owed >= woodCostOf(site.kind);
    const start = home && home.id !== from.id ? doorOf(home, from.x, from.z) : storeDoor;
    const outbound = firstTrip ? start : siteDoor;

    // The fraction of THIS phase that has elapsed, from the simulation's own duration for it.
    const total = haulPhaseTicks(family.phase, site, store ?? undefined, TICK_RATE);
    const t = phaseProgress(total, family.phaseTicks);

    switch (family.phase) {
      case BuildPhase.ToSource:
        // TOWARDS the store, which is the direction the phase is named for. This was drawn store → site,
        // so the figure walked the loaded leg twice and never once walked back.
        return this.leg(deps, family, outbound, storeDoor, true, "Inhabitant", t);
      case BuildPhase.Loading:
        return standing(storeDoor, from, "Inhabitant");
      case BuildPhase.ToSite:
        // Loaded, so the log rides a shoulder — the one authored posture that shows it.
        return this.leg(deps, family, storeDoor, siteDoor, false, "LumberjackTransporter", t);
      case BuildPhase.Unloading:
        // Putting the log DOWN, so back to the unencumbered figure. Carrying it through the unload is
        // what made a delivery look like a pause rather than a hand-over.
        return standing(siteDoor, site, "Inhabitant");
      case BuildPhase.Building:
        // Standing at the site playing its working clip for the whole minute it takes to go up.
        return standing(siteDoor, site, "Inhabitant");
      default:
        return null;
    }
  }

  /** A family on a work cycle. */
  private locateWorker(deps: WorkerDeps, family: Family): Placement | null {
    const anchor = this.anchorFor(deps, family);
    if (!anchor) return null;
    const target = buildingById(deps.state, family.targetId) ?? anchor;
    const reaping = this.isReaping(deps, family);
    const work = this.workSpot(deps, family, target);

    switch (family.workPhase) {
      case WorkPhase.ToWork: {
        const door = doorOf(anchor, work.stand.x, work.stand.z);
        return this.walk(deps, family, door, work.stand, true, roleFor(family, false, reaping));
      }
      case WorkPhase.Working:
        return {
          x: work.stand.x,
          z: work.stand.z,
          // Facing the tree it is felling or the hole it is filling. An area job has nothing to look at.
          yaw: work.face ? facing(work.stand, work.face.x, work.face.z) : 0,
          role: roleFor(family, false, reaping),
          activity: "work",
        };
      case WorkPhase.ToStore: {
        const door = doorOf(target, work.stand.x, work.stand.z);
        return this.walk(deps, family, work.stand, door, false, roleFor(family, true, reaping));
      }
      case WorkPhase.Depositing:
        return standing(
          doorOf(target, work.stand.x, work.stand.z),
          target,
          roleFor(family, true, reaping),
        );
      default:
        return null;
    }
  }

  /** No job, or stalled: standing outside its own front door. */
  private locateIdle(deps: WorkerDeps, family: Family, index: number): Placement | null {
    const home = buildingById(deps.state, family.homeId);
    if (!home) return null;
    return { ...ringSpot(home, index), yaw: 0, role: "Inhabitant", activity: "idle" };
  }

  /**
   * The exact point this family's work happens, and what it should look at while doing it.
   *
   * Asked of the simulation (`workSpotOf`), not guessed: a lumberjack fells one specific tree and a forester
   * plants at one specific point, and a figure standing in the middle of the 8 m square was chopping air up
   * to 5.6 m from the tree that then vanished.
   *
   * Frozen once the family has set out. The tree it walked to is a STUMP by the time it walks back, so
   * re-asking would move the figure the instant it finished chopping — and the leg home starts from where it
   * was standing. Re-derived while the phase is still `ToWork`, which is when the answer is both stable and
   * still true, so a cell holding two trees is handled by the next cycle rather than by a jump in this one.
   */
  private workSpot(
    deps: WorkerDeps,
    family: Family,
    target: Building,
  ): { stand: Spot; face: Spot | null } {
    const cached = this.spots.get(family.id);
    let spot: Spot;
    if (cached && cached.cell === family.workCell && family.workPhase !== WorkPhase.ToWork) {
      spot = cached;
    } else {
      spot = workSpotOf(deps.state, deps.runtime, family, target.x, target.z);
      this.spots.set(family.id, { cell: family.workCell, x: spot.x, z: spot.z });
    }

    if (family.job === JobKind.Lumberjack || family.job === JobKind.Forester) {
      return { stand: besideTree(spot, target.x, target.z), face: spot };
    }
    return { stand: spot, face: null };
  }

  /**
   * Where a cycle's OUTBOUND leg starts.
   *
   * The store for a gatherer, because after the first cycle it lives between the store and its zone —
   * which is exactly the leg `travelTicks` measures. Home for a transporter, whose `workCell` IS its
   * source building, so both ends of the outbound leg would otherwise be the same point and the figure
   * would stand still for the whole walk.
   */
  private anchorFor(deps: WorkerDeps, family: Family): Building | null {
    if (family.job === JobKind.Transporter) {
      return buildingById(deps.state, family.homeId) ?? buildingById(deps.state, family.sourceId);
    }
    return buildingById(deps.state, family.targetId) ?? buildingById(deps.state, family.homeId);
  }

  /**
   * Is this Farmer reaping rather than sowing?
   *
   * Read off the stage of the family's OWN parcel, so the asset agrees with what this worker is doing. Two
   * farmers on one field are on different clocks, so a field-wide stage would have put a scythe in the hands
   * of the one that is sowing. Any other job answers no and never asks.
   */
  private isReaping(deps: WorkerDeps, family: Family): boolean {
    if (family.job !== JobKind.Farmer) return false;
    for (const zone of deps.state.zones) {
      if (zone.id !== family.zoneId) continue;
      if (zone.kind !== ZoneKind.Agriculture) return false;
      const parcel = parcelOfCell(zone.cells, family.workCell);
      return parcel >= 0 && stageOf(zone, parcel, deps.state.grownTicks) === FieldStage.Ripe;
    }
    return false;
  }

  /** Place a figure part-way along a WORK cycle's leg, which counts `workTicks` down from `travelTicks`. */
  private walk(
    deps: WorkerDeps,
    family: Family,
    from: Spot,
    to: Spot,
    outbound: boolean,
    role: CharacterRole,
  ): Placement {
    const total = family.travelTicks > 0 ? family.travelTicks : 1;
    return this.leg(deps, family, from, to, outbound, role, phaseProgress(total, family.workTicks));
  }

  /** Place a figure `t` of the way along a leg, facing the way it is going. */
  private leg(
    deps: WorkerDeps,
    family: Family,
    from: Spot,
    to: Spot,
    outbound: boolean,
    role: CharacterRole,
    t: number,
  ): Placement {
    const key = `${family.id}:${outbound ? "o" : "b"}`;
    const route = this.routes.between(deps.runtime, key, from, to);
    const spot = pointAlong(route, t);
    // A leg with no length is not a walk. It happens whenever both ends resolve to the same door — a family
    // fetching wood from the building it lives in — and a walk cycle played on the spot is a treadmill.
    const moving = route.along[route.along.length - 1]! > 0;
    return { x: spot.x, z: spot.z, yaw: spot.yaw, role, activity: moving ? "walk" : "idle" };
  }
}

/** Standing still at a spot, looking at what is being worked on. */
function standing(at: Spot, look: Spot, role: CharacterRole): Placement {
  return { x: at.x, z: at.z, yaw: facing(at, look.x, look.z), role, activity: "work" };
}

/**
 * What a kind's construction costs, for telling the first haul from the later ones.
 *
 * `owed` counts TRIPS still to make, so it equals the full cost exactly while nothing has arrived yet.
 * Read from the simulation's own table rather than remembered, so a price change cannot leave the
 * animation reasoning about a number that no longer applies.
 */
function woodCostOf(kind: number): number {
  return COST_WOOD[kind as keyof typeof COST_WOOD] ?? 0;
}

function buildingById(state: GameState, id: number): Building | null {
  if (id === 0) return null;
  for (const building of state.buildings) if (building.id === id) return building;
  return null;
}
