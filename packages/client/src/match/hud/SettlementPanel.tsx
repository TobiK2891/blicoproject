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
        <div class="hud-settlement">
          <div class="hud-row">
            <span class="ui-dim">
              {t(settlement().upgraded ? "match.build.centre" : "match.build.camp")}
            </span>
            <span>
              {t("match.settlement.housed", {
                families: n(settlement().families),
                housing: n(settlement().housing),
              })}
            </span>
          </div>
          <div class="hud-row">
            <span class="ui-dim">{t("match.settlement.idle")}</span>
            {/* Highlighted at zero, because that is the state in which every build button is
                disabled and the reason is not otherwise on screen. */}
            <span classList={{ "hud-warn-text": settlement().idle === 0 }}>
              {n(settlement().idle)}
              <Show when={settlement().sites > 0}>
                <span class="ui-dim">
                  {" "}
                  · {t("match.settlement.sites")} {n(settlement().sites)}
                </span>
              </Show>
            </span>
          </div>
          {/* A warning and nothing else — nobody starves in this scope. It is here rather than beside a
              family row because it is the SETTLEMENT that has run out of food, and the answer is a
              transporter or a forager, not something to do to the family. */}
          <Show when={settlement().hungry > 0}>
            <div class="hud-warn hud-settlement-hungry">
              {t("match.settlement.hungry", { count: settlement().hungry })}
            </div>
          </Show>

          <div class="hud-buys">
            <button
              type="button"
              class="ui-btn ui-btn-sm"
              disabled={settlement().familyProblem !== null}
              title={
                settlement().familyProblem
                  ? t(`match.reject.${settlement().familyProblem!}`)
                  : t("match.settlement.buyFamilyHint")
              }
              onClick={() => props.actions.buyFamily()}
            >
              {t("match.settlement.buyFamily")}
            </button>
            <button
              type="button"
              class="ui-btn ui-btn-sm"
              disabled={settlement().settlersProblem !== null}
              title={
                settlement().settlersProblem
                  ? t(`match.reject.${settlement().settlersProblem!}`)
                  : t("match.settlement.buySettlersHint")
              }
              onClick={() => props.actions.buySettlers()}
            >
              {t("match.settlement.buySettlers")}
            </button>
            <button
              type="button"
              class="ui-btn ui-btn-sm"
              disabled={settlement().explorerProblem !== null}
              title={
                settlement().explorerProblem
                  ? t(`match.reject.${settlement().explorerProblem!}`)
                  : t("match.settlement.buyExplorerHint")
              }
              onClick={() => props.actions.buyExplorer()}
            >
              {t("match.settlement.buyExplorer")}
            </button>
            {/* The upgrade sits in the same grid rather than owning a row of its own: it is one more thing
                bought with the settlement's own goods, and a row per button is what blew the budget. */}
            <Show when={!settlement().upgraded}>
              <button
                type="button"
                class="ui-btn ui-btn-sm"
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
            </Show>
          </div>
          <Show when={!settlement().upgraded}>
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
