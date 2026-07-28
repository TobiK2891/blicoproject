import type { PerspectiveCamera } from "three";
import {
  JobKind,
  JOB_PRODUCES,
  ZONE_JOB,
  ZONE_KEYS,
  jobProblem,
  relocateProblem,
  storeProblem,
  zoneCellAt,
  zoneMapFor,
  zonesOnCell,
  type Family,
  type JobId,
  type RejectReason,
  type ZoneKindId,
} from "@blico/shared";
import { screenToGround } from "../render/core/coords";
import type { MatchDriver } from "./driver";
import type { MatchView } from "../render/MatchView";
import type { ModalTools } from "./modal";

/**
 * Telling one family where to work, where to deliver, and where to live — by clicking it in the world.
 *
 * ## Why the target is clicked and not listed
 *
 * The family panel used to open an in-panel list of every zone and every workplace. That works and it scales
 * badly in exactly the direction the game grew: a settlement with twelve zones offers twelve buttons whose
 * labels are all "Lumberjack — Felling", and none of them says WHICH felling zone. The ground already
 * distinguishes them perfectly, so the ground is the picker.
 *
 * ## Modelled on `placement.ts`, and deliberately not sharing a base class with it
 *
 * The two have the same SHAPE — arm, aim, resolve, cancel, behind a host interface — and nothing else. One
 * previews a rotated ghost against `placeProblem`; this one outlines a zone or a building. A shared base
 * would be an interface with two implementations and no common body, which is a layer that has to be read
 * before either half can be understood.
 *
 * ## Every refusal comes from the simulation's own predicate
 *
 * `jobProblem`, `storeProblem` and `relocateProblem` are the functions `validate` calls. So a target that
 * looks legal is legal, and there is no second set of rules to drift — the arrangement `placeProblem` set up
 * for buildings and `summary.ts` already uses for the build menu.
 */

/** What the next world click is going to decide. */
export const AimKind = {
  /** A zone, or a workplace building: where this family works. */
  Work: 0,
  /** A store: where its output goes. */
  Store: 1,
  /** Housing: where it lives. */
  Home: 2,
} as const;

export type AimKindId = (typeof AimKind)[keyof typeof AimKind];

/** One of two zones under the cursor, offered because both are legal. */
export interface AimChoice {
  zoneId: number;
  job: JobId;
  /** i18n key suffix for the zone kind, e.g. `deforestation`. */
  zoneKey: string;
}

export interface AimHost {
  driver: MatchDriver;
  view: MatchView;
  dom: HTMLElement;
  camera: PerspectiveCamera;
  tools: ModalTools;

  /** Called whenever the armed intent, the hover or the pending choice changes. */
  onChange: () => void;
  /** A click that decided nothing, with the reason. An event, not a state — see `PlacementHost`. */
  onRefused: (reason: RejectReason) => void;
}

export class Aim {
  /**
   * The building under the cursor, installed by `attachMatchInput`.
   *
   * Not a host field, because the pick targets live in the input module and building a second set here would
   * be two answers to "which building did that click mean" — the thing ADR 0022 keeps in one place. Null
   * until the input attaches, which is before any pointer event can arrive.
   */
  private pickBuilding: ((clientX: number, clientY: number) => number | null) | null = null;
  private intent: AimKindId | null = null;
  private familyId = 0;
  private choiceNow: { at: { x: number; y: number }; options: AimChoice[] } | null = null;
  private readonly host: AimHost;

  constructor(host: AimHost) {
    this.host = host;
    host.tools.register("aim", {
      isActive: (): boolean => this.active,
      cancel: (): void => this.cancel(),
    });
  }

  /** Called once by `attachMatchInput`, which owns the pick targets. */
  usePick(pick: (clientX: number, clientY: number) => number | null): void {
    this.pickBuilding = pick;
  }

  get active(): boolean {
    return this.intent !== null;
  }

  get kind(): AimKindId | null {
    return this.intent;
  }

  get family(): number {
    return this.familyId;
  }

  /** The two-zone chooser, or null. Positioned at the click, so the answer appears where the question was. */
  get choice(): { at: { x: number; y: number }; options: AimChoice[] } | null {
    return this.choiceNow;
  }

  /**
   * Arm for a family, or disarm by asking for the same thing twice — so the row's button toggles.
   *
   * Claims the pointer, which puts the brush and the placement away. The reverse holds too: arming either of
   * those cancels this, because they all go through `ModalTools`.
   */
  arm(familyId: number, kind: AimKindId): void {
    if (this.intent === kind && this.familyId === familyId) {
      this.cancel();
      return;
    }
    this.intent = kind;
    this.familyId = familyId;
    this.choiceNow = null;
    this.host.tools.claim("aim");
    this.host.onChange();
  }

  cancel(): void {
    if (this.intent === null && this.choiceNow === null) return;
    this.intent = null;
    this.familyId = 0;
    this.choiceNow = null;
    this.host.view.setZonePreview([]);
    this.host.onChange();
  }

  /**
   * Outline what a click here would take.
   *
   * Only the family's OWN settlement, which is not merely an affordance: `zoneMapFor` is built over every
   * player's zones, so an ungated hover would trace an opponent's exact cell set over ground the local player
   * has never seen (invariant 12, ADR 0021).
   */
  hover(clientX: number, clientY: number): void {
    if (this.intent === null) return;
    if (this.intent !== AimKind.Work) {
      this.host.view.setZonePreview([]);
      return;
    }
    const zone = this.zonesUnder(clientX, clientY)[0];
    this.host.view.setZonePreview(zone ? [...zone.cells] : []);
  }

  /**
   * Resolve a click. Returns the reason nothing happened, or null when a command went out.
   *
   * Stays armed only for the chooser: everything else is a one-shot, because the button that armed it names
   * one family and one question.
   */
  resolve(clientX: number, clientY: number): RejectReason | null {
    if (this.intent === null) return null;
    const family = this.familyOf();
    if (!family) return this.refuse("no-such-family");

    if (this.intent === AimKind.Home) return this.resolveHome(family, clientX, clientY);
    if (this.intent === AimKind.Store) return this.resolveStore(family, clientX, clientY);
    return this.resolveWork(family, clientX, clientY);
  }

  /** The player picked one of the two layered zones. */
  chooseZone(zoneId: number, job: number): void {
    const family = this.familyOf();
    if (!family) {
      this.cancel();
      return;
    }
    this.submitJob(family, job as JobId, zoneId);
  }

  /**
   * Where this family works: a workplace BUILDING first, then a zone.
   *
   * Building before zone, which inverts the units-then-buildings order the selection uses and does not
   * conflict with it — no unit is involved. A bakery or a shed standing inside a foraging zone is the smaller
   * and more specific target, and it is the one a click on it means.
   */
  private resolveWork(family: Family, clientX: number, clientY: number): RejectReason | null {
    const buildingId = this.pickBuilding?.(clientX, clientY) ?? null;
    if (buildingId !== null) {
      const job = this.workplaceJob(buildingId, family);
      if (job === null) return this.refuse("wrong-workplace");
      return this.submitJob(family, job, 0, buildingId);
    }

    const zones = this.zonesUnder(clientX, clientY);
    if (zones.length === 0) return this.refuse("no-such-zone");
    if (zones.length > 1) {
      // A managed wood: a nursery over a felling zone, and BOTH are legal for an idle family. A silent
      // layer-order tie-break would make one of the two jobs unassignable for ever — and a modifier key
      // would not do either, for the reason `model.ts` records about the brush: a feature reachable only by
      // holding a key is a feature nobody finds. So the player is asked.
      this.choiceNow = {
        at: { x: clientX, y: clientY },
        options: zones.map((zone) => ({
          zoneId: zone.id,
          job: ZONE_JOB[zone.kind as ZoneKindId],
          zoneKey: zone.key,
        })),
      };
      this.host.onChange();
      return null;
    }
    const zone = zones[0]!;
    return this.submitJob(family, ZONE_JOB[zone.kind as ZoneKindId], zone.id);
  }

  /** Where its output goes. Re-issues `setJob` with the family's current job and zone plus the store. */
  private resolveStore(family: Family, clientX: number, clientY: number): RejectReason | null {
    if (JOB_PRODUCES[family.job] === null) return this.refuse("wrong-store");
    const buildingId = this.pickBuilding?.(clientX, clientY) ?? null;
    if (buildingId === null) return this.refuse("no-such-building");
    const bad = storeProblem(this.host.driver.state, family, family.job, buildingId);
    if (bad) return this.refuse(bad);
    return this.submitJob(family, family.job, family.zoneId, buildingId);
  }

  private resolveHome(family: Family, clientX: number, clientY: number): RejectReason | null {
    const buildingId = this.pickBuilding?.(clientX, clientY) ?? null;
    if (buildingId === null) return this.refuse("no-such-building");
    const bad = relocateProblem(this.host.driver.state, family, buildingId);
    if (bad) return this.refuse(bad);
    this.host.driver.submit({
      type: "relocateFamily",
      owner: this.host.driver.localSlot,
      familyId: family.id,
      homeId: buildingId,
    });
    this.cancel();
    return null;
  }

  /**
   * Send the assignment, after asking the simulation's own predicate.
   *
   * `targetId` carries the building for all three jobs that have one — a transporter's shed, a baker's
   * bakery, and a gatherer's chosen store — which is why one command covers Work and Store both.
   */
  private submitJob(family: Family, job: JobId, zoneId: number, targetId = 0): RejectReason | null {
    const bad = jobProblem(this.host.driver.state, family, job, zoneId, targetId);
    if (bad) return this.refuse(bad);
    this.host.driver.submit({
      type: "setJob",
      owner: this.host.driver.localSlot,
      familyId: family.id,
      job,
      zoneId,
      targetId,
    });
    this.cancel();
    return null;
  }

  /** Which job a building offers, or null when it is not a workplace for this family. */
  private workplaceJob(buildingId: number, family: Family): JobId | null {
    const building = this.host.driver.state.buildings.find((b) => b.id === buildingId);
    if (!building || building.settlementId !== family.settlementId || building.built !== 1) {
      return null;
    }
    // Ordered so a Bakery is a Bakery: it also has storage capacity, so a capacity-first test would offer
    // Transporter for it and the Baker job would be unreachable — the regression `summary.ts` records.
    if (jobProblem(this.host.driver.state, family, JobKind.Baker, 0, buildingId) === null) {
      return JobKind.Baker;
    }
    if (jobProblem(this.host.driver.state, family, JobKind.Transporter, 0, buildingId) === null) {
      return JobKind.Transporter;
    }
    return null;
  }

  /**
   * The zones under the cursor, own settlement only, exclusive layer first.
   *
   * Through the derived owner map rather than a scan of `state.zones`, and asked ON THE CLICK only: the map
   * is an `Int32Array` over the whole zone raster whose staleness check is array identity, and `state.zones`
   * is replaced by every farmer's visit. Asking it per frame would rebuild 16 MB twenty times a second.
   */
  private zonesUnder(
    clientX: number,
    clientY: number,
  ): { id: number; kind: number; key: string; cells: readonly number[] }[] {
    const family = this.familyOf();
    if (!family) return [];
    const { driver } = this.host;
    const ground = screenToGround(
      clientX,
      clientY,
      this.host.dom,
      this.host.camera,
      this.host.view.terrain.field,
    );
    if (!ground) return [];
    const cell = zoneCellAt(driver.runtime.ctx, ground.x, ground.z);
    const ids = zonesOnCell(zoneMapFor(driver.runtime.ctx, driver.state, driver.runtime), cell);
    const out: { id: number; kind: number; key: string; cells: readonly number[] }[] = [];
    for (const id of ids) {
      const zone = driver.state.zones.find((z) => z.id === id);
      if (!zone || zone.settlementId !== family.settlementId) continue;
      out.push({
        id: zone.id,
        kind: zone.kind,
        key: ZONE_KEYS[zone.kind] ?? "",
        cells: zone.cells,
      });
    }
    return out;
  }

  private familyOf(): Family | undefined {
    return this.host.driver.state.families.find((f) => f.id === this.familyId);
  }

  private refuse(reason: RejectReason): RejectReason {
    this.host.onRefused(reason);
    this.cancel();
    return reason;
  }
}
