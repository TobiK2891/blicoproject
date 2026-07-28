import { For, Show } from "solid-js";
import { GOOD_KEYS } from "@blico/shared";
import { useI18n } from "../../i18n";
import { ResidentRows } from "./ResidentRows";
import type { HudActions, HudModel } from "./model";

/**
 * The selected building: what it is, what it holds, and how far along it is.
 *
 * ## Two states, two buttons, and the difference matters
 *
 * A site can be **cancelled**, which refunds its wood. A finished building can be **demolished**,
 * which does not. Offering one button for both would make every building a full refund on demand,
 * so the panel shows whichever applies and never both.
 *
 * ## Progress is shown in two parts
 *
 * "2 of 3 loads" while wood is still being carried, then a percentage once building starts. They are
 * genuinely different waits — the first is limited by how far the store is, the second is a flat
 * minute — and one bar covering both would make a hauler look stuck.
 */
export function BuildingPanel(props: { model: HudModel; actions: HudActions }) {
  const { t, n } = useI18n();

  return (
    <Show when={props.model.building()}>
      {(building) => (
        <div class="hud-building">
          <div class="hud-settlement-head">{t(`match.build.${building().key}`)}</div>

          <Show when={!building().built}>
            <div class="hud-row">
              <span class="hud-dim">{t("match.building.state")}</span>
              <span>
                {building().owed > 0
                  ? t("match.building.hauling", { left: n(building().owed) })
                  : t("match.building.raising", {
                      percent: n(Math.round(building().progress * 100)),
                    })}
              </span>
            </div>
            <div class="hud-progress">
              <div
                class="hud-progress-fill"
                style={{
                  // While hauling the bar is deliberately empty — nothing is being built yet, and a
                  // half-full bar would claim otherwise.
                  width: `${building().owed > 0 ? 0 : Math.round(building().progress * 100)}%`,
                }}
              />
            </div>
          </Show>

          <Show when={building().built && building().capacity > 0}>
            <div class="hud-row">
              <span class="hud-dim">{t("match.building.holds")}</span>
              <span>
                {t("match.settlement.store", {
                  held: n(building().stock.reduce((sum, amount) => sum + amount, 0)),
                  capacity: n(building().capacity),
                })}
              </span>
            </div>
            <div class="hud-goods hud-goods-inline">
              <For each={GOOD_KEYS}>
                {(key, index) => (
                  <Show when={(building().stock[index()] ?? 0) > 0}>
                    <span class="hud-good" title={t(`match.goods.${key}`)}>
                      <img src={`/icons/goods/${key}.png`} alt={t(`match.goods.${key}`)} />
                      {n(building().stock[index()] ?? 0)}
                    </span>
                  </Show>
                )}
              </For>
            </div>
          </Show>

          <Show when={building().built && building().housing > 0}>
            <div class="hud-row">
              <span class="hud-dim">{t("match.building.residents")}</span>
              <span>
                {t("match.settlement.housed", {
                  families: n(building().residents),
                  housing: n(building().housing),
                })}
              </span>
            </div>
            {/* One row per resident, with the three things you can tell it. Bounded by `HOUSING`, which is
                five for a Camp and one for a hut — which is what lets this column stop scrolling. */}
            <ResidentRows model={props.model} actions={props.actions} />
          </Show>

          <Show when={!building().built || building().canDemolish}>
            <div class="hud-actions">
              <Show
                when={building().built}
                fallback={
                  <button
                    type="button"
                    class="hud-button"
                    onClick={() => props.actions.cancelBuilding(building().id)}
                  >
                    {t("match.building.cancel")}
                  </button>
                }
              >
                <button
                  type="button"
                  class="hud-button"
                  onClick={() => props.actions.demolishBuilding(building().id)}
                >
                  {t("match.building.demolish")}
                </button>
              </Show>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
