import { For, Show } from "solid-js";
import { JOB_KEYS } from "@blico/shared";
import { useI18n } from "../../i18n";
import type { HudActions, HudModel } from "./model";

/**
 * Which of two zones did you mean?
 *
 * ## The one case that has to ask
 *
 * A managed wood is a Deforestation zone and a Reforestation zone on the SAME cells (ADR 0030), and for an
 * idle family both jobs are legal there. So a click on that ground has two right answers and no way to rank
 * them: whichever layer the code preferred, the other job would be unassignable on that patch for ever.
 *
 * A modifier key was the cheaper option and is the wrong one for the reason `model.ts` already records about
 * the rubber: a feature reachable only by holding a key is a feature nobody finds. Every other click resolves
 * silently; this one, and only this one, asks.
 *
 * ## A SIBLING of `.hud`, not a child of it
 *
 * The grid carries `pointer-events: none` so the world stays clickable through the layout (ADR 0023). A
 * chooser inside it would inherit that and the click meant for its buttons would fall through to the ground
 * behind — which would resolve the aim a second time, at the same spot, and reopen the chooser. The overlays
 * are siblings for exactly this reason.
 */
export function AimChoice(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();

  return (
    <Show when={props.model.aimChoice()}>
      {(choice) => (
        <div
          class="hud-panel hud-aim-choice"
          style={{ left: `${choice().at.x}px`, top: `${choice().at.y}px` }}
        >
          <div class="hud-dim hud-aim-hint">{t("match.aim.ambiguous")}</div>
          <For each={choice().options}>
            {(option) => (
              <button
                type="button"
                class="hud-button hud-family-pick-entry"
                onClick={() => props.actions.chooseAim(option.zoneId, option.job)}
              >
                {t(`match.job.${JOB_KEYS[option.job]!}`)}
                <span class="hud-dim">{t(`match.zone.${option.zoneKey}`)}</span>
              </button>
            )}
          </For>
        </div>
      )}
    </Show>
  );
}
