/**
 * One rendered frame: fog upload, terrain rebuild, visible units, markers, minimap.
 *
 * Split out of `MatchCanvas` because it is the part with real rules in it, and those rules are easier to
 * state away from the component lifecycle. The component owns the WebGL context and the DOM; this owns
 * what a frame is allowed to show.
 *
 * The single most important one: **visibility is decided here, once, into one flat array.** No layer
 * below reads the fog. A hidden unit is absent, never tinted, because a fog-coloured silhouette is
 * still an intel leak — and doing it in one pass avoids the predecessor's `O(entities × stamps)` cost,
 * where six separate render memos each scanned a list of reveal circles.
 */

import type { PerspectiveCamera, Vector3 } from "three";
import { buildStateOf, type Building, type CellRect } from "@blico/shared";
import type { MatchView } from "../render/MatchView";
import type { UnitView } from "../render/units/settlerParty";
import type { BuildingView } from "../render/units/buildingLayer";
import type { OrderMarker } from "../render/units/groundMarkers";
import type { MatchDriver } from "./driver";
import type { MatchClock } from "./clock";
import type { Selection } from "./selection";
import type { Minimap, MinimapDot } from "./minimap/minimapCanvas";
import type { BitmapSource } from "./minimap/terrainBitmap";
import { screenToGround } from "../render/core/coords";
import { WorkerFigures } from "./workers/figures";

export interface FrameDeps {
  view: MatchView;
  driver: MatchDriver;
  clock: MatchClock;
  selection: Selection;
  camera: PerspectiveCamera;
  /** Non-null once the minimap panel is open. */
  minimap: () => Minimap | null;
  /** The WebGL canvas, for projecting the view outline through `screenToGround`. */
  dom: HTMLElement;
  /** What the minimap re-shades after a settlement levels the ground. */
  bitmap: BitmapSource;
}

/**
 * Largest animation step one frame may take, in seconds.
 *
 * A backgrounded tab, a breakpoint or a long chunk rebuild can leave a gap of seconds between
 * frames. Handing that to an `AnimationMixer` fast-forwards every walk cycle through several
 * strides at once, which looks like a teleport. Clamping loses time rather than showing nonsense —
 * and the simulation's own position is authoritative anyway, so nothing desyncs.
 */
const MAX_FRAME_DELTA_S = 0.1;

/**
 * A cheap fingerprint of everything about the buildings the renderer can see.
 *
 * Rebuilding the layer is not free — it discards and reallocates instance buffers — so it happens on
 * change rather than per frame, and this decides what "change" means. It has to cover the
 * CONSTRUCTION STATE and not just the count: a site advancing from `stage2` to `stage3` changes no
 * length, and a count-based check would freeze every building at `foundation` until the next one was
 * placed. `progress` is quantized to the state boundary so the string changes four times per build
 * rather than twelve hundred.
 */
/** The smallest rectangle covering both, or whichever one exists. */
function unionRects(a: CellRect | null, b: CellRect | null): CellRect | null {
  if (!a) return b;
  if (!b) return a;
  return {
    minI: Math.min(a.minI, b.minI),
    minJ: Math.min(a.minJ, b.minJ),
    maxI: Math.max(a.maxI, b.maxI),
    maxJ: Math.max(a.maxJ, b.maxJ),
  };
}

function buildingStamp(buildings: readonly Building[]): string {
  let stamp = `${buildings.length}`;
  for (const building of buildings) {
    // The construction STATE, taken from the simulation's own function rather than from a quantum
    // duplicated here. It was `progress / 300`, which stopped matching the moment the raising became three
    // even thirds instead of four uneven quarters — and a fingerprint that disagrees with what is drawn
    // means a site stops being rebuilt at exactly the transition it should be.
    stamp += `|${building.id},${building.kind},${building.built},${building.owed > 0 ? 0 : 1},${buildStateOf(building)}`;
  }
  return stamp;
}

export class FrameDriver {
  private readonly deps: FrameDeps;
  private readonly unitViews: UnitView[] = [];
  private readonly dots: MinimapDot[] = [];
  private readonly workers = new WorkerFigures();
  private seenTerrainVersion = -1;
  private seenBuildings = "";
  private fogPrimed = false;
  private lastNow = -1;

  constructor(deps: FrameDeps) {
    this.deps = deps;
  }

  /** Force a full fog upload and terrain rebuild — after a resync, the world may be unrecognisable. */
  invalidate(): void {
    this.fogPrimed = false;
    this.seenTerrainVersion = -1;
    this.seenBuildings = "";
    // A resync can change every family's endpoints, so every cached worker route is suspect.
    this.workers.invalidate();
  }

  render(now: number, target: Vector3, elapsedSeconds: number): void {
    const { view, driver, clock, selection, camera } = this.deps;
    this.syncFog();
    this.syncTerrain();
    this.syncBuildings();

    const alpha = clock.alpha(now);
    const delta =
      this.lastNow < 0 ? 0 : Math.min(MAX_FRAME_DELTA_S, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    this.collectUnits();

    view.setFrame(
      this.unitViews,
      alpha,
      // Rings follow the INTERPOLATED position, so they do not trail the unit by a tick.
      selection
        .list()
        .map((id) => view.unitPositions.get(id))
        .filter((p): p is { x: number; y: number; z: number } => p !== undefined),
      driver.state.units
        .filter((unit) => unit.owner === driver.localSlot && selection.has(unit.id))
        .map<OrderMarker>((unit) => ({
          path: unit.path.slice(unit.pathSeg),
          fromX: unit.x,
          fromZ: unit.z,
        })),
      delta,
      camera.position,
      // The people who work. Their positions come out of the phase timers the simulation already keeps,
      // so this costs an interpolation each and no pathfinding per frame (ADR 0027).
      this.workers.build({
        state: driver.state,
        runtime: driver.runtime,
        localSlot: driver.localSlot,
        groundAt: (x, z) => view.groundHeight(x, z),
        visible: (x, z) => {
          const cell = driver.context.field.cellSize;
          return view.fog.isVisible(Math.round(x / cell), Math.round(z / cell));
        },
      }),
    );

    view.render(camera, target, elapsedSeconds);
    this.drawMinimap(now);
  }

  /** Push the simulation's fog into the mask texture. Never per frame beyond the tick's dirty rect. */
  private syncFog(): void {
    const { view, driver } = this.deps;
    const fogState = driver.runtime.fog.get(driver.localSlot);
    const player = driver.state.players.find((entry) => entry.slot === driver.localSlot);
    if (!fogState || !player) return;
    if (!this.fogPrimed) {
      // Once, at the start: the whole map, so unexplored terrain is washed out from the first frame
      // rather than appearing and then being hidden.
      view.fog.applyAll(player.explored, fogState.vision);
      this.fogPrimed = true;
      view.fog.consumeZoneDirty();
      return;
    }
    // A zone that was painted or rubbed out changed the minimap's overlay without the fog moving. It
    // is folded into the SAME `apply` rather than written by a second pass, which is what keeps the fog
    // the last word on every minimap pixel (invariant 12) — see `FogMask.writeMinimapPixel`.
    const dirty = unionRects(fogState.dirty, view.fog.consumeZoneDirty());
    if (dirty) view.fog.apply(player.explored, fogState.vision, dirty);
  }

  /**
   * A settlement changed the terrain.
   *
   * Polled from a counter rather than driven by an event, so a frame that falls between the tick and the
   * event cannot render a levelled pad with the old ground still under it.
   */
  private syncTerrain(): void {
    const { view, driver, minimap } = this.deps;
    if (driver.terrainVersion === this.seenTerrainVersion) return;
    this.seenTerrainVersion = driver.terrainVersion;
    view.setPads(driver.runtime.terrain.pads);
    // The minimap's base image shades the ground, so a levelled plateau has to be re-shaded or the
    // panel keeps showing the hill that is no longer there.
    minimap()?.repaintBase(this.deps.bitmap);
  }

  /**
   * Rebuild the building list when it changes, or when a kind's art finishes downloading.
   *
   * Polled on both counts rather than pushed. The settlement count is the simulation's, and the
   * `consumeDirty` flag is the layer saying it swapped a placeholder for real art — which happens
   * once per kind, seconds into a match, and has to redraw whatever was already standing.
   */
  private syncBuildings(): void {
    const { view, driver } = this.deps;
    const artArrived = view.buildings.consumeDirty();
    // A fingerprint rather than a length: a site advancing through its five construction states
    // changes no count at all, and watching the length alone would freeze every building at
    // `foundation` until the next one was placed.
    const stamp = buildingStamp(driver.state.buildings);
    if (stamp === this.seenBuildings && !artArrived) return;
    this.seenBuildings = stamp;

    const cell = driver.context.field.cellSize;
    const buildings: BuildingView[] = [];
    for (const building of driver.state.buildings) {
      const i = Math.round(building.x / cell);
      const j = Math.round(building.z / cell);
      // `isKnown`, not `isVisible` — the same asymmetry the minimap dots use, and for the same
      // reason: a building is terrain and terrain is remembered, so a scouted settlement stays on
      // the map after the scout leaves. The shader dims it; this list keeps it.
      if (building.owner !== driver.localSlot && !view.fog.isKnown(i, j)) continue;
      buildings.push(
        view.placeBuilding({
          id: building.id,
          owner: building.owner,
          kind: building.kind,
          x: building.x,
          z: building.z,
          rot: building.rot,
          // Derived, not stored — `buildStateOf` is the simulation's own function, so what is drawn
          // is what the rules say the site has reached rather than a second opinion about it.
          state: buildStateOf(building),
        }),
      );
    }
    view.setBuildings(buildings);
  }

  private collectUnits(): void {
    const { view, driver } = this.deps;
    const previous = driver.prevState;
    const cell = driver.context.field.cellSize;
    this.unitViews.length = 0;
    this.dots.length = 0;

    for (const unit of driver.state.units) {
      if (unit.owner !== driver.localSlot) {
        const i = Math.round(unit.x / cell);
        const j = Math.round(unit.z / cell);
        // Enemies are drawn only where the local player can see RIGHT NOW. Remembered ground does not
        // remember who was standing on it — that would be a "last known position", which is
        // path-dependent per-player state and deliberately outside this scope.
        if (!view.fog.isVisible(i, j)) continue;
      }
      const before = previous.units.find((entry) => entry.id === unit.id);
      this.unitViews.push({
        id: unit.id,
        owner: unit.owner,
        kind: unit.kind,
        x: unit.x,
        z: unit.z,
        prevX: before?.x ?? unit.x,
        prevZ: before?.z ?? unit.z,
      });
      this.dots.push({ x: unit.x, z: unit.z, owner: unit.owner, big: false });
    }

    for (const settlement of driver.state.settlements) {
      const i = Math.round(settlement.pad.x / cell);
      const j = Math.round(settlement.pad.z / cell);
      // A settlement is terrain, and terrain is remembered — so `isKnown`, not `isVisible`. That is the
      // one asymmetry against units, and it is why a scouted base stays on the map.
      if (settlement.owner !== driver.localSlot && !view.fog.isKnown(i, j)) continue;
      this.dots.push({
        x: settlement.pad.x,
        z: settlement.pad.z,
        owner: settlement.owner,
        big: true,
      });
    }
  }

  private drawMinimap(now: number): void {
    const map = this.deps.minimap();
    if (!map) return;
    const { camera, view, dom, driver } = this.deps;
    const rect = dom.getBoundingClientRect();
    // The four screen corners projected to the ground. A corner that misses the terrain — camera tilted
    // toward the horizon — is dropped, and `strokeFrustum` needs only three to draw something useful.
    const frustum: { x: number; z: number }[] = [];
    for (const [sx, sy] of [
      [rect.left, rect.top],
      [rect.right, rect.top],
      [rect.right, rect.bottom],
      [rect.left, rect.bottom],
    ] as const) {
      const hit = screenToGround(sx, sy, dom, camera, driver.context.field);
      if (hit) frustum.push({ x: hit.x, z: hit.z });
    }
    map.draw(now, view.fog, { dots: this.dots, frustum, fogRevision: view.fog.revision });
  }
}
