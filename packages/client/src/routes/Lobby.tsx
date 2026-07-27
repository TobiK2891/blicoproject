import { For, Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { useNavigate, useParams } from "@solidjs/router";
import {
  COLOR_PALETTE,
  LOBBY_LIMITS,
  MAP_SIZES,
  MAP_SIZE_KEYS,
  type MapSizeKey,
  type PlayerColor,
} from "@blico/shared";
import { useI18n } from "../i18n";
import { useSession } from "../net/session";
import { ensureBakeUploaded, fetchBake } from "../net/bakeTransfer";
import { listHostableMaps, type LibraryMap } from "../game/mapLibrary";
import { makeMap } from "../game/mapMaker";
import { rememberGame } from "../game/savedGames";
import { playDone, playError } from "../audio/sound";

/**
 * The lobby: create, join, pick a map, get everybody holding it, start.
 *
 * ## Three ways in, and none of them is a credential
 *
 * A typed code, the public list and "my games". The first two reach an OPEN lobby; the third reaches a
 * running or sleeping match and is handled by `MyGames`, because rejoining needs a token this route
 * never sees.
 *
 * ## `mapReady`, and why it gates the start
 *
 * Every member confirms it holds the bytes before the host may start. Without that, a player who is
 * still downloading joins the relay's must-submit set and forces the deadline path once per tick for
 * the length of the download — the piece the predecessor never needed because it inlined the map, and
 * the piece a naive port would miss.
 */

/** Transfer or generation progress, shown as one line rather than two competing bars. */
type Busy = { key: string; fraction: number } | null;

export function Lobby() {
  const { t, n } = useI18n();
  const navigate = useNavigate();
  const params = useParams<{ code?: string }>();
  const session = useSession();

  const [maps, setMaps] = createSignal<LibraryMap[]>([]);
  const [busy, setBusy] = createSignal<Busy>(null);
  const [seed, setSeed] = createSignal(Math.floor(Math.random() * 0xffffffff));
  const [sizeKey, setSizeKey] = createSignal<MapSizeKey>("medium");
  const [spawnCount, setSpawnCount] = createSignal(4);
  const [lobbyName, setLobbyName] = createSignal("");
  const [joinCode, setJoinCode] = createSignal(params.code?.toUpperCase() ?? "");
  const [chatDraft, setChatDraft] = createSignal("");

  const lobby = session.lobby;
  const me = () => lobby()?.players.find((player) => player.joinOrder === lobby()!.you);
  const isHost = () => me()?.isHost ?? false;

  onMount(() => {
    void listHostableMaps().then(setMaps);
    session.send({ t: "listLobbies" });
    // The list goes stale as other people create and leave lobbies; polling is simpler than a
    // subscription and this screen is not on a budget.
    const poll = window.setInterval(() => {
      if (!lobby()) session.send({ t: "listLobbies" });
    }, 4000);
    onCleanup(() => window.clearInterval(poll));

    // Deep link: /lobby/ABC23 joins directly.
    if (params.code && !lobby()) session.send({ t: "joinByCode", code: params.code.toUpperCase() });
  });

  /**
   * Download the lobby's map, then confirm.
   *
   * Runs for every member including the host — the host's `mapReady` is already set server-side, and
   * `fetchBake` hits its own cache, so this is a no-op there rather than a special case.
   */
  createEffect(() => {
    const current = lobby();
    const mine = me();
    if (!current?.map || !mine || mine.mapReady) return;
    const hash = current.map.bakeHash;
    void (async () => {
      try {
        setBusy({ key: "lobby.busy.downloading", fraction: 0 });
        await fetchBake(hash, (progress) =>
          setBusy({ key: `lobby.busy.${progress.phase}`, fraction: progress.fraction }),
        );
        setBusy(null);
        session.send({ t: "mapReady", bakeHash: hash });
      } catch (error) {
        setBusy(null);
        playError();
        console.warn("lobby: map download failed", error);
      }
    })();
  });

  /** A start message means this route is done. The token is written BEFORE navigating. */
  onMount(() => {
    const off = session.on((message) => {
      if (message.t !== "gameStarting") return;
      // Written first, because it is the only thing that gets this player back in after a reload — and a
      // navigation that happened first could be interrupted by one.
      rememberGame({
        code: message.code,
        token: message.resumeToken,
        mapName: message.config.map.name,
        slot: message.mySlot,
      });
      playDone();
      navigate(`/match/${message.code}`);
    });
    onCleanup(off);
  });

  const createWithMap = async (map: LibraryMap) => {
    try {
      setBusy({ key: "lobby.busy.uploading", fraction: -1 });
      const bytes = await fetchBake(map.bakeHash);
      await ensureBakeUploaded(map.bakeHash, bytes, (progress) =>
        setBusy({ key: `lobby.busy.${progress.phase}`, fraction: progress.fraction }),
      );
      setBusy(null);
      // The server refuses a hash it does not hold, so the upload has to complete first.
      session.send({
        t: "createLobby",
        name: lobbyName() || t("lobby.defaultName"),
        maxPlayers: Math.min(LOBBY_LIMITS.maxPlayers, Math.max(LOBBY_LIMITS.minPlayers, spawnCount())),
        map: { bakeHash: map.bakeHash, name: map.name, size: map.size },
      });
    } catch (error) {
      setBusy(null);
      playError();
      console.warn("lobby: could not host this map", error);
    }
  };

  const createWithNewMap = async () => {
    try {
      const made = await makeMap({
        seed: seed(),
        sizeKey: sizeKey(),
        spawnCount: spawnCount(),
        name: t("lobby.generatedName", { seed: seed() }),
        onProgress: (fraction) => setBusy({ key: "lobby.busy.generating", fraction }),
      });
      setMaps(await listHostableMaps());
      await ensureBakeUploaded(made.bakeHash, made.bytes, (progress) =>
        setBusy({ key: `lobby.busy.${progress.phase}`, fraction: progress.fraction }),
      );
      setBusy(null);
      session.send({
        t: "createLobby",
        name: lobbyName() || t("lobby.defaultName"),
        maxPlayers: Math.min(LOBBY_LIMITS.maxPlayers, Math.max(LOBBY_LIMITS.minPlayers, made.spawnCount)),
        map: { bakeHash: made.bakeHash, name: made.name, size: made.size },
      });
    } catch (error) {
      setBusy(null);
      playError();
      console.warn("lobby: generation failed", error);
    }
  };

  const colourTaken = (colour: PlayerColor) =>
    lobby()?.players.some(
      (player) => player.color === colour && player.joinOrder !== lobby()!.you,
    ) ?? false;

  const canStart = () => {
    const current = lobby();
    if (!current || !isHost()) return false;
    if (!current.map) return false;
    if (current.players.length < LOBBY_LIMITS.minPlayers) return false;
    if (current.players.length > current.spawnCount) return false;
    return current.players.every((player) => player.ready && player.mapReady);
  };

  return (
    <div class="lobby">
      <header class="lobby-head">
        <button type="button" class="ed-ghost" onClick={() => navigate("/")}>
          {t("common.back")}
        </button>
        <h1>{t("lobby.title")}</h1>
        <label class="lobby-name">
          {t("lobby.yourName")}
          <input
            type="text"
            maxLength={LOBBY_LIMITS.nameMaxLen}
            value={session.name()}
            onInput={(event) => session.setName(event.currentTarget.value)}
          />
        </label>
        <span class={`lobby-link lobby-link-${session.link()}`}>
          {t(`lobby.link.${session.link()}`)}
        </span>
      </header>

      <Show when={session.incompatible()}>
        {(problem) => (
          <div class="lobby-banner lobby-danger">
            {t(`lobby.incompatible.${problem().field}`, { server: problem().server })}
          </div>
        )}
      </Show>

      <Show when={session.error()}>
        {(problem) => (
          <div class="lobby-banner">
            {/* A server error code this build has no string for renders as the key itself — visible,
                never a crash, and it carries the code a bug report needs. */}
            <span class="selectable">{t(`lobby.error.${problem().code}`)}</span>
            <button type="button" class="ed-ghost" onClick={session.clearError}>
              {t("common.dismiss")}
            </button>
          </div>
        )}
      </Show>

      <Show when={busy()}>
        {(state) => (
          <div class="lobby-banner">
            <span>{t(state().key)}</span>
            <Show when={state().fraction >= 0}>
              <div class="match-loading-bar">
                <div
                  class="match-loading-fill"
                  style={{ width: `${Math.round(state().fraction * 100)}%` }}
                />
              </div>
            </Show>
          </div>
        )}
      </Show>

      <Show when={lobby()} fallback={<LobbyBrowser />}>
        {(current) => (
          <div class="lobby-room">
            <section class="lobby-panel">
              <h2>
                {current().name} · <span class="selectable lobby-code">{current().code}</span>
              </h2>
              <p class="hud-dim">
                {current().map
                  ? t("lobby.mapLine", {
                      name: current().map!.name,
                      spawns: current().spawnCount,
                    })
                  : t("lobby.noMap")}
              </p>

              <ul class="lobby-players">
                <For each={current().players}>
                  {(player) => (
                    <li>
                      <span class={`lobby-swatch lobby-${player.color}`} />
                      <span>{player.name}</span>
                      <Show when={player.isHost}>
                        <span class="hud-dim">{t("lobby.isHost")}</span>
                      </Show>
                      <span class="hud-dim">
                        {player.mapReady ? "" : t("lobby.downloading")}{" "}
                        {player.ready ? t("lobby.ready") : t("lobby.notReady")}
                      </span>
                    </li>
                  )}
                </For>
              </ul>

              <div class="lobby-colours">
                <For each={COLOR_PALETTE}>
                  {(colour) => (
                    <button
                      type="button"
                      class={`lobby-swatch lobby-${colour}`}
                      disabled={colourTaken(colour)}
                      aria-label={colour}
                      onClick={() => session.send({ t: "setColor", color: colour })}
                    />
                  )}
                </For>
              </div>

              <div class="lobby-actions">
                <button
                  type="button"
                  class="ed-chip"
                  onClick={() =>
                    session.send({ t: "setReady", ready: !(me()?.ready ?? false) })
                  }
                >
                  {me()?.ready ? t("lobby.unready") : t("lobby.setReady")}
                </button>
                <Show when={isHost()}>
                  <button
                    type="button"
                    class="ed-primary"
                    disabled={!canStart()}
                    onClick={() => session.send({ t: "startGame" })}
                  >
                    {t("lobby.start")}
                  </button>
                </Show>
                <button
                  type="button"
                  class="ed-ghost"
                  onClick={() => session.send({ t: "leaveLobby" })}
                >
                  {t("lobby.leave")}
                </button>
              </div>
              <Show when={isHost() && !canStart()}>
                <p class="hud-dim">{t("lobby.startBlocked")}</p>
              </Show>
            </section>

            <section class="lobby-panel">
              <h2>{t("lobby.chat")}</h2>
              <ul class="lobby-chat selectable">
                <For each={session.chat()}>
                  {(line) => (
                    <li>
                      <strong>{line.name}</strong> {line.text}
                    </li>
                  )}
                </For>
              </ul>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  const text = chatDraft().trim();
                  if (text) session.send({ t: "chat", text });
                  setChatDraft("");
                }}
              >
                <input
                  type="text"
                  maxLength={240}
                  value={chatDraft()}
                  placeholder={t("lobby.chatPlaceholder")}
                  onInput={(event) => setChatDraft(event.currentTarget.value)}
                />
              </form>
            </section>
          </div>
        )}
      </Show>
    </div>
  );

  /** The pre-lobby screen: join something, or host something. */
  function LobbyBrowser() {
    return (
      <div class="lobby-room">
        <section class="lobby-panel">
          <h2>{t("lobby.join")}</h2>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const code = joinCode().trim().toUpperCase();
              if (code) session.send({ t: "joinByCode", code });
            }}
          >
            <input
              type="text"
              class="lobby-code-input"
              maxLength={5}
              placeholder={t("lobby.codePlaceholder")}
              value={joinCode()}
              onInput={(event) => setJoinCode(event.currentTarget.value.toUpperCase())}
            />
            <button type="submit" class="ed-chip">
              {t("lobby.joinByCode")}
            </button>
          </form>

          <h3>{t("lobby.publicList")}</h3>
          <ul class="lobby-list">
            <For
              each={session.lobbyList()}
              fallback={<li class="hud-dim">{t("lobby.noneOpen")}</li>}
            >
              {(entry) => (
                <li>
                  <button
                    type="button"
                    class="ed-chip"
                    onClick={() => session.send({ t: "joinByCode", code: entry.code })}
                  >
                    {entry.name} · {entry.mapName} · {entry.players}/{entry.maxPlayers}
                  </button>
                </li>
              )}
            </For>
          </ul>
        </section>

        <section class="lobby-panel">
          <h2>{t("lobby.host")}</h2>
          <label>
            {t("lobby.lobbyName")}
            <input
              type="text"
              maxLength={LOBBY_LIMITS.lobbyNameMaxLen}
              value={lobbyName()}
              onInput={(event) => setLobbyName(event.currentTarget.value)}
            />
          </label>

          <h3>{t("lobby.fromLibrary")}</h3>
          <ul class="lobby-list">
            <For each={maps()} fallback={<li class="hud-dim">{t("lobby.noMaps")}</li>}>
              {(map) => (
                <li>
                  <button type="button" class="ed-chip" onClick={() => void createWithMap(map)}>
                    {map.name} · {map.size}² · {n(map.bytes / 1024, 0)} KiB
                  </button>
                </li>
              )}
            </For>
          </ul>

          <h3>{t("lobby.generate")}</h3>
          <div class="lobby-gen">
            <label>
              {t("lobby.seed")}
              <input
                type="number"
                value={seed()}
                onInput={(event) => setSeed(Number(event.currentTarget.value) | 0)}
              />
            </label>
            <button
              type="button"
              class="ed-ghost"
              onClick={() => setSeed(Math.floor(Math.random() * 0xffffffff))}
            >
              {t("lobby.reroll")}
            </button>
            <label>
              {t("lobby.size")}
              <select
                value={sizeKey()}
                onChange={(event) => setSizeKey(event.currentTarget.value as MapSizeKey)}
              >
                {/* Labelled by extent, exactly as the editor does — "8 km" tells a host something
                    "medium" does not, and it needs no translation. */}
                <For each={MAP_SIZE_KEYS}>
                  {(key) => (
                    <option value={key}>{n(MAP_SIZES[key].extent / 1000, 0)} km</option>
                  )}
                </For>
              </select>
            </label>
            <label>
              {t("lobby.players")}
              <input
                type="number"
                min={LOBBY_LIMITS.minPlayers}
                max={LOBBY_LIMITS.maxPlayers}
                value={spawnCount()}
                onInput={(event) => setSpawnCount(Number(event.currentTarget.value) | 0)}
              />
            </label>
            <button
              type="button"
              class="ed-primary"
              disabled={busy() !== null}
              onClick={() => void createWithNewMap()}
            >
              {t("lobby.generateAndHost")}
            </button>
          </div>
          <p class="hud-dim">{t("lobby.generateHint")}</p>
        </section>
      </div>
    );
  }
}
