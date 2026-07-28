import { Index, Show } from "solid-js";
import { JobKind } from "@blico/shared";
import { useI18n } from "../../i18n";
import { AimKind } from "../aim";
import type { HudActions, HudModel, ResidentRowView } from "./model";

/**
 * The families living in the selected building, and the three things you can tell each of them.
 *
 * ## Why the controls are here and not in a settlement-wide list
 *
 * A family lives somewhere, and where it lives is the thing on screen you can point at. So the flow is:
 * click the house, pick a resident, say WORK — and then click the ground. The alternative, which this
 * replaces, was an in-panel list of every zone in the settlement whose entries all read "Lumberjack —
 * Felling" with nothing to say which felling zone was which.
 *
 * ## Keyed, and that is not a style choice
 *
 * `sync.ts` records the defect: a `For` that rebuilds its buttons between a real click's press and release
 * makes them unclickable, which is what happened to the build menu. `BuildingPanelView.stock` moves on every
 * deposit and the whole view is rewritten when its fingerprint does, so these rows are freshly allocated
 * objects several times a minute. Keying on the family id is what stops the DOM being torn down under a
 * finger. Family rows arrive in id order, so a position is stable.
 */
export function ResidentRows(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();

  const rows = (): ResidentRowView[] => props.model.building()?.residentRows ?? [];

  /** Is this row's button the one currently armed? Both the family and the question have to match. */
  const armed = (row: ResidentRowView, kind: number): boolean => {
    const aim = props.model.aim();
    return aim !== null && aim.familyId === row.id && aim.kind === kind;
  };

  return (
    <Show when={rows().length > 0}>
      <ul class="hud-family-list hud-resident-list">
        <Index each={rows()}>
          {(row) => (
            <li class="hud-family-row">
              <div class="hud-family-line">
                <span class="hud-family-job">
                  {row().building ? t("match.job.building") : t(`match.job.${row().jobKey}`)}
                </span>

                {/* A family on a site cannot be reassigned — the simulation refuses it — so the controls
                    are absent rather than present and doomed. */}
                <Show when={!row().building}>
                  <button
                    type="button"
                    class="hud-button hud-family-work"
                    classList={{ "hud-zone-armed": armed(row(), AimKind.Work) }}
                    aria-pressed={armed(row(), AimKind.Work)}
                    title={t("match.job.assign")}
                    onClick={() => props.actions.armAim(row().id, AimKind.Work)}
                  >
                    <img src="/icons/ui/work.png" alt={t("match.job.assign")} />
                  </button>

                  <Show when={row().canStore}>
                    <button
                      type="button"
                      class="hud-button hud-family-work"
                      classList={{ "hud-zone-armed": armed(row(), AimKind.Store) }}
                      aria-pressed={armed(row(), AimKind.Store)}
                      title={t("match.job.storage")}
                      onClick={() => props.actions.armAim(row().id, AimKind.Store)}
                    >
                      <img src="/icons/ui/storage.png" alt={t("match.job.storage")} />
                    </button>
                  </Show>

                  <button
                    type="button"
                    class="hud-button hud-family-work"
                    classList={{ "hud-zone-armed": armed(row(), AimKind.Home) }}
                    aria-pressed={armed(row(), AimKind.Home)}
                    title={t("match.job.relocate")}
                    onClick={() => props.actions.armAim(row().id, AimKind.Home)}
                  >
                    <img src="/icons/ui/relocate.png" alt={t("match.job.relocate")} />
                  </button>

                  <Show when={row().job !== JobKind.None}>
                    <button
                      type="button"
                      class="hud-button hud-family-clear"
                      title={t("match.job.clear")}
                      onClick={() => props.actions.setJob(row().id, JobKind.None, 0, 0)}
                    >
                      ×
                    </button>
                  </Show>
                </Show>
              </div>

              {/* Where its output goes, when the player has said. Warned when that store has no room: the
                  preference falls through to the nearest with room rather than stalling the worker, so
                  without this the row would name a store the goods are not going to. */}
              <Show when={row().storeKey}>
                {(key) => (
                  <div
                    class="hud-family-store"
                    classList={{ "hud-warn": !row().storeHasRoom, "hud-dim": row().storeHasRoom }}
                  >
                    {row().storeHasRoom
                      ? t("match.job.storeTo", { building: t(`match.build.${key()}`) })
                      : t("match.job.storeFull", { building: t(`match.build.${key()}`) })}
                  </div>
                )}
              </Show>

              <Show when={row().stallKey !== "none"}>
                <div class="hud-warn hud-family-stall">{t(`match.stall.${row().stallKey}`)}</div>
              </Show>
              {/* Hunger is separate from a stall: a hungry family works perfectly well, it is the
                  SETTLEMENT that has a problem. Nobody starves in this scope. */}
              <Show when={row().hungry}>
                <div class="hud-warn hud-family-stall">{t("match.job.hungry")}</div>
              </Show>
            </li>
          )}
        </Index>
      </ul>
    </Show>
  );
}
