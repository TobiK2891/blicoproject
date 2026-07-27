import { Show } from "solid-js";
import { FAMILIES_PER_PARTY } from "@blico/shared";
import { useI18n } from "../../i18n";
import type { HudActions, HudModel } from "./model";

/**
 * What is selected, what it is doing, and the two things it can be told to do.
 *
 * No health bar: there is no health concept in this scope, and a full green bar that can never change
 * is a promise the game does not keep.
 *
 * "Found settlement" is enabled whenever a settler PARTY is selected and idle. The full rule set —
 * clear of other settlements, suitable ground, one per tick — lives in the simulation, and mirroring
 * it here would be a second set of rules that could disagree with the first. A refused attempt comes
 * back as a toast that says why.
 *
 * The kind check is the exception, and it is not a mirrored rule: an explorer can NEVER found, at any
 * spot, so an enabled button would be a control whose every use is refused. `UnitKind` is what the
 * simulation refuses on too (`wrong-unit-kind`), so the two cannot drift.
 */
export function SelectionPanel(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();
  return (
    <div class="hud-panel hud-selection">
      <Show
        when={props.model.selectedCount() > 0}
        fallback={<span class="hud-dim">{t("match.selection.empty")}</span>}
      >
        <div>
          <Show when={props.model.selectedParties() > 0}>
            {t("match.unit.settlers", { count: props.model.selectedParties() })}{" "}
          </Show>
          <Show when={props.model.selectedExplorers() > 0}>
            {t("match.unit.explorers", { count: props.model.selectedExplorers() })}{" "}
          </Show>
          · <span class="hud-dim">{t(`match.selection.order.${props.model.order()}`)}</span>
        </div>
        {/* What the party is actually FOR. A settler group is fifteen figures and five families, and
            the families are the thing the player is moving — founding turns them into a settlement,
            so the count is the payload rather than a detail. */}
        <Show when={props.model.selectedParties() > 0}>
          <div class="hud-dim hud-party">
            {t("match.unit.families", {
              count: props.model.selectedParties() * FAMILIES_PER_PARTY,
            })}
          </div>
        </Show>
        <div class="hud-actions">
          <button type="button" class="hud-button" onClick={() => props.actions.centreCamera()}>
            {t("match.selection.centre")}
          </button>
          <button
            type="button"
            class="hud-button"
            disabled={props.model.order() === "moving" || props.model.selectedParties() === 0}
            title={
              props.model.selectedParties() === 0
                ? t("match.reject.wrong-unit-kind")
                : t("match.selection.found")
            }
            onClick={() => props.actions.foundSettlement()}
          >
            {t("match.selection.found")}
          </button>
        </div>
      </Show>
    </div>
  );
}
