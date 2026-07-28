import { For, Show } from "solid-js";
import { useI18n } from "../../i18n";
import type { HudActions, HudModel } from "./model";

/**
 * Full-screen overlays: pause, desync, match ended, the hotkey sheet and the escape menu.
 *
 * All of them are SIBLINGS of `.hud`, never grid children. The grid sets `pointer-events: none` so the
 * world stays clickable through the layout, and an overlay inside it would inherit that — letting a
 * player keep issuing orders during a pause while the simulation silently refused them, which reads as
 * a frozen game rather than a paused one.
 */

export function PauseOverlay(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();
  return (
    <Show when={props.model.pause()}>
      {(pause) => (
        <div class="match-overlay">
          <h1>{t("match.pause.title")}</h1>
          <p>
            {t("match.pause.by", {
              name: t("match.pause.player", { slot: pause().by + 1 }),
            })}
          </p>
          <p class="hud-dim">
            {pause().mine || pause().freeIn === 0
              ? t("match.pause.canResume")
              : t("match.pause.freeIn", { seconds: pause().freeIn })}
          </p>
          {/*
            Anyone may lift it after the free window, so the button appears for everyone then — and
            immediately for whoever called it. That is what makes the pause ungriefable: the way out
            does not depend on the person who paused still being here.
          */}
          <Show when={pause().mine || pause().freeIn === 0}>
            <button type="button" class="ed-primary" onClick={() => props.actions.resume()}>
              {t("match.pause.resume")}
            </button>
          </Show>
          <p class="hud-dim">{t("match.pause.hint")}</p>
        </div>
      )}
    </Show>
  );
}

export function DesyncBanner(props: { model: HudModel }) {
  const { t } = useI18n();
  return (
    <Show when={props.model.desync()}>
      {(desync) => (
        // Not dismissable. A desync means this client's world has diverged from everyone else's, and a
        // banner the player can wave away is a banner they will wave away.
        <div class="hud-panel hud-desync" style={{ "grid-area": "top-center" }}>
          <strong>{t("match.desync.title")}</strong>
          <span class="hud-dim selectable">
            {t("match.desync.detail", { tick: desync().tick, hash: desync().server })}
          </span>
        </div>
      )}
    </Show>
  );
}

export function EndedOverlay(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();
  return (
    <Show when={props.model.ended()}>
      {(reason) => (
        <div class="match-overlay">
          <h1>{t("match.ended.title")}</h1>
          <p class="hud-dim">{t(`match.ended.${reason()}`)}</p>
          <button type="button" class="ed-primary" onClick={() => props.actions.leave()}>
            {t("match.menu.leave")}
          </button>
        </div>
      )}
    </Show>
  );
}

/**
 * `F1`. The cheapest way to make a control scheme discoverable.
 *
 * More important here than usual, because LEFT and RIGHT mean something different from the editor: left
 * selects and drags a marquee, right issues orders. A player who brings editor habits will otherwise
 * spend a minute wondering why nothing moves.
 *
 * Each entry is ONE string containing both the action and the key ("Move — right click"), never two
 * fragments stitched at the call site: German inflects, and a translator who sees only "Move" cannot
 * produce a correct line (ADR 0017).
 */
const HOTKEYS = [
  "select",
  "marquee",
  "addToSelection",
  "selectAll",
  "clearSelection",
  "order",
  "queueOrder",
  "found",
  "turnBuilding",
  "assignWork",
  "paintZone",
  "eraseZone",
  "brushSize",
  "pan",
  "zoom",
  "rotate",
  "resetRotation",
  "focus",
  "pause",
  "minimap",
  "help",
] as const;

export function HotkeySheet(props: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Show when={props.open}>
      <div class="match-overlay match-sheet">
        <h1>{t("match.keys.title")}</h1>
        <ul>
          <For each={HOTKEYS}>{(key) => <li>{t(`match.keys.${key}`)}</li>}</For>
        </ul>
        <button type="button" class="ed-primary" onClick={() => props.onClose()}>
          {t("common.close")}
        </button>
      </div>
    </Show>
  );
}
