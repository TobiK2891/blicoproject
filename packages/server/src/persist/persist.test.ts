/**
 * Saved matches: the file survives a round trip, and a woken match is the match that went to sleep.
 *
 * The central assertion is snapshot equality across `store → JSON → Zod → fromSnapshot → toSnapshot`.
 * That is stronger than it looks, because `snapshot.test.ts` already pins that the snapshot covers
 * every key of `GameState`, `Unit` and `PlayerState`: a field missing from the round trip would fail
 * there, and a field present but dropped here fails below. Together they say the woken state is the
 * state that was saved — which is what "wakes bit-identically" has to mean.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Biome,
  CELL_SIZE,
  createHeightfield,
  DEFAULT_INPUT_DELAY,
  SIM_VERSION,
  TICK_HZ,
  type MatchConfig,
  type SimTerrain,
} from "@blico/shared";
import { Match, type MatchEvents } from "../match/match";
import { MatchStore } from "./store";
import { PERSIST_FORMAT_VERSION, StoredMatchSchema } from "./schema";

const SIZE = 65;
const BAKE_HASH = "a".repeat(64);

/** Flat, entirely walkable, two spawns. Nothing here is about terrain. */
function terrain(): SimTerrain {
  const field = createHeightfield(SIZE, CELL_SIZE);
  field.data.fill(40);
  return {
    size: SIZE,
    cellSize: CELL_SIZE,
    seed: 7,
    field,
    walkable: new Uint8Array(SIZE * SIZE).fill(1),
    isWater: new Uint8Array(SIZE * SIZE),
    biome: new Uint8Array(SIZE * SIZE).fill(Biome.Grass),
    treeDensity: new Uint8Array(SIZE * SIZE),
    spawns: [
      { x: 10 * CELL_SIZE, z: 10 * CELL_SIZE },
      { x: 50 * CELL_SIZE, z: 50 * CELL_SIZE },
    ],
  };
}

function config(): MatchConfig {
  return {
    tickHz: TICK_HZ,
    inputDelayTicks: DEFAULT_INPUT_DELAY,
    seed: 4242,
    simVersion: SIM_VERSION,
    map: { bakeHash: BAKE_HASH, name: "flat", size: SIZE },
  };
}

function silentEvents(): MatchEvents {
  return { toSeat: () => {}, broadcast: () => {} };
}

/** A live match with one seat, already past the context handshake so it can be stepped. */
function liveMatch(code = "AB2CD"): Match {
  const match = new Match(
    code,
    config(),
    terrain(),
    [{ connId: "c1", name: "Ada", color: "blue", spawnIndex: 0, deviceId: "dev-1" }],
    silentEvents(),
  );
  expect(match.confirmReady("c1", match.contextHash)).toBe(true);
  return match;
}

/** Drive the relay forward with empty submissions. One seat, so each submit drains a tick. */
function advance(match: Match, ticks: number): void {
  for (let k = 0; k < ticks; k++) {
    expect(match.submit("c1", match.tick + 1, [])).toBe("accepted");
  }
}

describe("MatchStore", () => {
  let dir: string;
  let store: MatchStore;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "blico-persist-"));
    store = new MatchStore(dir);
    await store.init();
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("round-trips a saved match through the file", async () => {
    const match = liveMatch();
    advance(match, 30);
    const stored = match.store();
    await store.save(stored);

    const loaded = await store.load(stored.code);
    expect(loaded).not.toBeNull();
    expect(loaded!.snapshot).toEqual(stored.snapshot);
    expect(loaded!.seats).toEqual(stored.seats);
    expect(loaded!.config).toEqual(stored.config);
    match.dispose();
  });

  it("carries the resume token, which is the only thing that authorises a return", async () => {
    const match = liveMatch();
    const token = match.seats[0]!.token;
    await store.save(match.store());

    const loaded = await store.load(match.code);
    expect(loaded!.seats[0]!.token).toBe(token);
    match.dispose();
  });

  it("never inlines the map — only its hash", async () => {
    const match = liveMatch();
    await store.save(match.store());
    const text = await readFile(join(dir, "matches", `${match.code}.json`), "utf8");

    // The predecessor's match files were over 99.9 % inlined heightfield (ADR 0005). A flat 65²
    // raster would be ~8 KB of int16 if it were in here; the whole file must stay far below that.
    expect(text).toContain(BAKE_HASH);
    expect(text.length).toBeLessThan(4000);
    match.dispose();
  });

  it("rejects a file that is not valid JSON", async () => {
    await writeFile(join(dir, "matches", "AB2CD.json"), "{ not json", "utf8");
    expect(await store.load("AB2CD")).toBeNull();
  });

  it("rejects a file whose snapshot fails the schema", async () => {
    const match = liveMatch();
    const stored = match.store();
    // A raster size no map has. Restoring against it would give mask bit k a different meaning than
    // every peer's — which presents as a fog bug rather than a desync, so it dies at the boundary.
    const tampered = { ...stored, snapshot: { ...stored.snapshot, size: 100000 } };
    await writeFile(join(dir, "matches", `${stored.code}.json`), JSON.stringify(tampered), "utf8");
    expect(await store.load(stored.code)).toBeNull();
    match.dispose();
  });

  it("rejects a file whose name disagrees with the code inside it", async () => {
    const match = liveMatch("AB2CD");
    await writeFile(join(dir, "matches", "XY3ZW.json"), JSON.stringify(match.store()), "utf8");
    expect(await store.load("XY3ZW")).toBeNull();
    match.dispose();
  });

  it("refuses a path that is not a lobby code", async () => {
    expect(MatchStore.isCode("../etc/passwd")).toBe(false);
    expect(MatchStore.isCode("ab2cd")).toBe(false);
    expect(MatchStore.isCode("AB2C")).toBe(false);
    // The alphabet excludes O, I, L and 0/1 because codes are read aloud.
    expect(MatchStore.isCode("ABOCD")).toBe(false);
    expect(MatchStore.isCode("AB2CD")).toBe(true);
  });

  it("lists only the files that pass the schema", async () => {
    const good = liveMatch("AB2CD");
    await store.save(good.store());
    await writeFile(join(dir, "matches", "XY3ZW.json"), "garbage", "utf8");

    const all = await store.loadAll();
    expect(all.map((entry) => entry.code)).toEqual(["AB2CD"]);
    good.dispose();
  });

  it("sweeps by age and leaves fresh saves alone", async () => {
    const match = liveMatch();
    await store.save(match.store());
    // Nothing is older than the window yet.
    expect(await store.sweep(60_000)).toEqual([]);
    // A zero window makes everything expired, which is the same code path a 30-day one takes.
    expect(await store.sweep(-1)).toEqual([match.code]);
    expect(await store.load(match.code)).toBeNull();
    match.dispose();
  });
});

describe("waking a dormant match", () => {
  it("restores the exact state the match went to sleep with", () => {
    const first = liveMatch();
    advance(first, 45);
    const stored = first.store();
    first.dispose();

    const woken = new Match(stored.code, stored.config, terrain(), [], silentEvents(), {
      snapshot: stored.snapshot,
      seats: stored.seats,
    });

    expect(woken.tick).toBe(stored.snapshot.tick);
    expect(woken.snapshot()).toEqual(stored.snapshot);
    // Same map, same derivation — so the hash a returning client must match is unchanged.
    expect(woken.contextHash).toBe(first.contextHash);
    woken.dispose();
  });

  it("brings every seat back away, unconfirmed, with its token intact", () => {
    const first = liveMatch();
    const token = first.seats[0]!.token;
    const stored = first.store();
    first.dispose();

    const woken = new Match(stored.code, stored.config, terrain(), [], silentEvents(), {
      snapshot: stored.snapshot,
      seats: stored.seats,
    });

    const seat = woken.seats[0]!;
    expect(seat.state).toBe("away");
    expect(seat.connId).toBeNull();
    // The important half: a returning player must download the bake and confirm the context hash
    // before the relay counts them, or a slow download forces the deadline path once per tick.
    expect(seat.simReady).toBe(false);
    expect(seat.token).toBe(token);
    expect(woken.isDormant).toBe(true);
    woken.dispose();
  });

  it("continues from the restored tick rather than from zero", () => {
    const first = liveMatch();
    advance(first, 20);
    const stored = first.store();
    first.dispose();

    const woken = new Match(stored.code, stored.config, terrain(), [], silentEvents(), {
      snapshot: stored.snapshot,
      seats: stored.seats,
    });
    woken.rejoin(woken.seats[0]!, "c1", "dev-1");
    expect(woken.confirmReady("c1", woken.contextHash)).toBe(true);
    advance(woken, 5);
    expect(woken.tick).toBe(stored.snapshot.tick + 5);
    woken.dispose();
  });
});

describe("the stored envelope", () => {
  it("pins the format version, so a layout change is a deliberate bump", () => {
    const match = liveMatch();
    expect(match.store().v).toBe(PERSIST_FORMAT_VERSION);
    match.dispose();
  });

  it("records the sim version that produced the snapshot", () => {
    const match = liveMatch();
    // The hub refuses to wake a match saved under different rules. Without this field the snapshot
    // would be restored into a simulation that no longer means what it says.
    expect(match.store().config.simVersion).toBe(SIM_VERSION);
    match.dispose();
  });

  it("accepts its own output", () => {
    const match = liveMatch();
    expect(StoredMatchSchema.safeParse(JSON.parse(JSON.stringify(match.store()))).success).toBe(
      true,
    );
    match.dispose();
  });
});
