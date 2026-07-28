import { Show, createSignal } from "solid-js";
import { useI18n } from "../../i18n";
import { BuildingPanel } from "./BuildingPanel";
import { FamilyPanel } from "./FamilyPanel";
import { SettlementPanel } from "./SettlementPanel";
import type { HudActions, HudModel } from "./model";

/**
 * The right column: the settlement, its workforce, or whatever building is selected.
 *
 * ## One at a time, for the reason the left column is
 *
 * Measured at 1280x720 with everything loaded to the bound the rules allow, the settlement panel wanted
 * 226 px and the roster 232, in a column that has about 235. No amount of compaction fits both — so the
 * column shows one, and a tab row says which.
 *
 * A selected building OVERRIDES the tabs rather than being a third one. That is not a saving, it is what the
 * selection means: you clicked that roof, and the panel is the answer. The tabs come back when the selection
 * is cleared, which is what Escape already does.
 */
export function SidePanel(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();
  const [tab, setTab] = createSignal<"settlement" | "workforce">("settlement");

  return (
    <Show when={props.model.settlement()}>
      <div class="hud-panel hud-side">
        <Show
          when={props.model.building()}
          fallback={
            <>
              <div class="ui-tabs">
                <button
                  type="button"
                  class="ui-btn ui-btn-sm"
                  aria-pressed={tab() === "settlement"}
                  onClick={() => setTab("settlement")}
                >
                  {t("match.settlement.title")}
                </button>
                <button
                  type="button"
                  class="ui-btn ui-btn-sm"
                  aria-pressed={tab() === "workforce"}
                  onClick={() => setTab("workforce")}
                >
                  {t("match.job.title")}
                </button>
              </div>
              <Show
                when={tab() === "settlement"}
                fallback={<FamilyPanel model={props.model} actions={props.actions} />}
              >
                <SettlementPanel model={props.model} actions={props.actions} />
              </Show>
            </>
          }
        >
          <BuildingPanel model={props.model} actions={props.actions} />
        </Show>
      </div>
    </Show>
  );
}
