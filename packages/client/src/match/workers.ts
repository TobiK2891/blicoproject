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
 * ## The route is re-derived, not stored
 *
 * Both endpoints are fixed for the whole cycle, so `findPath` re-run later gives the same answer — which
 * is exactly why `jobs/assign.ts` can store a DURATION instead of a polyline. This runs the same query
 * for the shape of the walk, caches it against its endpoints, and throws it away when the family is given
 * different work. At most two routes per family, computed once rather than per frame.
 *
 * A straight line would have been cheaper and is wrong here: a zone is up to 250 m out and may be round
 * the far side of a lake, so the figure would walk across water. The same reasoning `assign.ts` gives for
 * why IT cannot use the straight line either.
 *
 * ## One figure per family, where the settler party draws three
 *
 * A party is fifteen figures because everybody is travelling; a working family sends one person out and
 * the rest are at home. That reading happens to be the measured choice as well: at the ten skinned draw
 * calls a figure costs (`characterLayer.ts`), three per family would put a two-settlement player at
 * ~1 200 draws — the cliff that file warns about — for no extra information on screen.
 */

import {
  COST_WOOD,
  haulPhaseTicks,
  TICK_RATE,
  findPath,
  pathBudgetFor,
  snapToWalkable,
  WorkPhase,
  BuildPhase,
  FieldStage,
  JobKind,
  ZoneKind,
  zoneCellWorld,
  type Building,
  type Family,
  type GameState,
  type PathPoint,
  type SimRuntime,
  type WorkPhaseId,
} from "@blico/shared";
import type { GroundSampler } from "../render/core/models";
import type { CharacterActivity, CharacterRole } from "../render/units/catalogue";
import type { FigureView } from "../render/units/characterLayer";

/** Rings searched when an endpoint is not itself on walkable ground — `assign.ts` uses the same. */
const SNAP_RINGS = 6;

/**
 * Metres a family's figure stands from its front door when it has nothing to do.
 *
 * Offset per family rather than all on the same spot, so five idle families outside one Camp read as five
 * people rather than one flickering through four others.
 */
const IDLE_RING_M = 3.5;

/** Gait offset per family, so neighbours are not in lockstep. Not a neat fraction of any clip. */
const GAIT_STEP = 0.41;

interface Route {
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  /** Waypoints INCLUDING the origin, so a length walk needs no special first step. */
  points: PathPoint[];
  /** Cumulative distance to each point; the last entry is the whole length. */
  along: number[];
}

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

export class WorkerFigures {
  private readonly routes = new Map<string, Route>();
  private readonly figures: FigureView[] = [];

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

  /** Forget every cached route. After a resync the endpoints may all be different. */
  invalidate(): void {
    this.routes.clear();
  }

  private locate(
    deps: WorkerDeps,
    family: Family,
    index: number,
  ): {
    x: number;
    z: number;
    yaw: number;
    role: CharacterRole;
    activity: CharacterActivity;
  } | null {
    // Building takes precedence and has its own machine — a family cannot be in both.
    if (family.siteId !== 0) return this.locateBuilder(deps, family, index);
    if (family.job !== JobKind.None && family.workPhase !== WorkPhase.Idle) {
      return this.locateWorker(deps, family);
    }
    return this.locateIdle(deps, family, index);
  }

  /** A family hauling to, and then raising, a building site. */
  private locateBuilder(
    deps: WorkerDeps,
    family: Family,
    index: number,
  ): {
    x: number;
    z: number;
    yaw: number;
    role: CharacterRole;
    activity: CharacterActivity;
  } | null {
    const site = buildingById(deps.state, family.siteId);
    if (!site) return null;
    const store = buildingById(deps.state, site.sourceId);
    // No store — demolished under the site — collapses every leg to the site, which matches the
    // simulation collapsing its durations to the minimum. The figure then stands still rather than
    // shuttling to a building that is not there.
    const from = store ?? site;
    // The FIRST trip starts at the family's own door, every later one at the site it just left. Without
    // this the figure popped to the site the instant a foundation was placed and walked back from a
    // building it had never been to.
    const home = buildingById(deps.state, family.homeId) ?? site;
    const firstTrip = site.owed >= woodCostOf(site.kind);
    const outbound = firstTrip ? home : site;

    // The fraction of THIS phase that has elapsed, from the simulation's own duration for it. A builder
    // runs on `phaseTicks`, not on the work cycle's `workTicks`/`travelTicks` — reading the wrong pair is
    // what pinned the figure at its destination for every leg and made the whole haul look like teleporting.
    const total = haulPhaseTicks(family.phase, site, store ?? undefined, TICK_RATE);
    const t = phaseProgress(total, family.phaseTicks);

    switch (family.phase) {
      case BuildPhase.ToSource:
        // TOWARDS the store, which is the direction the phase is named for. This was drawn store → site,
        // so the figure walked the loaded leg twice and never once walked back.
        return this.leg(deps, family, outbound, from, true, "Inhabitant", t);
      case BuildPhase.Loading:
        return { ...at(from, index), yaw: 0, role: "Inhabitant", activity: "work" };
      case BuildPhase.ToSite:
        // Loaded, so the log rides a shoulder — the one authored posture that shows it.
        return this.leg(deps, family, from, site, false, "LumberjackTransporter", t);
      case BuildPhase.Unloading:
        // Putting the log DOWN, so back to the unencumbered figure. Carrying it through the unload is
        // what made a delivery look like a pause rather than a hand-over.
        return { ...at(site, index), yaw: 0, role: "Inhabitant", activity: "work" };
      case BuildPhase.Building:
        // Standing at the site playing its working clip for the whole minute it takes to go up.
        return { ...at(site, index), yaw: 0, role: "Inhabitant", activity: "work" };
      default:
        return null;
    }
  }

  /** A family on a work cycle. */
  private locateWorker(
    deps: WorkerDeps,
    family: Family,
  ): {
    x: number;
    z: number;
    yaw: number;
    role: CharacterRole;
    activity: CharacterActivity;
  } | null {
    const work = zoneCellWorld(deps.runtime.ctx, family.workCell);
    const anchor = this.anchorFor(deps, family);
    if (!anchor) return null;
    const reaping = this.isReaping(deps, family);

    switch (family.workPhase) {
      case WorkPhase.ToWork:
        return this.walk(deps, family, anchor, work, true, roleFor(family, false, reaping));
      case WorkPhase.Working:
        return {
          x: work.x,
          z: work.z,
          yaw: 0,
          role: roleFor(family, false, reaping),
          activity: "work",
        };
      case WorkPhase.ToStore: {
        const target = buildingById(deps.state, family.targetId) ?? anchor;
        return this.walk(deps, family, work, target, false, roleFor(family, true, reaping));
      }
      case WorkPhase.Depositing: {
        const target = buildingById(deps.state, family.targetId) ?? anchor;
        return {
          x: target.x,
          z: target.z,
          yaw: 0,
          role: roleFor(family, true, reaping),
          activity: "work",
        };
      }
      default:
        return null;
    }
  }

  /** No job, or stalled: standing outside its own front door. */
  private locateIdle(
    deps: WorkerDeps,
    family: Family,
    index: number,
  ): {
    x: number;
    z: number;
    yaw: number;
    role: CharacterRole;
    activity: CharacterActivity;
  } | null {
    const home = buildingById(deps.state, family.homeId);
    if (!home) return null;
    return { ...at(home, index), yaw: 0, role: "Inhabitant", activity: "idle" };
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
   * Read off the field's own stage, so the asset agrees with what the zone is doing. Any other job
   * answers no and never asks.
   */
  private isReaping(deps: WorkerDeps, family: Family): boolean {
    if (family.job !== JobKind.Farmer) return false;
    for (const zone of deps.state.zones) {
      if (zone.id !== family.zoneId) continue;
      return zone.kind === ZoneKind.Agriculture && zone.stage === FieldStage.Ripe;
    }
    return false;
  }

  /**
   * Place a figure part-way along a WORK cycle's leg.
   *
   * The work cycle counts `workTicks` down from `travelTicks`; the build cycle counts `phaseTicks` down from
   * the phase's own duration. Both end up in `leg`, but which pair of numbers to read is the thing that has
   * to be right — see `locateBuilder` for what happens when it is not.
   */
  private walk(
    deps: WorkerDeps,
    family: Family,
    from: { x: number; z: number },
    to: { x: number; z: number },
    outbound: boolean,
    role: CharacterRole,
  ): { x: number; z: number; yaw: number; role: CharacterRole; activity: CharacterActivity } {
    const total = family.travelTicks > 0 ? family.travelTicks : 1;
    return this.leg(deps, family, from, to, outbound, role, phaseProgress(total, family.workTicks));
  }

  /** Place a figure `t` of the way along a leg, facing the way it is going. */
  private leg(
    deps: WorkerDeps,
    family: Family,
    from: { x: number; z: number },
    to: { x: number; z: number },
    outbound: boolean,
    role: CharacterRole,
    t: number,
  ): { x: number; z: number; yaw: number; role: CharacterRole; activity: CharacterActivity } {
    const route = this.routeFor(deps, `${family.id}:${outbound ? "o" : "b"}`, from, to);
    const spot = pointAlong(route, t);
    return { x: spot.x, z: spot.z, yaw: spot.yaw, role, activity: "walk" };
  }

  /**
   * The walked route between two fixed points, cached against those points.
   *
   * Keyed per family and direction, so a settlement holds at most two entries per family and a job change
   * replaces rather than accumulates. The A* runs once per leg per family — not per frame, and not per
   * tick — which is what makes re-deriving affordable at all.
   */
  private routeFor(
    deps: WorkerDeps,
    key: string,
    from: { x: number; z: number },
    to: { x: number; z: number },
  ): Route {
    const cached = this.routes.get(key);
    if (
      cached &&
      cached.fromX === from.x &&
      cached.fromZ === from.z &&
      cached.toX === to.x &&
      cached.toZ === to.z
    ) {
      return cached;
    }

    const route: Route = {
      fromX: from.x,
      fromZ: from.z,
      toX: to.x,
      toZ: to.z,
      points: [{ x: from.x, z: from.z }],
      along: [0],
    };
    const grid = deps.runtime.terrain.pathGrid;
    const startNode = snapToWalkable(grid, from.x, from.z, SNAP_RINGS);
    const goalNode = snapToWalkable(grid, to.x, to.z, SNAP_RINGS);
    if (startNode >= 0 && goalNode >= 0) {
      const nav = { size: deps.runtime.ctx.size, walkable: deps.runtime.terrain.walkable };
      const result = findPath(
        grid,
        nav,
        deps.runtime.scratch,
        startNode,
        goalNode,
        from.x,
        from.z,
        {
          budget: pathBudgetFor(grid),
          exactGoal: { x: to.x, z: to.z },
        },
      );
      if (result) for (const point of result.points) route.points.push(point);
    }
    // No route, or none found: the straight line, so a figure still moves rather than standing on its
    // doorstep for ninety seconds. Purely cosmetic — the simulation's timer is unaffected either way.
    if (route.points.length === 1) route.points.push({ x: to.x, z: to.z });

    for (let k = 1; k < route.points.length; k++) {
      const a = route.points[k - 1]!;
      const b = route.points[k]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      route.along.push(route.along[k - 1]! + Math.sqrt(dx * dx + dz * dz));
    }
    this.routes.set(key, route);
    return route;
  }
}

/**
 * How far through a phase, from its total and the ticks it has left.
 *
 * Every timer in the simulation counts DOWN, so the fraction elapsed is what is gone rather than what
 * remains. Clamped at both ends because a phase that has just been entered carries a zero timer for one tick
 * before the simulation gives it its duration.
 */
function phaseProgress(total: number, left: number): number {
  if (total <= 0) return 1;
  const done = total - left;
  return done <= 0 ? 0 : done >= total ? 1 : done / total;
}

/** A point `t` of the way along a route, with the heading of the segment it lands on. */
function pointAlong(route: Route, t: number): { x: number; z: number; yaw: number } {
  const last = route.points.length - 1;
  const total = route.along[last]!;
  if (total <= 0) {
    const only = route.points[0]!;
    return { x: only.x, z: only.z, yaw: 0 };
  }
  const wanted = total * t;
  let k = 1;
  while (k < last && route.along[k]! < wanted) k++;
  const a = route.points[k - 1]!;
  const b = route.points[k]!;
  const span = route.along[k]! - route.along[k - 1]!;
  const local = span > 0 ? (wanted - route.along[k - 1]!) / span : 0;
  return {
    x: a.x + (b.x - a.x) * local,
    z: a.z + (b.z - a.z) * local,
    // Trigonometry is fine here: invariant 4 restricts SIMULATION maths, and a facing is not state.
    yaw: Math.atan2(b.x - a.x, b.z - a.z),
  };
}

/** A point beside a building, spread by index so families do not stack. */
function at(building: { x: number; z: number }, index: number): { x: number; z: number } {
  // A fixed spread rather than a random one, which would have to be stable per family across frames
  // anyway — so a table of angles in disguise is simpler and cheaper.
  const step = (index % 6) / 6;
  const angle = step * Math.PI * 2;
  return {
    x: building.x + Math.cos(angle) * IDLE_RING_M,
    z: building.z + Math.sin(angle) * IDLE_RING_M,
  };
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

/**
 * Which authored figure a job shows, and when.
 *
 * ## A role is art, not a job
 *
 * `catalogue.ts` says it and this is the table that depends on it: a Farmer is a `Sower` while sowing and
 * a `Harvester` while reaping, and almost every job swaps to a transporter asset for its loaded walk home
 * — because the base animation library has no carry clip and `Push_Loop` is its only braced posture. A
 * figure walking home with a log under `Walk_Loop` swings both arms freely, which reads as a bug.
 *
 * `loaded` rather than "phase 3", so a Forester — which produces nothing and walks home empty — keeps its
 * own asset for the whole cycle.
 */
function roleFor(family: Family, loaded: boolean, reaping: boolean): CharacterRole {
  if (loaded) {
    if (family.carrying < 0) return ownRole(family, reaping);
    return family.job === JobKind.Lumberjack ? "LumberjackTransporter" : "GoodTransporter";
  }
  return ownRole(family, reaping);
}

function ownRole(family: Family, reaping: boolean): CharacterRole {
  switch (family.job) {
    case JobKind.Forager:
      return "Collector";
    case JobKind.Fisher:
      return "Fisher";
    case JobKind.Lumberjack:
      return "Lumberjack";
    case JobKind.Forester:
      return "Sower";
    case JobKind.Farmer:
      return reaping ? "Harvester" : "Sower";
    default:
      // Shepherd, Transporter and Baker have no authored figure of their own: the style spec's villager
      // is what a person doing indoor or driving work looks like.
      return "Inhabitant";
  }
}

/** Which phase a work cycle is in, for the activity a clip is chosen from. */
export function activityFor(phase: WorkPhaseId): CharacterActivity {
  if (phase === WorkPhase.ToWork || phase === WorkPhase.ToStore) return "walk";
  if (phase === WorkPhase.Idle) return "idle";
  return "work";
}
