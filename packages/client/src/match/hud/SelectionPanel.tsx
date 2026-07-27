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
 * "Found settlement" is enabled whenever something is selected and idle. The full rule set — clear of
 * other settlements, suitable ground, one per tick — lives in the simulation, and mirroring it here
 * would be a second set of rules that could disagree with the first. A refused attempt comes back as a
 * toast that says why.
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
          {t("match.unit.settlers", { count: props.model.selectedCount() })} ·{" "}
          <span class="hud-dim">{t(`match.selection.order.${props.model.order()}`)}</span>
        </div>
        {/* What the party is actually FOR. A settler group is fifteen figures and five families, and
            the families are the thing the player is moving — founding turns them into a settlement,
            so the count is the payload rather than a detail. */}
        <div class="hud-dim hud-party">
          {t("match.unit.families", {
            count: props.model.selectedCount() * FAMILIES_PER_PARTY,
          })}
        </div>
        <div class="hud-actions">
          <button type="button" class="hud-button" onClick={() => props.actions.centreCamera()}>
            {t("match.selection.centre")}
          </button>
          <button
            type="button"
            class="hud-button"
            disabled={props.model.order() === "moving"}
            onClick={() => props.actions.foundSettlement()}
          >
            {t("match.selection.found")}
          </button>
        </div>
      </Show>
    </div>
  );
}
