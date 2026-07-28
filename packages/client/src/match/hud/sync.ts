/**
 * Pushing the simulation into the HUD and into the world overlays, once per tick.
 *
 * ## Why a class with remembered strings, and not a Solid effect
 *
 * `GameState` is not reactive — there is nothing for an effect to track — so the tick pump calls this
 * instead. Solid drops a write that does not change a value, which would make recomputing everything
 * every tick nearly free EXCEPT that most of these are fresh OBJECTS: every write then looks like a
 * change and every consumer re-runs. That is not merely wasteful. It is what made the build menu
 * unclickable, because `For` rebuilt its buttons between a real click's press and release.
 *
 * So each group is fingerprinted as a short string and only written when the string moves. The
 * fingerprints are deliberately coarse — a zone's cell COUNT rather than its cells — because they are
 * compared twenty times a second and the thing they guard is a rebuild of a few thousand vertices.
 *
 * ## What is only shown while the zone tool is out
 *
 * The zone tint, its outline and the tree marks. A permanent wash over a settlement's whole working
 * radius is clutter a player cannot turn off, and zones are a thing you EDIT — so they appear when the
 * brush comes out and go away when it is put down. The panel lists them either way, so nothing becomes
 * unknowable.
 *
 * ## What is shown regardless of who owns it
 *
 * Felled trees and planted saplings. A wood being cut or replanted is the WORLD changing, and a stump
 * that appeared only for its owner would be two windows disagreeing about the terrain. The fog decides
 * whether it can be seen; the tree either exists or it does not.
 */

import {
  felledTrees,
  fellsTrees,
  growsCrop,
  parcelCells,
  parcelCount,
  stageOf,
  FieldStage,
  JobKind,
  ZoneKind,
  TICK_RATE,
  TREE_GROW_TICKS,
  plantedByChunk,
  plantedOn,
  treeKey,
  plantedTreeAt,
  plantsTrees,
  treesOnCells,
  type GameState,
  type Settlement,
} from "@blico/shared";
import type { MatchView } from "../../render/MatchView";
import type { CropField } from "../../render/units/cropLayer";
import type { Pasture } from "../../render/units/sheepLayer";
import type { MatchDriver } from "../driver";
import type { Placement } from "../placement";
import {
  buildOptions,
  familyRows,
  summariseBuilding,
  summariseSettlement,
  workplaceRows,
  zoneRows,
} from "./summary";
import type { HudModel } from "./model";

export interface EconomySyncDeps {
  driver: MatchDriver;
  view: MatchView;
  model: HudModel;
  /** The armed building, refreshed because its validity depends on state as well as on the cursor. */
  placement: Placement;
  /** The settlement the HUD talks about, or null before the first founding. */
  focus: () => Settlement | null;
}

/**
 * Ticks between size updates for a growing tree — one second.
 *
 * A tree takes five minutes, so this is 300 steps: finer than anything the eye separates at any zoom, and
 * coarse enough that the planted instance arrays are rebuilt once a second rather than twenty times.
 */
const GROWTH_STEP_TICKS = TICK_RATE;

export class EconomySync {
  private readonly deps: EconomySyncDeps;
  private lastSettlement = "";
  private lastOptions = "";
  private lastZones = "";
  private lastFamilies = "";
  private lastWorkplaces = "";
  private lastFelled: readonly number[] | null = null;
  private lastPlanted: readonly number[] | null = null;
  private lastGrowthStep = -1;
  private lastCrops = "";
  private lastPastures = "";
  private lastZoneCells = "";
  private lastMarks = "";

  constructor(deps: EconomySyncDeps) {
    this.deps = deps;
  }

  push(): void {
    const { driver, model, placement } = this.deps;
    const state = driver.state;
    const settlement = this.deps.focus();

    const summary = settlement ? summariseSettlement(state, settlement) : null;
    const summaryKey = summary ? JSON.stringify(summary) : "";
    if (summaryKey !== this.lastSettlement) {
      this.lastSettlement = summaryKey;
      model.setSettlement(summary);
    }

    const options = settlement ? buildOptions(state, settlement) : [];
    const optionsKey = JSON.stringify(options);
    if (optionsKey !== this.lastOptions) {
      this.lastOptions = optionsKey;
      model.setBuildOptions(options);
    }

    const zoneList = settlement ? zoneRows(state, settlement, driver.runtime) : [];
    const zoneKey = JSON.stringify(zoneList);
    if (zoneKey !== this.lastZones) {
      this.lastZones = zoneKey;
      model.setZones(zoneList);
    }

    const familyList = settlement ? familyRows(state, settlement) : [];
    const familyKey = JSON.stringify(familyList);
    if (familyKey !== this.lastFamilies) {
      this.lastFamilies = familyKey;
      model.setFamilies(familyList);
    }

    const places = settlement ? workplaceRows(state, settlement) : [];
    const placesKey = JSON.stringify(places);
    if (placesKey !== this.lastWorkplaces) {
      this.lastWorkplaces = placesKey;
      model.setWorkplaces(places);
    }

    this.pushZones();
    this.pushCrops();
    this.pushPastures();
    this.pushTrees();

    const selected = model.building();
    if (selected) {
      const next = summariseBuilding(state, selected.id);
      // Compared against what is DISPLAYED rather than against a remembered string: the selected
      // building changes when the player clicks a different one, and that write must get through even
      // if the two happen to summarise identically.
      if (!next || JSON.stringify(next) !== JSON.stringify(selected)) model.setBuilding(next);
    }

    // Wood arriving or a family being freed can turn a red ghost green without the mouse moving.
    placement.refresh();
  }

  /** The zone tint and outline, plus the marks on individual trees. Own zones, tool out only. */
  private pushZones(): void {
    const { driver, model, view } = this.deps;
    const editing = model.brushKind() !== null;

    let cellKey = editing ? "on" : "off";
    const own: { kind: number; cells: readonly number[] }[] = [];
    for (const zone of driver.state.zones) {
      if (zone.owner !== driver.localSlot) continue;
      own.push({ kind: zone.kind, cells: zone.cells });
      cellKey += `${zone.id}:${zone.kind}:${zone.cells.length}:${zone.cells[0] ?? -1},`;
    }
    if (cellKey !== this.lastZoneCells) {
      this.lastZoneCells = cellKey;
      // The GROUND overlay follows the tool: it appears with the brush and goes away with it.
      view.setZones(editing ? own : []);
      // The MINIMAP overlay does not. A minimap is where you look to see where things are, and a zone
      // that vanished from it the moment you put the brush down would make the panel answer a different
      // question depending on what tool you happen to be holding. It is also the only place a zone
      // outside the camera's view is visible at all.
      view.setMinimapZones(own);
    }

    // Marks are keyed on the cells, the felling counts AND the planted list: a felling zone's standing set
    // shrinks by one every time a lumberjack finishes, and a plantation gains a cell every time a forester
    // does. Re-deriving a zone's canonical trees at 20 Hz is exactly what this string avoids.
    let markKey = `${cellKey}|${driver.state.planted.length}|${driver.state.felled.length}`;
    if (editing) {
      for (const zone of driver.state.zones) {
        if (zone.owner !== driver.localSlot) continue;
        if (fellsTrees(zone.kind) || plantsTrees(zone.kind)) markKey += `${zone.id},`;
      }
    }
    if (markKey === this.lastMarks) return;
    this.lastMarks = markKey;

    const felling: { x: number; z: number }[] = [];
    const planting: { x: number; z: number }[] = [];
    if (editing) {
      const ctx = driver.runtime.ctx;
      const planted = new Set(driver.state.planted);
      const felled = new Set(driver.state.felled);
      for (const zone of driver.state.zones) {
        if (zone.owner !== driver.localSlot) continue;
        if (fellsTrees(zone.kind)) {
          // Whatever is STILL STANDING, which is now a set difference rather than a slice from an index:
          // `state.felled` names the trees that are gone, so a mark is anything not in it.
          for (const tree of treesOnCells(ctx, driver.runtime.trees, zone.cells)) {
            if (felled.has(treeKey(tree.chunkKey, tree.index))) continue;
            felling.push({ x: tree.x, z: tree.z });
          }
          // Plus the planted ones on the same ground, which this zone can also take.
          for (const cell of plantedOn(planted, zone.cells)) {
            const tree = plantedTreeAt(ctx, cell);
            felling.push({ x: tree.x, z: tree.z });
          }
        } else if (plantsTrees(zone.kind)) {
          // A nursery marks what is already in the ground, which is also what says how much of it is full.
          for (const cell of plantedOn(planted, zone.cells)) {
            const tree = plantedTreeAt(ctx, cell);
            planting.push({ x: tree.x, z: tree.z });
          }
        }
      }
    }
    view.setZoneTreeMarks(felling, planting);
  }

  /**
   * The crop standing in every PARCEL of every field, for every player.
   *
   * Every player's, like the trees and for the same reason: a sown field is the world having changed, and
   * a crop that appeared only for its owner would be two windows disagreeing about the ground. The fog
   * decides whether it can be SEEN — the material is patched, so an unexplored field draws nothing.
   *
   * One entry per parcel rather than per field, because that is the unit the simulation grows: a 150-cell
   * field is three strips on three clocks, and a stage per field could only show the whole thing as one.
   *
   * ## Why this pushes on a plain fingerprint and needs no clock
   *
   * A parcel's stage is derived from `grownTicks`, so unlike the trees — whose SIZE changes continuously
   * and needs a re-push on a timer — the answer here only ever changes at a discrete moment. Recomputing
   * the fingerprint every tick and finding it unmoved costs a handful of integer comparisons, and when a
   * parcel does ripen the fingerprint moves on that exact tick. `CropLayer` then rebuilds only the two
   * buckets of the field that changed.
   */
  private pushCrops(): void {
    const { driver, view } = this.deps;
    const now = driver.state.grownTicks;
    let key = "";
    const fields: CropField[] = [];
    for (const zone of driver.state.zones) {
      if (!growsCrop(zone.kind)) continue;
      for (let parcel = 0; parcel < parcelCount(zone.cells.length); parcel++) {
        const stage = stageOf(zone, parcel, now);
        // Bare earth carries no crop, so it is left out of the list entirely rather than drawn empty.
        if (stage === FieldStage.Unsown) continue;
        const cells = parcelCells(zone.cells, parcel);
        fields.push({ zoneId: zone.id, cells, stage });
        key += `${zone.id}:${parcel}:${stage}:${cells.length},`;
      }
    }
    if (key === this.lastCrops) return;
    this.lastCrops = key;
    view.setCrops(fields);
  }

  /**
   * The flock on every pasture: ten sheep per shepherd working it.
   *
   * Derived from the zone and the families on it, so there is nothing to store and nothing to clean up when
   * a shepherd is taken off — the flock is simply not derived any more. A pasture with nobody on it has no
   * sheep, which is what makes the staffing of a meadow visible without a label.
   *
   * Fingerprinted on the SHEPHERD COUNT rather than on the families themselves: which family herds a
   * pasture changes nothing on screen, and hashing the roster would rebuild the flock every time a worker
   * changed phase.
   */
  private pushPastures(): void {
    const { driver, view } = this.deps;
    const state = driver.state;
    let key = "";
    const pastures: Pasture[] = [];
    for (const zone of state.zones) {
      if (zone.kind !== ZoneKind.Meadow) continue;
      let shepherds = 0;
      for (const family of state.families) {
        if (family.zoneId === zone.id && family.job === JobKind.Shepherd) shepherds++;
      }
      if (shepherds === 0) continue;
      pastures.push({ cells: zone.cells, shepherds });
      key += `${zone.id}:${shepherds}:${zone.cells.length},`;
    }
    if (key === this.lastPastures) return;
    this.lastPastures = key;
    view.setPastures(pastures);
  }

  /**
   * Which trees are gone and which have been added, for the vegetation itself.
   *
   * Array IDENTITY on both sets, not a fingerprint: every command that plants or fells replaces the array
   * rather than mutating it, which is the property `zoneMapFor` relies on too. A length check would miss a
   * tree being felled and another planted in the same tick.
   */
  private pushTrees(): void {
    const { driver, view } = this.deps;
    const state: GameState = driver.state;

    if (state.felled !== this.lastFelled) {
      this.lastFelled = state.felled;
      view.setFelledTrees(felledTrees(state));
    }
    if (state.planted !== this.lastPlanted) {
      this.lastPlanted = state.planted;
      this.lastGrowthStep = Math.floor(state.grownTicks / GROWTH_STEP_TICKS);
      view.setPlantedTrees(plantedByChunk(state, driver.runtime.ctx));
      return;
    }

    // Growth is the one thing about a tree that changes with no command behind it, so identity alone would
    // freeze every sapling at the size it was planted until the next fell. Re-pushed on a clock instead,
    // once a second: 300 steps over the five minutes a tree takes, which is smooth at any zoom, and a push
    // is a rebuild of the planted instance arrays rather than of the vegetation.
    //
    // Gated on something actually GROWING, because the common case is a mature plantation where every push
    // would produce the identical arrays — and on `grownTicks` rather than `tick`, which is what makes a
    // paused match stop growing on screen exactly as it has stopped growing in the simulation. On the relay
    // tick this comment used to be wrong in both halves: the clock kept stepping AND the trees kept
    // maturing, because `grownPlanted` measured against the same number.
    const step = Math.floor(state.grownTicks / GROWTH_STEP_TICKS);
    if (step === this.lastGrowthStep) return;
    this.lastGrowthStep = step;
    let growing = false;
    for (const tick of state.plantedTick) {
      if (state.grownTicks - tick < TREE_GROW_TICKS) {
        growing = true;
        break;
      }
    }
    if (growing) view.setPlantedTrees(plantedByChunk(state, driver.runtime.ctx));
  }
}
