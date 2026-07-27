/**
 * The hub: everything that outlives a single connection.
 *
 * Lobbies, matches, the bake store and the message handling all meet here. One object rather than
 * module-level singletons, so a test can build a hub with an injected store and no listening socket.
 */

import {
  analyseBake,
  decodeBake,
  DEFAULT_INPUT_DELAY,
  MAP_FORMAT_VERSION,
  MAX_BAKE_BYTES,
  MAX_COMMANDS_PER_TICK,
  MAX_SELECTION,
  SIM_VERSION,
  TICK_HZ,
  TRANSPORT_VERSION,
  checkVersions,
  type C2S,
  type LobbyListEntry,
  type MatchConfig,
  type MyGameEntry,
  type S2C,
  type SimTerrain,
} from "@blico/shared";
import { log } from "./log";
import type { BakeStore } from "./bake/store";
import { toArrayBuffer } from "./bake/bytes";
import { Lobby } from "./lobby/lobby";
import { LobbyRegistry } from "./lobby/registry";
import { Match } from "./match/match";
import type { Seat } from "./match/seats";
import type { MatchStore } from "./persist/store";
import type { StoredMatch } from "./persist/schema";
import type { Connection } from "./net/connection";

const SERVER_VERSIONS = {
  transport: TRANSPORT_VERSION,
  sim: SIM_VERSION,
  mapFormat: MAP_FORMAT_VERSION,
};

export class Hub {
  readonly bakes: BakeStore;
  readonly saves: MatchStore;
  private readonly lobbies = new LobbyRegistry();
  private readonly matches = new Map<string, Match>();
  /**
   * Matches that exist but hold no memory: validated files, nothing derived.
   *
   * Both a match with no connections left and every match found at boot live here. One map for both
   * means waking up is a single code path rather than a boot path and a sleep path that drift.
   */
  private readonly dormant = new Map<string, StoredMatch>();
  private readonly connections = new Map<string, Connection>();
  /** Derived terrain per bake hash, so two matches on one map analyse it once. */
  private readonly terrainCache = new Map<string, SimTerrain>();

  constructor(bakes: BakeStore, saves: MatchStore) {
    this.bakes = bakes;
    this.saves = saves;
  }

  /**
   * Boot: read and validate saved matches, claim their codes, derive nothing.
   *
   * This is the lazy restore. The predecessor built a full `SimContext` per file here — around a
   * minute of hydrology for fifty large maps before the first socket was accepted, for matches nobody
   * may ever return to.
   */
  async init(): Promise<void> {
    for (const stored of await this.saves.loadAll()) {
      if (stored.config.simVersion !== SIM_VERSION) {
        // The rules changed under it. Keeping the file would mean waking a match whose snapshot no
        // longer means what it says; the retention sweep collects it.
        log.warn(`match ${stored.code}: saved at sim ${stored.config.simVersion}, skipping`);
        continue;
      }
      this.dormant.set(stored.code, stored);
      this.lobbies.claim(stored.code);
    }
    if (this.dormant.size > 0) log.info(`${this.dormant.size} saved matches available`);
  }

  add(connection: Connection): void {
    this.connections.set(connection.id, connection);
  }

  /**
   * A connection has gone.
   *
   * Leaving a LOBBY removes the member (migrating the host if needed). Leaving a MATCH marks the seat
   * away and lets the ticks keep flowing — the seat itself is never given up.
   */
  drop(connId: string): void {
    this.connections.delete(connId);
    const lobby = this.lobbies.findByConn(connId);
    if (lobby) {
      const empty = lobby.remove(connId);
      if (empty) {
        this.lobbies.close(lobby.code, true);
        log.info(`lobby ${lobby.code} closed (empty)`);
      } else {
        this.pushLobby(lobby);
      }
    }
    for (const match of this.matches.values()) {
      const seat = match.seatOf(connId);
      if (!seat) continue;
      match.markAway(seat.slot, "disconnect");
      if (match.isDormant) void this.sleep(match);
    }
  }

  /**
   * Put a match with no connections to sleep.
   *
   * Persist, then drop the `SimContext` and `GameState` — 6.1 MB on the largest map, plus whatever the
   * terrain cache holds for it. Only the file remains, and the first `rejoinByCode` rebuilds from it.
   */
  private async sleep(match: Match): Promise<void> {
    if (!this.matches.has(match.code)) return;
    const stored = match.store();
    this.matches.delete(match.code);
    match.dispose();
    this.dormant.set(match.code, stored);
    await this.saves.save(stored);
    // Only after the match is gone: another live match may still be on this map.
    this.releaseTerrain(stored.config.map.bakeHash);
    log.info(`match ${match.code} dormant at tick ${stored.snapshot.tick}`);
  }

  /** Forget derived terrain no live match still needs. */
  private releaseTerrain(bakeHash: string): void {
    for (const match of this.matches.values()) {
      if (match.config.map.bakeHash === bakeHash) return;
    }
    this.terrainCache.delete(bakeHash);
  }

  /**
   * Rebuild a dormant match in memory.
   *
   * The expensive half — `analyseBake` plus `buildSimContext` — happens here and nowhere else, so the
   * boot path and the went-quiet path share one implementation.
   */
  private async wake(code: string): Promise<Match | null> {
    const stored = this.dormant.get(code);
    if (!stored) return null;
    const terrain = await this.terrainFor(stored.config.map.bakeHash);
    if (!terrain) {
      log.warn(`match ${code}: its map is no longer in the store`);
      return null;
    }
    const match = new Match(code, stored.config, terrain, [], this.matchEventsFor(code), {
      snapshot: stored.snapshot,
      seats: stored.seats,
    });
    this.matches.set(code, match);
    this.dormant.delete(code);
    log.info(`match ${code} woke at tick ${match.tick}`);
    return match;
  }

  private connection(id: string): Connection | undefined {
    return this.connections.get(id);
  }

  private pushLobby(lobby: Lobby): void {
    for (const member of lobby.members.values()) {
      this.connection(member.connId)?.send({
        t: "lobbyState",
        snapshot: lobby.snapshotFor(member.connId),
      });
    }
  }

  private matchEventsFor(code: string) {
    return {
      toSeat: (seat: Seat, message: unknown) => {
        if (seat.connId) this.connection(seat.connId)?.send(message as S2C);
      },
      broadcast: (message: unknown) => {
        const match = this.matches.get(code);
        if (!match) return;
        for (const seat of match.seats) {
          if (seat.connId) this.connection(seat.connId)?.send(message as S2C);
        }
      },
      // Fire-and-forget: a slow disk must not stall the relay, and losing the newest save costs at
      // most PERSIST_EVERY_TICKS of play.
      persist: (match: Match) => {
        void this.saves.save(match.store()).catch((error: unknown) => {
          log.warn(`match ${code}: save failed`, { error: String(error) });
        });
      },
    };
  }

  /**
   * Derive the simulation's static terrain from stored bake bytes.
   *
   * The transient peak here is the server's real memory constraint — the full hydrology result is
   * ~28 MB on the largest map before it collapses to the narrow set the context keeps — which is why
   * this is awaited one match at a time rather than in parallel.
   *
   * The biome pass used to be skipped here on the grounds that a match never reads a biome. Zones
   * ended that: the server validates `paintZone` against the same ground rules the client previews,
   * so it needs the same biome and tree-density fields. Costs the cache 2 × size² bytes per map —
   * 8 MB on the largest — and it is not optional, because the alternative is an authority that
   * cannot decide the commands it receives.
   */
  private async terrainFor(bakeHash: string): Promise<SimTerrain | null> {
    const cached = this.terrainCache.get(bakeHash);
    if (cached) return cached;
    const bytes = await this.bakes.get(bakeHash);
    if (!bytes) return null;
    const bake = decodeBake(toArrayBuffer(bytes));
    const analysis = analyseBake(bake);
    const terrain: SimTerrain = {
      size: analysis.size,
      cellSize: analysis.cellSize,
      seed: analysis.seed,
      field: analysis.field,
      walkable: analysis.nav.walkable,
      isWater: analysis.hydrology.isWater,
      biome: analysis.biomeField.biome,
      treeDensity: analysis.biomeField.treeDensity,
      spawns: analysis.spawns,
    };
    this.terrainCache.set(bakeHash, terrain);
    return terrain;
  }

  /** Spawn count from the bake header, so a map's real ceiling is never taken on trust. */
  private async spawnCountOf(bakeHash: string): Promise<number> {
    const bytes = await this.bakes.get(bakeHash);
    if (!bytes) return 0;
    try {
      const bake = decodeBake(toArrayBuffer(bytes));
      return bake.spawns.length;
    } catch {
      return 0;
    }
  }

  /** Hashes nothing may collect: every live lobby's map and every match's map. */
  referencedBakes(): Set<string> {
    const referenced = new Set<string>();
    for (const lobby of this.lobbies.open()) {
      if (lobby.map) referenced.add(lobby.map.bakeHash);
    }
    for (const match of this.matches.values()) referenced.add(match.config.map.bakeHash);
    // A sleeping match still needs its map, or it would wake with nothing to stand on.
    for (const stored of this.dormant.values()) referenced.add(stored.config.map.bakeHash);
    return referenced;
  }

  /**
   * Retention sweep: collect saves past the window, then bakes nothing references.
   *
   * In that order, because a collected match stops referencing its map — running it the other way
   * round would keep every dead match's bake for one more sweep.
   */
  async sweep(retentionMs: number): Promise<void> {
    for (const code of await this.saves.sweep(retentionMs)) {
      this.dormant.delete(code);
      this.lobbies.release(code);
    }
    await this.bakes.sweep(this.referencedBakes(), retentionMs);
  }

  /**
   * Clean shutdown: persist every live match, then tell everyone.
   *
   * Persisting first matters — a client that reconnects to the restarted server must find the match at
   * the tick it left, not at the last periodic save.
   */
  async shutdown(): Promise<void> {
    for (const match of this.matches.values()) {
      try {
        await this.saves.save(match.store());
      } catch (error) {
        log.warn(`match ${match.code}: final save failed`, { error: String(error) });
      }
      match.end("server-shutdown");
    }
    for (const lobby of this.lobbies.open()) {
      for (const member of lobby.members.values()) {
        this.connection(member.connId)?.send({
          t: "lobbyClosed",
          code: lobby.code,
          reason: "server-shutdown",
        });
      }
    }
  }

  /* ------------------------------------------------------------------ dispatch */

  /**
   * Handle one validated message.
   *
   * Already parsed by `dispatch.ts`; nothing here re-validates or casts. `hello` is the only message
   * answered before the handshake, so an unauthenticated client cannot reach anything else.
   */
  async handle(connection: Connection, message: C2S): Promise<void> {
    if (message.t === "hello") {
      this.onHello(connection, message);
      return;
    }
    if (!connection.greeted) {
      connection.fail("bad-message", "say hello first");
      return;
    }

    switch (message.t) {
      case "createLobby":
        await this.onCreateLobby(connection, message);
        return;
      case "joinByCode":
        this.onJoin(connection, message.code);
        return;
      case "listLobbies":
        connection.send({ t: "lobbyList", lobbies: this.lobbyList() });
        return;
      case "leaveLobby": {
        const lobby = this.lobbies.findByConn(connection.id);
        if (!lobby) return;
        if (lobby.remove(connection.id)) this.lobbies.close(lobby.code, true);
        else this.pushLobby(lobby);
        return;
      }
      case "setColor": {
        const lobby = this.lobbies.findByConn(connection.id);
        if (!lobby) return connection.fail("not-in-lobby", "you are not in a lobby");
        lobby.setColour(connection.id, message.color);
        this.pushLobby(lobby);
        return;
      }
      case "setReady": {
        const lobby = this.lobbies.findByConn(connection.id);
        const member = lobby?.members.get(connection.id);
        if (!lobby || !member) return connection.fail("not-in-lobby", "you are not in a lobby");
        member.ready = message.ready;
        this.pushLobby(lobby);
        return;
      }
      case "mapReady": {
        const lobby = this.lobbies.findByConn(connection.id);
        const member = lobby?.members.get(connection.id);
        if (!lobby || !member) return;
        // Only counts for the map the lobby is actually on — a stale confirmation for a previous map
        // must not satisfy the start check.
        if (lobby.map?.bakeHash === message.bakeHash) member.mapReady = true;
        this.pushLobby(lobby);
        return;
      }
      case "startGame":
        await this.onStart(connection);
        return;
      case "simReady":
        this.onSimReady(connection, message.contextHash);
        return;
      case "submitCommands": {
        if (!connection.allowSubmit()) return;
        const match = this.matchOf(connection.id);
        if (!match) return;
        match.submit(connection.id, message.forTick, message.commands);
        return;
      }
      case "checksum": {
        this.matchOf(connection.id)?.reportChecksum(connection.id, message.tick, message.hash);
        return;
      }
      case "requestResync": {
        const match = this.matchOf(connection.id);
        const seat = match?.seatOf(connection.id);
        if (!match || !seat) return;
        this.sendResume(connection, match, seat);
        return;
      }
      case "leaveMatch": {
        const match = this.matchOf(connection.id);
        const seat = match?.seatOf(connection.id);
        if (match && seat) match.markAway(seat.slot, "disconnect");
        return;
      }
      case "rejoinByCode":
        await this.onRejoin(connection, message.code, message.token);
        return;
      case "listMyGames":
        connection.send({ t: "myGames", games: this.myGames(connection) });
        return;
      case "chat": {
        if (!connection.allowChat()) return;
        this.onChat(connection, message.text);
        return;
      }
      case "ping":
        connection.send({ t: "pong", ts: message.ts });
        return;
    }
  }

  private onHello(connection: Connection, message: Extract<C2S, { t: "hello" }>): void {
    const client = {
      transport: message.transport,
      sim: message.sim,
      mapFormat: message.mapFormat,
    };
    connection.versions = client;
    connection.name = message.name;
    connection.deviceId = message.deviceId ?? null;

    const problem = checkVersions(SERVER_VERSIONS, client);
    if (problem?.field === "transport") {
      // The only fatal one: the frames are not mutually parseable, so there is nothing else to say.
      connection.send({
        t: "incompatible",
        field: "transport",
        server: SERVER_VERSIONS,
        client,
      });
      connection.socket.close();
      return;
    }

    connection.greeted = true;
    connection.send({
      t: "welcome",
      connId: connection.id,
      transport: TRANSPORT_VERSION,
      sim: SIM_VERSION,
      mapFormat: MAP_FORMAT_VERSION,
      tickHz: TICK_HZ,
      // From `protocol/limits` and nowhere else. Blico 1's command cap existed in a schema and was
      // never wired to the server that enforced it; one home for every bound is the fix.
      limits: {
        maxCommandsPerTick: MAX_COMMANDS_PER_TICK,
        maxSelection: MAX_SELECTION,
        maxBakeBytes: MAX_BAKE_BYTES,
      },
    });
  }

  /** True when this connection may start or resume a simulation. */
  private simCompatible(connection: Connection): boolean {
    return connection.versions?.sim === SIM_VERSION;
  }

  private async onCreateLobby(
    connection: Connection,
    message: Extract<C2S, { t: "createLobby" }>,
  ): Promise<void> {
    if (!this.simCompatible(connection)) {
      return connection.fail("sim-mismatch", "this client cannot start a match");
    }
    if (this.lobbies.findByConn(connection.id)) {
      return connection.fail("already-in-lobby", "leave your lobby first");
    }
    // A lobby cannot reference a hash the server does not hold, so a `MapRef` never dangles.
    if (!(await this.bakes.has(message.map.bakeHash))) {
      return connection.fail("unknown-bake", "upload the map first");
    }

    const lobby = this.lobbies.create(message.name, message.maxPlayers, connection.id);
    if (!lobby) return connection.fail("internal", "could not allocate a code");
    lobby.add(connection.id, connection.name);
    lobby.setMap(message.map, await this.spawnCountOf(message.map.bakeHash));
    // The host holds the bytes by definition — it just uploaded them.
    const host = lobby.members.get(connection.id);
    if (host) host.mapReady = true;

    log.info(`lobby ${lobby.code} created by ${connection.name}`);
    connection.send({
      t: "lobbyCreated",
      code: lobby.code,
      snapshot: lobby.snapshotFor(connection.id),
    });
  }

  private onJoin(connection: Connection, code: string): void {
    if (this.lobbies.findByConn(connection.id)) {
      return connection.send({ t: "joinError", reason: "already-in-lobby" });
    }
    const lobby = this.lobbies.get(code);
    if (!lobby) {
      // A match answers on the same code — running or asleep — so say so rather than "not found".
      const reason = this.matches.has(code) || this.dormant.has(code) ? "in-game" : "not-found";
      return connection.send({ t: "joinError", reason });
    }
    if (lobby.size >= lobby.maxPlayers) {
      return connection.send({ t: "joinError", reason: "full" });
    }
    lobby.add(connection.id, connection.name);
    this.pushLobby(lobby);
  }

  private async onStart(connection: Connection): Promise<void> {
    if (!this.simCompatible(connection)) {
      return connection.fail("sim-mismatch", "this client cannot start a match");
    }
    const lobby = this.lobbies.findByConn(connection.id);
    if (!lobby) return connection.fail("not-in-lobby", "you are not in a lobby");

    const refusal = lobby.refuseStart(connection.id);
    if (refusal) {
      const code =
        refusal === "not-host"
          ? "not-host"
          : refusal === "no-map"
            ? "no-map"
            : refusal === "too-many-players"
              ? "too-many-players"
              : "not-ready";
      return connection.fail(code, refusal);
    }

    const terrain = await this.terrainFor(lobby.map!.bakeHash);
    if (!terrain) return connection.fail("unknown-bake", "the map is no longer available");

    const config: MatchConfig = {
      tickHz: TICK_HZ,
      inputDelayTicks: DEFAULT_INPUT_DELAY,
      seed: Lobby.newSeed(),
      simVersion: SIM_VERSION,
      map: lobby.map!,
    };

    // Slot = join order, forever. That single fact is what makes command ordering canonical.
    const ordered = lobby.ordered();
    const match = new Match(
      lobby.code,
      config,
      terrain,
      ordered.map((member, index) => ({
        connId: member.connId,
        name: member.name,
        color: member.color,
        spawnIndex: index,
        deviceId: this.connection(member.connId)?.deviceId ?? null,
      })),
      this.matchEventsFor(lobby.code),
    );
    this.matches.set(lobby.code, match);
    // Keep the code claimed: the match answers on it now.
    this.lobbies.close(lobby.code, false);

    for (const seat of match.seats) {
      const target = seat.connId ? this.connection(seat.connId) : undefined;
      target?.send({
        t: "gameStarting",
        code: lobby.code,
        config,
        players: match.matchPlayers(),
        firstTick: 0,
        resumeToken: seat.token,
        contextHash: match.contextHash,
        mySlot: seat.slot,
      });
    }
    log.info(`match ${lobby.code} started with ${match.seats.length} players`);
  }

  private onSimReady(connection: Connection, contextHash: string): void {
    const match = this.matchOf(connection.id);
    if (!match) return;
    if (!match.confirmReady(connection.id, contextHash)) {
      // A clean refusal at tick 0 rather than a mystery desync a hundred ticks in.
      connection.send({ t: "rejoinError", reason: "context-mismatch" });
    }
  }

  private async onRejoin(connection: Connection, code: string, token: string): Promise<void> {
    if (!this.simCompatible(connection)) {
      return connection.send({ t: "rejoinError", reason: "sim-mismatch" });
    }
    // Live first, then asleep. A dormant match is woken only for someone holding a real token, so an
    // unauthorised code guess cannot make the server derive a 33 MB analysis.
    const stored = this.dormant.get(code);
    if (stored && !stored.seats.some((seat) => seat.token === token)) {
      return connection.send({ t: "rejoinError", reason: "bad-token" });
    }
    const match = this.matches.get(code) ?? (await this.wake(code));
    if (!match) return connection.send({ t: "rejoinError", reason: "not-found" });
    const seat = match.seats.find((candidate) => candidate.token === token);
    if (!seat) return connection.send({ t: "rejoinError", reason: "bad-token" });

    match.rejoin(seat, connection.id, connection.deviceId);
    this.sendResume(connection, match, seat);
  }

  private sendResume(connection: Connection, match: Match, seat: Seat): void {
    connection.send({
      t: "resumeState",
      code: match.code,
      config: match.config,
      players: match.matchPlayers(),
      snapshot: match.snapshot(),
      tick: match.tick,
      mySlot: seat.slot,
      awaySlots: match.awaySlots(),
      contextHash: match.contextHash,
    });
  }

  private onChat(connection: Connection, text: string): void {
    const match = this.matchOf(connection.id);
    if (match) {
      const seat = match.seatOf(connection.id);
      const message: S2C = {
        t: "chat",
        slot: seat?.slot ?? -1,
        name: connection.name,
        text,
      };
      for (const other of match.seats) {
        if (other.connId) this.connection(other.connId)?.send(message);
      }
      return;
    }
    const lobby = this.lobbies.findByConn(connection.id);
    if (!lobby) return;
    const member = lobby.members.get(connection.id);
    const message: S2C = {
      t: "chat",
      slot: member?.joinOrder ?? -1,
      name: connection.name,
      text,
    };
    for (const other of lobby.members.values()) {
      this.connection(other.connId)?.send(message);
    }
  }

  private matchOf(connId: string): Match | undefined {
    for (const match of this.matches.values()) {
      if (match.seatOf(connId)) return match;
    }
    return undefined;
  }

  private lobbyList(): LobbyListEntry[] {
    return this.lobbies.open().map((lobby) => ({
      code: lobby.code,
      name: lobby.name,
      players: lobby.size,
      maxPlayers: lobby.maxPlayers,
      mapName: lobby.map?.name ?? "",
    }));
  }

  /**
   * Matches this device holds a seat in.
   *
   * `deviceId` scopes the LISTING and nothing else — the token is what authorises a rejoin. Keeping
   * them separate is what stops a listing key from being a way into somebody's match.
   */
  private myGames(connection: Connection): MyGameEntry[] {
    const games: MyGameEntry[] = [];
    for (const match of this.matches.values()) {
      const seat = match.seats.find(
        (candidate) =>
          candidate.connId === connection.id ||
          (connection.deviceId !== null && candidate.deviceId === connection.deviceId),
      );
      if (!seat) continue;
      games.push({
        code: match.code,
        mapName: match.config.map.name,
        slot: seat.slot,
        tick: match.tick,
        players: match.seats.length,
        ended: match.isEnded,
      });
    }
    // Asleep counts too — answering this from the validated file is the whole reason the boot path
    // reads without deriving.
    if (connection.deviceId !== null) {
      for (const stored of this.dormant.values()) {
        const seat = stored.seats.find((candidate) => candidate.deviceId === connection.deviceId);
        if (!seat) continue;
        games.push({
          code: stored.code,
          mapName: stored.config.map.name,
          slot: seat.slot,
          tick: stored.snapshot.tick,
          players: stored.seats.length,
          ended: false,
        });
      }
    }
    return games;
  }
}
