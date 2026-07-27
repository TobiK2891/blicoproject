import { Show } from "solid-js";
import { PAUSE_COOLDOWN_TICKS, TICK_RATE } from "@blico/shared";
import { useI18n } from "../../i18n";
import type { HudModel } from "./model";
import type { MatchClock } from "../clock";

/**
 * Tick, runtime, and whether this client is keeping up.
 *
 * The stall indicator reads `behind` — ticks received but not applied — rather than a wall-clock gap.
 * That is the number that actually means "this tab is behind the match": a slow frame rate does not
 * affect it, and a slow network shows up in it immediately.
 *
 * Everything is expressed in ticks and converted here. The pause rules live in the simulation and are
 * counted in ticks, so deriving a countdown from a wall clock would drift from what the sim will
 * actually allow — the player would see "you may pause" a second before the command is accepted.
 */
export function StatusStrip(props: { model: HudModel; clock: MatchClock; networked: boolean }) {
  const { t, n } = useI18n();

  const seconds = () => Math.floor(props.model.tick() / TICK_RATE);
  const runtime = () => {
    const total = seconds();
    const minutes = Math.floor(total / 60);
    return `${minutes}:${String(total % 60).padStart(2, "0")}`;
  };

  return (
    <div class="hud-panel hud-status" style={{ "grid-area": "top-center" }}>
      <div>
        {t("match.status.tick")} {n(props.model.tick(), 0)} · {runtime()}
      </div>
      <div class="hud-dim">
        {/* Measured against the nominal 50 ms rather than reported as a frame rate: this window does
            not composite reliably, so an fps number here would be fiction. */}
        {t("match.status.interval", { ms: n(props.clock.observedIntervalMs, 0) })}
        <Show when={props.networked}>
          {" · "}
          {t("match.status.pauseReady", {
            seconds: Math.ceil(props.model.pauseCooldown()),
          })}
        </Show>
      </div>
      <Show when={props.model.behind() > 0}>
        <div class="hud-warn">
          {t("match.status.behind", { ticks: props.model.behind() })}
        </div>
      </Show>
      <Show when={props.model.resends() > 0}>
        {/* The visible half of the relay's drop rule. A late command is discarded and re-sent, and
            without this line that would be an invisible loss the player reads as an ignored click. */}
        <div class="hud-warn">{t("match.status.resent", { count: props.model.resends() })}</div>
      </Show>
    </div>
  );
}

/** Seconds until this slot may pause again, from the tick the sim recorded. */
export function pauseCooldownSeconds(tick: number, lastPauseTick: number): number {
  const remaining = PAUSE_COOLDOWN_TICKS - (tick - lastPauseTick);
  return remaining <= 0 ? 0 : remaining / TICK_RATE;
}
