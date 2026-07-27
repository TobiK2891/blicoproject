import { For, Show } from "solid-js";
import { useI18n } from "../../i18n";
import type { HudModel } from "./model";

/**
 * Colour, name, present-or-away. Nothing else, because there is nothing else yet.
 *
 * No score, no resources and no ping column: this scope has none of those, and a panel with empty
 * columns reads as broken rather than as unfinished.
 *
 * Away is stated without a countdown on purpose — a seat is never given up, so there is nothing to
 * count down to. The predecessor paused the whole match on absence and showed a timer; here the ticks
 * keep flowing and the units hold position.
 */
export function PlayerList(props: { model: HudModel; localSlot: number }) {
  const { t } = useI18n();
  return (
    <div class="hud-panel hud-players" style={{ "grid-area": "top-left" }}>
      <For each={props.model.players()}>
        {(player) => (
          <div class="hud-player">
            <span class={`lobby-swatch lobby-${player.color}`} />
            <span classList={{ "hud-you": player.slot === props.localSlot }}>{player.name}</span>
            <Show when={player.away}>
              <span class="hud-dim">{t("match.player.away")}</span>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}
