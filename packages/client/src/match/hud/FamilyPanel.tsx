import { For, Show } from "solid-js";
import { JOB_KEYS, JobKind, ZONE_JOB, ZONE_KEYS, type ZoneKindId } from "@blico/shared";
import { useI18n } from "../../i18n";
import type { FamilyRowView, HudActions, HudModel, ZoneRowView } from "./model";

/**
 * One row per family: what it is doing, why it is stuck, and a way to change it.
 *
 * ## A job is offered through its ZONE, not on its own
 *
 * You do not pick "Lumberjack" and then hunt for somewhere to do it — you pick one of the settlement's
 * zones, and the job follows from the kind (`ZONE_JOB`). That is the same pairing the simulation
 * validates against, so the picker cannot offer a combination `setJob` would refuse for
 * `wrong-zone-kind`, and it means the list of choices is exactly the list of places there is work.
 *
 * The consequence is a nice one: a settlement with no zones offers no jobs, and the empty state says
 * to paint one rather than showing six buttons that all fail.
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

  const jobForZone = (kind: number): string =>
    t(`match.job.${JOB_KEYS[ZONE_JOB[kind as ZoneKindId]]!}`);

  /**
   * Is this zone already carrying as many families as its area allows?
   *
   * `workerCap` is -1 for the four uncapped kinds. The family being reassigned is discounted, because
   * `jobProblem` discounts it too — so a worker already on this zone can always be re-pointed at it.
   */
  const full = (zone: ZoneRowView, row: FamilyRowView): boolean => {
    if (zone.workerCap < 0) return false;
    const others = row.zoneId === zone.id ? zone.workers - 1 : zone.workers;
    return others >= zone.workerCap;
  };

  return (
    <Show when={props.model.settlement() && props.model.families().length > 0}>
      <div class="hud-panel hud-family">
        <div class="hud-family-head">{t("match.job.title")}</div>
        <ul class="hud-family-list">
          <For each={props.model.families()}>
            {(row) => (
              <li class="hud-family-row">
                <div class="hud-family-line">
                  <span class="hud-family-job">{jobLabel(row)}</span>
                  <Show when={zoneOf(row)}>
                    {(zone) => (
                      <span class="hud-dim hud-family-zone">
                        {t(`match.zone.${ZONE_KEYS[zone().kind]!}`)}
                      </span>
                    )}
                  </Show>
                  {/* A family on a site cannot be reassigned — the simulation refuses it, so the
                      control is absent rather than present and doomed. */}
                  <Show when={!row.building}>
                    <button
                      type="button"
                      class="hud-button hud-family-work"
                      title={t("match.job.assign")}
                      onClick={() =>
                        props.model.setPickingFor(
                          props.model.pickingFor() === row.id ? null : row.id,
                        )
                      }
                    >
                      <img src="/icons/ui/work.png" alt={t("match.job.assign")} />
                    </button>
                    <Show when={row.job !== JobKind.None}>
                      <button
                        type="button"
                        class="hud-button hud-family-clear"
                        title={t("match.job.clear")}
                        onClick={() => props.actions.setJob(row.id, JobKind.None, 0, 0)}
                      >
                        ×
                      </button>
                    </Show>
                  </Show>
                </div>

                <Show when={row.stallKey !== "none"}>
                  <div class="hud-warn hud-family-stall">{t(`match.stall.${row.stallKey}`)}</div>
                </Show>
                {/* Hunger is separate from a stall: a hungry family works perfectly well, it is the
                    SETTLEMENT that has a problem. Nobody starves in this scope. */}
                <Show when={row.hungry}>
                  <div class="hud-warn hud-family-stall">{t("match.job.hungry")}</div>
                </Show>

                <Show when={props.model.pickingFor() === row.id}>
                  <div class="hud-family-pick">
                    <Show
                      when={props.model.zones().length > 0 || props.model.workplaces().length > 0}
                      fallback={<span class="hud-dim">{t("match.zone.empty")}</span>}
                    >
                      <For each={props.model.zones()}>
                        {(zone) => (
                          <button
                            type="button"
                            class="hud-button hud-family-pick-entry"
                            // A zone at its worker cap would be refused by `setJob`, so the entry is
                            // disabled and says why — the same rule as the build menu's costs. The family
                            // already on this zone is not counted against it, because reassigning it here
                            // is a no-op rather than a second worker.
                            disabled={full(zone, row)}
                            title={full(zone, row) ? t("match.reject.zone-crowded") : undefined}
                            onClick={() => {
                              props.actions.setJob(
                                row.id,
                                ZONE_JOB[zone.kind as ZoneKindId],
                                zone.id,
                                0,
                              );
                              props.model.setPickingFor(null);
                            }}
                          >
                            {jobForZone(zone.kind)}
                            <span class="hud-dim">{t(`match.zone.${ZONE_KEYS[zone.kind]!}`)}</span>
                          </button>
                        )}
                      </For>
                      {/* The two jobs that work AT a building rather than on ground. Same list, same
                          question — the job follows from where, not the other way round. */}
                      <For each={props.model.workplaces()}>
                        {(place) => (
                          <button
                            type="button"
                            class="hud-button hud-family-pick-entry"
                            onClick={() => {
                              props.actions.setJob(row.id, place.job, 0, place.id);
                              props.model.setPickingFor(null);
                            }}
                          >
                            {t(`match.job.${JOB_KEYS[place.job]!}`)}
                            <span class="hud-dim">{t(`match.build.${place.key}`)}</span>
                          </button>
                        )}
                      </For>
                    </Show>
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </div>
    </Show>
  );
}
