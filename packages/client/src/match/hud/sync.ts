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
  plantedByChunk,
  plantedOn,
  plantedTreeAt,
  plantsTrees,
  treesOnCells,
  type GameState,
  type Settlement,
} from "@blico/shared";
import type { MatchView } from "../../render/MatchView";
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

export class EconomySync {
  private readonly deps: EconomySyncDeps;
  private lastSettlement = "";
  private lastOptions = "";
  private lastZones = "";
  private lastFamilies = "";
  private lastWorkplaces = "";
  private lastFelling = "";
  private lastPlanted: readonly number[] | null = null;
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
    let markKey = `${cellKey}|${driver.state.planted.length}`;
    if (editing) {
      for (const zone of driver.state.zones) {
        if (zone.owner !== driver.localSlot) continue;
        if (fellsTrees(zone.kind) || plantsTrees(zone.kind)) markKey += `${zone.id}=${zone.count},`;
      }
    }
    if (markKey === this.lastMarks) return;
    this.lastMarks = markKey;

    const felling: { x: number; z: number }[] = [];
    const planting: { x: number; z: number }[] = [];
    if (editing) {
      const ctx = driver.runtime.ctx;
      const planted = new Set(driver.state.planted);
      for (const zone of driver.state.zones) {
        if (zone.owner !== driver.localSlot) continue;
        if (fellsTrees(zone.kind)) {
          // From `count` onward: the first `count` NATURAL trees are the ones already taken (ADR 0028), so
          // what is left is what a mark should point at — and then the planted ones on the same ground,
          // which this zone can also take now.
          const trees = treesOnCells(ctx, driver.runtime.trees, zone.cells);
          for (let k = zone.count; k < trees.length; k++) {
            felling.push({ x: trees[k]!.x, z: trees[k]!.z });
          }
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
   * Which trees are gone and which have been added, for the vegetation itself.
   *
   * Keyed rather than diffed per tree: a felling zone's `count` is the only thing that changes when a
   * natural tree comes down, and `state.planted` is replaced wholesale whenever a planted one goes in or
   * out. So this is two cheap checks per tick against re-deriving every zone's trees at 20 Hz.
   */
  private pushTrees(): void {
    const { driver, view } = this.deps;
    const state: GameState = driver.state;

    let fellingKey = "";
    for (const zone of state.zones) {
      if (fellsTrees(zone.kind)) fellingKey += `${zone.id}:${zone.count},`;
    }
    if (fellingKey !== this.lastFelling) {
      this.lastFelling = fellingKey;
      view.setFelledTrees(felledTrees(state, driver.runtime));
    }
    // Array IDENTITY, not a fingerprint: every command that plants or fells replaces `state.planted`
    // rather than mutating it, which is the same property `zoneMapFor` relies on. A length check would
    // miss a cell being felled and another planted in the same tick.
    if (state.planted !== this.lastPlanted) {
      this.lastPlanted = state.planted;
      view.setPlantedTrees(plantedByChunk(state, driver.runtime.ctx));
    }
  }
}
