import { For, Show } from "solid-js";
import { GOOD_KEYS } from "@blico/shared";
import { useI18n } from "../../i18n";
import type { HudModel } from "./model";

/**
 * Four goods, four counts, and how full the settlement's stores are.
 *
 * The icons are the authored art, downscaled to 128² by `tools/icons.mjs` — a good's file is named
 * after the GOOD and not after its source art, so the grain icon is `grain.png` even though it was
 * drawn as wheat.
 *
 * Shows a settlement's stores, not a player total. A player with two settlements has two economies:
 * wood in one cannot build in the other, because construction draws on the settlement doing the
 * building. Summing them would be a number that looks useful and is never the number that matters.
 */
export function GoodsBar(props: { model: HudModel }) {
  const { t, n } = useI18n();
  return (
    <Show when={props.model.settlement()}>
      {(settlement) => (
        <div class="hud-panel hud-goods">
          <For each={GOOD_KEYS}>
            {(key, index) => (
              <span class="hud-good" title={t(`match.goods.${key}`)}>
                <img src={`/icons/goods/${key}.png`} alt={t(`match.goods.${key}`)} />
                {n(settlement().stock[index()] ?? 0)}
              </span>
            )}
          </For>
          {/* Total across every good, because capacity is shared: a Warehouse full of logs has no
              room for fish. */}
          <span class="hud-dim hud-store">
            {t("match.settlement.store", {
              held: n(settlement().held),
              capacity: n(settlement().capacity),
            })}
          </span>
        </div>
      )}
    </Show>
  );
}
