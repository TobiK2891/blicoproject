import { Index, Show } from "solid-js";
import { ZONE_KEYS, type ZoneKindId } from "@blico/shared";
import { useI18n } from "../../i18n";
import { AimKind } from "../aim";
import type { FamilyRowView, HudModel, HudActions, ZoneRowView } from "./model";

/**
 * The settlement's whole workforce: who is doing what, and where they live.
 *
 * ## This list stopped being the picker
 *
 * It used to open an inline list of every zone and every workplace, and that was the only control in the
 * client that could give a family work. The controls now live on the family's HOUSE — click the roof, pick a
 * resident, then click the ground — for two reasons. The ground already distinguishes twelve felling zones
 * that a list can only render as twelve identical labels; and a family lives somewhere, so "where it lives"
 * is a thing a player can point at.
 *
 * What this list keeps is the settlement-wide VIEW, which the per-house panel cannot give: after the centre
 * upgrade every family lives one-per-hut, so reviewing a dozen families by clicking roofs would be a dozen
 * clicks with nothing in between.
 *
 * ## Clicking a row goes to the house
 *
 * `showFamilyHome` selects the housing AND centres the camera on it. The camera move is not a courtesy: the
 * flow that follows is a world click, and a house off the edge of the screen cannot be clicked. A family with
 * no home at all — which `step/jobs/begin.ts` handles — is the one case the housing-first design cannot
 * serve, so its row carries the Relocate button itself.
 */
export function FamilyPanel(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();

  const jobLabel = (row: FamilyRowView): string => {
    if (row.building) return t("match.job.building");
    return t(`match.job.${row.jobKey}`);
  };

  /** The zone a working family is assigned to, for the row's subtitle. */
  const zoneOf = (row: FamilyRowView): ZoneRowView | undefined =>
    props.model.zones().find((zone) => zone.id === row.zoneId);

  return (
    <Show when={props.model.settlement() && props.model.families().length > 0}>
      <div class="hud-panel hud-family">
        <div class="hud-family-head">{t("match.job.title")}</div>
        <ul class="hud-family-list">
          <Index each={props.model.families()}>
            {(row) => (
              <li class="hud-family-row">
                <button
                  type="button"
                  class="hud-button hud-family-pick-entry"
                  title={
                    row().homeKey
                      ? t("match.job.home", { building: t(`match.build.${row().homeKey}`) })
                      : t("match.job.homeless")
                  }
                  onClick={() => props.actions.showFamilyHome(row().id)}
                >
                  <span class="hud-family-job">{jobLabel(row())}</span>
                  <Show when={zoneOf(row())}>
                    {(zone) => (
                      <span class="hud-dim hud-family-zone">
                        {t(`match.zone.${ZONE_KEYS[zone().kind as ZoneKindId]!}`)}
                      </span>
                    )}
                  </Show>
                </button>

                <Show when={row().stallKey !== "none"}>
                  <div class="hud-warn hud-family-stall">{t(`match.stall.${row().stallKey}`)}</div>
                </Show>
                <Show when={row().hungry}>
                  <div class="hud-warn hud-family-stall">{t("match.job.hungry")}</div>
                </Show>
                {/* No house to click, so the one control it needs is here. Without it a homeless family
                    would be unreachable by the new flow entirely. */}
                <Show when={row().homeId === 0}>
                  <div class="hud-warn hud-family-stall">
                    {t("match.job.homeless")}
                    <button
                      type="button"
                      class="hud-button hud-family-work"
                      title={t("match.job.relocate")}
                      onClick={() => props.actions.armAim(row().id, AimKind.Home)}
                    >
                      <img src="/icons/ui/relocate.png" alt={t("match.job.relocate")} />
                    </button>
                  </div>
                </Show>
              </li>
            )}
          </Index>
        </ul>
        <Show when={props.model.aim()}>
          <div class="hud-dim hud-zone-hint">{t("match.aim.hint")}</div>
        </Show>
      </div>
    </Show>
  );
}
