/**
 * The parcel arithmetic, on its own.
 *
 * Pure functions over a cell list, so they can be tested without a context, a runtime or a tick — which is
 * the point of having them in their own module. The two things worth being paranoid about are the boundary
 * cases of `max(1, floor)` and the re-fit, because both fail QUIETLY: a wrong count means a field supports
 * the wrong number of farmers, and a botched re-fit moves a crop somebody was waiting on.
 */

import { describe, expect, it } from "vitest";
import { MAX_ZONE_CELLS, PARCEL_CELLS } from "../../protocol/limits";
import { RIPEN_TICKS } from "../config";
import type { Zone } from "../types";
import { FieldStage, ZoneKind } from "./types";
import {
  cropTally,
  fitParcels,
  NO_PARCELS,
  parcelCells,
  parcelCount,
  parcelOfCell,
  reapParcel,
  sowParcel,
  stageOf,
  ticksToRipe,
  UNSOWN,
} from "./parcels";

/** A field of `n` cells, ascending from 0, with `ripeAt` fitted to it. */
function field(n: number, ripeAt: readonly number[] = NO_PARCELS): Zone {
  const cells = Array.from({ length: n }, (_, k) => k);
  return {
    id: 1,
    owner: 0,
    settlementId: 1,
    kind: ZoneKind.Agriculture,
    cells,
    ripeAt: fitParcels(ZoneKind.Agriculture, n, ripeAt),
  };
}

describe("how many parcels a field holds", () => {
  it("gives one to any non-empty field, however small", () => {
    // `max(1, …)`, and this is the clause that departs from ADR 0030's density rule. A 30-cell field that
    // supported nobody would be painted ground with no purpose — unlike a 99-cell foraging zone, whose
    // whole point is that area replenishes a stock.
    expect(parcelCount(1)).toBe(1);
    expect(parcelCount(PARCEL_CELLS - 1)).toBe(1);
    expect(parcelCount(PARCEL_CELLS)).toBe(1);
  });

  it("gives nothing to an empty one", () => {
    expect(parcelCount(0)).toBe(0);
  });

  it("floors, so a farmer always gets his fifty cells", () => {
    // The number that makes the rule true. With a ceiling, 60 cells would be two parcels and two farmers —
    // thirty cells each, against the fifty the rule promises.
    expect(parcelCount(60)).toBe(1);
    expect(parcelCount(2 * PARCEL_CELLS - 1)).toBe(1);
    expect(parcelCount(2 * PARCEL_CELLS)).toBe(2);
    expect(parcelCount(149)).toBe(2);
    expect(parcelCount(150)).toBe(3);
  });

  it("stays inside the wire's bound at the largest legal field", () => {
    // `MAX_PARCELS_PER_ZONE` is 96 with headroom above this. The bound existing is not the same as the bound
    // being above the reachable maximum, which is what this asserts.
    expect(parcelCount(MAX_ZONE_CELLS)).toBe(81);
  });
});

describe("which parcel a cell is in", () => {
  it("cuts the cell list into runs of fifty, with the remainder on the last", () => {
    const zone = field(130);
    expect(parcelCount(130)).toBe(2);
    expect(parcelOfCell(zone.cells, 0)).toBe(0);
    expect(parcelOfCell(zone.cells, 49)).toBe(0);
    expect(parcelOfCell(zone.cells, 50)).toBe(1);
    // Cells 100–129 have no parcel of their own: the last one absorbs them, so it holds eighty.
    expect(parcelOfCell(zone.cells, 100)).toBe(1);
    expect(parcelOfCell(zone.cells, 129)).toBe(1);
    expect(parcelCells(zone.cells, 0)).toHaveLength(50);
    expect(parcelCells(zone.cells, 1)).toHaveLength(80);
  });

  it("answers -1 for a cell the zone does not hold", () => {
    // -1 rather than 0, and every caller has to look. Read as an index it would silently sow parcel 0 —
    // invariant 15's failure mode, a wrong number rather than a crash.
    expect(parcelOfCell(field(130).cells, 999)).toBe(-1);
  });

  it("covers every cell exactly once", () => {
    const zone = field(237);
    const seen: number[] = [];
    for (let p = 0; p < parcelCount(zone.cells.length); p++)
      seen.push(...parcelCells(zone.cells, p));
    expect(seen).toEqual([...zone.cells]);
  });

  it("has no parcels outside the count", () => {
    expect(parcelCells(field(60).cells, 1)).toEqual([]);
    expect(parcelCells(field(60).cells, -1)).toEqual([]);
  });
});

describe("what is growing in a parcel", () => {
  it("reads bare, growing and ripe off one integer and the clock", () => {
    const bare = field(130);
    expect(stageOf(bare, 0, 1000)).toBe(FieldStage.Unsown);

    const sown = sowParcel(bare, 0, 1000);
    expect(sown.ripeAt[0]).toBe(1000 + RIPEN_TICKS);
    expect(stageOf(sown, 0, 1000)).toBe(FieldStage.Sown);
    expect(stageOf(sown, 0, 1000 + RIPEN_TICKS - 1)).toBe(FieldStage.Sown);
    expect(stageOf(sown, 0, 1000 + RIPEN_TICKS)).toBe(FieldStage.Ripe);
    expect(ticksToRipe(sown, 0, 1000)).toBe(RIPEN_TICKS);
    expect(ticksToRipe(sown, 0, 1000 + RIPEN_TICKS)).toBe(0);

    expect(reapParcel(sown, 0).ripeAt[0]).toBe(UNSOWN);
    expect(stageOf(reapParcel(sown, 0), 0, 99_999)).toBe(FieldStage.Unsown);
  });

  it("leaves its neighbours alone", () => {
    // The whole point of parcels: one farmer's strip changing must not touch the next farmer's.
    const sown = sowParcel(field(150), 1, 1000);
    expect(stageOf(sown, 0, 1000)).toBe(FieldStage.Unsown);
    expect(stageOf(sown, 1, 1000)).toBe(FieldStage.Sown);
    expect(stageOf(sown, 2, 1000)).toBe(FieldStage.Unsown);
  });

  it("answers bare for a parcel that does not exist", () => {
    // The one place an out-of-range parcel is interpreted, so a caller that lost track of the count reads
    // bare earth rather than reaching past the array.
    expect(stageOf(field(60), 7, 1000)).toBe(FieldStage.Unsown);
  });

  it("counts the three stages for the panel", () => {
    let zone = field(200);
    zone = sowParcel(zone, 0, 0);
    zone = sowParcel(zone, 1, 0);
    expect(cropTally(zone, RIPEN_TICKS)).toEqual({ bare: 2, growing: 0, ripe: 2 });
    expect(cropTally(zone, 1)).toEqual({ bare: 2, growing: 2, ripe: 0 });
  });
});

describe("re-fitting the array when the cells move", () => {
  it("keeps entries by index, so painting more field leaves the strips alone", () => {
    // The assertion that catches a botched re-alignment, which is the failure mode with no symptom at the
    // scene: a player watching a strip ripen would see it go bare because the array was rebuilt rather than
    // extended.
    const ripe = [1000, UNSOWN];
    const grown = fitParcels(ZoneKind.Agriculture, 150, ripe);
    expect(grown).toEqual([1000, UNSOWN, UNSOWN]);
  });

  it("drops off the tail when a field shrinks", () => {
    expect(fitParcels(ZoneKind.Agriculture, 100, [1000, 2000, 3000])).toEqual([1000, 2000]);
  });

  it("is a no-op when the count has not moved, so nothing is reallocated", () => {
    const same = [1000, 2000];
    expect(fitParcels(ZoneKind.Agriculture, 130, same)).toBe(same);
  });

  it("gives every other kind the one shared empty array", () => {
    // Five of the six kinds grow nothing, so a match with no fields at all should allocate nothing for
    // crops — the same trick `EMPTY_PATH` uses for an idle unit.
    for (const kind of [
      ZoneKind.Foraging,
      ZoneKind.Deforestation,
      ZoneKind.Reforestation,
      ZoneKind.Fishing,
      ZoneKind.Meadow,
    ]) {
      expect(fitParcels(kind, 500, [1, 2, 3])).toBe(NO_PARCELS);
    }
  });

  it("reconciles a hostile length against the cell count", () => {
    // What `fromSnapshot` relies on. A payload claiming ninety-six parcels for a three-cell zone is data to
    // reconcile, not a length to trust — the Zod bound stops the array being enormous, this stops it being
    // wrong.
    const hostile = Array.from({ length: 96 }, (_, k) => k + 1);
    expect(fitParcels(ZoneKind.Agriculture, 3, hostile)).toEqual([1]);
  });
});
