import { For, Show, onCleanup, onMount } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { useI18n } from "../i18n";
import { useSession } from "../net/session";
import { forgetGame, loadSavedGames } from "../game/savedGames";

/**
 * Matches this browser holds a seat in.
 *
 * Two sources, deliberately: the server's listing (scoped by device id, so it survives a reinstall of
 * nothing but tells you the code and the tick) and this browser's saved tokens. A row needs BOTH to be
 * actionable — the listing to know the match still exists, the token to be let in — which is the whole
 * point of keeping them separate. A listing key that also authorised would be a listing key that leaks
 * a match.
 *
 * A token without a listing is shown too, greyed: the match may simply be asleep on a server that is
 * not running, and silently hiding it would look like the save was lost.
 */
export function MyGames() {
  const { t, n } = useI18n();
  const navigate = useNavigate();
  const session = useSession();

  onMount(() => {
    session.send({ t: "listMyGames" });
    const poll = window.setInterval(() => session.send({ t: "listMyGames" }), 5000);
    onCleanup(() => window.clearInterval(poll));
  });

  const saved = () => loadSavedGames();
  const liveCodes = () => new Set(session.myGames().map((game) => game.code));

  return (
    <div class="lobby">
      <header class="lobby-head">
        <button type="button" class="ed-ghost" onClick={() => navigate("/")}>
          {t("common.back")}
        </button>
        <h1>{t("menu.myGames")}</h1>
        <span class={`lobby-link lobby-link-${session.link()}`}>
          {t(`lobby.link.${session.link()}`)}
        </span>
      </header>

      <div class="lobby-room">
        <section class="lobby-panel">
          <h2>{t("myGames.resumable")}</h2>
          <ul class="lobby-list">
            <For each={session.myGames()} fallback={<li class="hud-dim">{t("myGames.none")}</li>}>
              {(game) => (
                <li>
                  <button
                    type="button"
                    class="ed-chip"
                    disabled={!saved().some((entry) => entry.code === game.code)}
                    onClick={() => navigate(`/match/${game.code}`)}
                  >
                    <span class="selectable">{game.code}</span> · {game.mapName} ·{" "}
                    {t("myGames.atTick", { tick: n(game.tick, 0) })} ·{" "}
                    {t("myGames.players", { count: game.players })}
                  </button>
                  <Show when={!saved().some((entry) => entry.code === game.code)}>
                    {/* The seat is still ours on the server, but the token that proves it is gone from
                        this browser. Stated plainly rather than hidden, because there is nothing the
                        player can do about it and a missing row invites bug reports. */}
                    <span class="hud-dim">{t("myGames.noToken")}</span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </section>

        <section class="lobby-panel">
          <h2>{t("myGames.saved")}</h2>
          <ul class="lobby-list">
            <For each={saved()} fallback={<li class="hud-dim">{t("myGames.noneSaved")}</li>}>
              {(entry) => (
                <li>
                  <button
                    type="button"
                    class="ed-chip"
                    onClick={() => navigate(`/match/${entry.code}`)}
                  >
                    <span class="selectable">{entry.code}</span> · {entry.mapName}
                    <Show when={!liveCodes().has(entry.code)}>
                      {" "}
                      <span class="hud-dim">{t("myGames.notListed")}</span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    class="ed-ghost"
                    onClick={() => {
                      forgetGame(entry.code);
                      session.send({ t: "listMyGames" });
                    }}
                  >
                    {t("myGames.forget")}
                  </button>
                </li>
              )}
            </For>
          </ul>
        </section>
      </div>
    </div>
  );
}
