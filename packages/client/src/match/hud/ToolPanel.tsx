import { Show, createSignal } from "solid-js";
import { useI18n } from "../../i18n";
import { BuildMenu } from "./BuildMenu";
import { ZonePanel } from "./ZonePanel";
import type { HudActions, HudModel } from "./model";

/**
 * The left column: two tools, one at a time.
 *
 * ## Why they share a panel
 *
 * They were two panels stacked, and together they wanted 1 226 px of a column that has about 225 px at
 * 1280x720 — the build menu 306 and the zone panel 914. Showing both was also spending that height on a
 * state the game does not have: arming a building disarms the brush and vice versa (`ModalTools`), so at
 * most one of the two is ever in the player's hand. A tab row says out loud what the tools already do.
 *
 * ## The tab follows the tool, not the other way round
 *
 * Arming a brush switches the visible tab, because the arming can come from anywhere — a key, a click on a
 * zone, Escape unwinding a rung — and a panel showing Build while a brush is armed would be the UI
 * disagreeing with the pointer. The tab is only a default for when NOTHING is armed.
 */
export function ToolPanel(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();
  const [preferred, setPreferred] = createSignal<"build" | "zones">("build");

  /** Which body to show: whatever is armed, else whatever the player last picked. */
  const showing = (): "build" | "zones" => {
    if (props.model.brushKind() !== null || props.model.eraseTool()) return "zones";
    if (props.model.armed() !== null) return "build";
    return preferred();
  };

  return (
    <Show when={props.model.settlement()}>
      <div class="hud-panel hud-tools">
        <div class="ui-tabs">
          <button
            type="button"
            class="ui-btn ui-btn-sm"
            aria-pressed={showing() === "build"}
            onClick={() => setPreferred("build")}
          >
            {t("match.build.title")}
          </button>
          <button
            type="button"
            class="ui-btn ui-btn-sm"
            aria-pressed={showing() === "zones"}
            onClick={() => setPreferred("zones")}
          >
            {t("match.zone.title")}
          </button>
        </div>
        <Show when={showing() === "build"} fallback={<ZonePanel {...props} />}>
          <BuildMenu {...props} />
        </Show>
      </div>
    </Show>
  );
}
