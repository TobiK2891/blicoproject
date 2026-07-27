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
import type { MatchView } from "../render/MatchView";
import type { UnitView } from "../render/units/unitLayer";
import type { OrderMarker } from "../render/units/groundMarkers";
import type { MatchDriver } from "./driver";
import type { MatchClock } from "./clock";
import type { Selection } from "./selection";
import type { Minimap, MinimapDot } from "./minimap/minimapCanvas";
import type { BitmapSource } from "./minimap/terrainBitmap";
import { screenToGround } from "../render/core/coords";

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

export class FrameDriver {
  private readonly deps: FrameDeps;
  private readonly unitViews: UnitView[] = [];
  private readonly dots: MinimapDot[] = [];
  private seenTerrainVersion = -1;
  private fogPrimed = false;

  constructor(deps: FrameDeps) {
    this.deps = deps;
  }

  /** Force a full fog upload and terrain rebuild — after a resync, the world may be unrecognisable. */
  invalidate(): void {
    this.fogPrimed = false;
    this.seenTerrainVersion = -1;
  }

  render(now: number, target: Vector3, elapsedSeconds: number): void {
    const { view, driver, clock, selection, camera } = this.deps;
    this.syncFog();
    this.syncTerrain();

    const alpha = clock.alpha(now);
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
    } else if (fogState.dirty) {
      view.fog.apply(player.explored, fogState.vision, fogState.dirty);
    }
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
    view.setPads(
      driver.runtime.terrain.pads,
      driver.state.settlements.map((settlement) => ({
        id: settlement.id,
        owner: settlement.owner,
        x: settlement.pad.x,
        z: settlement.pad.z,
        level: settlement.pad.level,
      })),
    );
    // The minimap's base image shades the ground, so a levelled plateau has to be re-shaded or the
    // panel keeps showing the hill that is no longer there.
    minimap()?.repaintBase(this.deps.bitmap);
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
