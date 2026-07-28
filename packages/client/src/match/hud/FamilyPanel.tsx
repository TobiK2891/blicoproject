import { Index, Show } from "solid-js";
import { JobKind } from "@blico/shared";
import { useI18n } from "../../i18n";
import { AimKind } from "../aim";
import type { FamilyRowView, HudModel, HudActions } from "./model";

/**
 * The settlement's workforce, one row per JOB.
 *
 * ## Why it groups, and why it is not the picker any more
 *
 * The controls live on a family's HOUSE now — click the roof, pick a resident, then click the ground. What
 * this panel keeps is the settlement-wide view the per-house panel cannot give: after the centre upgrade
 * every family lives one-per-hut, so reviewing a dozen of them by clicking roofs would be a dozen clicks
 * with nothing in between.
 *
 * It groups because a per-FAMILY list cannot be bounded. At 1280x720 the column has about 225 px, which is
 * roughly nine rows, and a settlement can hold far more families than that — fourteen of them measured
 * 562 px on their own. Grouped by job it is at most ten rows however many people there are, because there
 * are that many jobs, and that is a bound rather than a hope.
 *
 * The idle row comes FIRST and names its members, because "who is free" is the question this panel is
 * actually opened to answer.
 *
 * ## Clicking a member goes to the house
 *
 * `showFamilyHome` selects the housing AND centres the camera on it. The camera move is not a courtesy: what
 * follows is a world click, and a house off the edge of the screen cannot be clicked. A family with no home
 * at all — which `step/jobs/begin.ts` handles — is the one case the housing-first design cannot serve, so
 * its button arms Relocate directly instead.
 */
export function FamilyPanel(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();

  interface Group {
    job: number;
    jobKey: string;
    members: FamilyRowView[];
    stalled: number;
    hungry: number;
  }

  /** One group per job present, idle first and the rest in job order. */
  const groups = (): Group[] => {
    const byJob = new Map<number, Group>();
    for (const row of props.model.families()) {
      // A family on a site is a Builder whatever its job says, which is what the panel should show.
      const job = row.building ? -1 : row.job;
      const jobKey = row.building ? "building" : row.jobKey;
      const group = byJob.get(job) ?? { job, jobKey, members: [], stalled: 0, hungry: 0 };
      group.members.push(row);
      if (row.stallKey !== "none") group.stalled++;
      if (row.hungry) group.hungry++;
      byJob.set(job, group);
    }
    return [...byJob.values()].sort((a, b) => {
      // Idle first: it is the one group a player comes here to find.
      if (a.job === JobKind.None) return -1;
      if (b.job === JobKind.None) return 1;
      return a.job - b.job;
    });
  };

  return (
    <Show when={props.model.settlement() && props.model.families().length > 0}>
      {/* A BODY inside `SidePanel`, whose tab already names it — no chrome and no heading of its own. */}
      <div class="hud-family">
        <ul class="ui-list">
          <Index each={groups()}>
            {(group) => (
              <li class="hud-family-row">
                <div class="ui-row hud-family-line">
                  <span class="hud-family-job">
                    {t(`match.job.${group().jobKey}`)}
                    <Show when={group().members.length > 1}>
                      <span class="ui-dim"> ×{group().members.length}</span>
                    </Show>
                  </span>
                  {/* One warning per group rather than per family: the count is what a player acts on, and
                      the reason itself is on the resident's own row in its house. */}
                  <Show when={group().stalled > 0 || group().hungry > 0}>
                    <span class="hud-warn-text">
                      {group().stalled > 0
                        ? t("match.job.groupStalled", { count: group().stalled })
                        : ""}
                      {group().stalled > 0 && group().hungry > 0 ? " · " : ""}
                      {group().hungry > 0
                        ? t("match.job.groupHungry", { count: group().hungry })
                        : ""}
                    </span>
                  </Show>
                </div>

                {/* The idle group names its members, because those are the families a player is hunting.
                    Bounded by the housing they occupy; every other group stays one line. */}
                <Show when={group().job === JobKind.None}>
                  <div class="hud-family-idle">
                    <Index each={group().members}>
                      {(row) => (
                        <button
                          type="button"
                          class="ui-btn ui-btn-sm"
                          title={
                            row().homeKey
                              ? t("match.job.home", { building: t(`match.build.${row().homeKey}`) })
                              : t("match.job.homeless")
                          }
                          onClick={() =>
                            row().homeId === 0
                              ? props.actions.armAim(row().id, AimKind.Home)
                              : props.actions.showFamilyHome(row().id)
                          }
                        >
                          {row().homeKey
                            ? t(`match.build.${row().homeKey}`)
                            : t("match.job.homeless")}
                        </button>
                      )}
                    </Index>
                  </div>
                </Show>
              </li>
            )}
          </Index>
        </ul>
        <Show when={props.model.aim()}>
          <div class="ui-dim">{t("match.aim.hint")}</div>
        </Show>
      </div>
    </Show>
  );
}
