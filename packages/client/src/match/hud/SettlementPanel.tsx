import { Show } from "solid-js";
import { useI18n } from "../../i18n";
import type { HudActions, HudModel } from "./model";

/**
 * The settlement: what stage it is at, who lives there, and what it can become.
 *
 * ## Why housing is the headline
 *
 * Everything a settlement can do is bounded by families, and families are bounded by housing. A
 * Camp shelters five, and the upgrade to a Centre gives that up — so "5 / 5 housed, 0 idle" is the
 * sentence that explains both why nothing can be built right now and what to build next. Storage
 * lives in the goods bar; this panel is about people.
 *
 * The upgrade button's disabled reason comes from `upgradeProblem` in the simulation, so it cannot
 * offer an upgrade that would then be refused.
 */
export function SettlementPanel(props: { model: HudModel; actions: HudActions }) {
  const { t, n } = useI18n();

  return (
    <Show when={props.model.settlement()}>
      {(settlement) => (
        <div class="hud-panel hud-settlement" style={{ "grid-area": "mid-right" }}>
          <div class="hud-settlement-head">
            {t(settlement().upgraded ? "match.build.centre" : "match.build.camp")}
          </div>

          <div class="hud-row">
            <span class="hud-dim">{t("match.settlement.families")}</span>
            <span>
              {t("match.settlement.housed", {
                families: n(settlement().families),
                housing: n(settlement().housing),
              })}
            </span>
          </div>
          <div class="hud-row">
            <span class="hud-dim">{t("match.settlement.idle")}</span>
            {/* Highlighted at zero, because that is the state in which every build button is
                disabled and the reason is not otherwise on screen. */}
            <span classList={{ "hud-warn-text": settlement().idle === 0 }}>
              {n(settlement().idle)}
            </span>
          </div>
          <Show when={settlement().sites > 0}>
            <div class="hud-row">
              <span class="hud-dim">{t("match.settlement.sites")}</span>
              <span>{n(settlement().sites)}</span>
            </div>
          </Show>

          <Show when={!settlement().upgraded}>
            <div class="hud-actions">
              <button
                type="button"
                class="hud-button"
                disabled={settlement().upgradeProblem !== null}
                title={
                  settlement().upgradeProblem
                    ? t(`match.reject.${settlement().upgradeProblem!}`)
                    : t("match.settlement.upgradeHint")
                }
                onClick={() => props.actions.upgradeCentre()}
              >
                {t("match.settlement.upgrade")}
              </button>
            </div>
            <Show when={settlement().upgradeProblem}>
              {(problem) => (
                <div class="hud-dim hud-settlement-why">{t(`match.reject.${problem()}`)}</div>
              )}
            </Show>
          </Show>
        </div>
      )}
    </Show>
  );
}
