import { For, Index, Show } from "solid-js";
import { PAINTABLE_ZONES, ZONE_KEYS } from "@blico/shared";
import { useI18n } from "../../i18n";
import type { HudActions, HudModel, ZoneRowView } from "./model";

/**
 * The zone tool: pick a kind, set a brush, and see what the settlement already has.
 *
 * ## The picker is `Index`, the list is `For`
 *
 * Both are deliberate and for the reason `BuildMenu` records at length. The KIND buttons are a fixed
 * set in a fixed order, so `Index` keys them by position and the nodes survive the twenty
 * recomputations a second the tick pump causes — `For` would tear them down between a real click's
 * press and release and swallow the click entirely.
 *
 * The zone LIST is genuinely a changing set: zones appear, grow and vanish, and their ids are stable
 * identities. `For` keyed on the row object is right there, and the canvas only replaces those objects
 * when something about them actually changed.
 */
export function ZonePanel(props: { model: HudModel; actions: HudActions }) {
  const { t } = useI18n();

  const kindLabel = (kind: number): string => t(`match.zone.${ZONE_KEYS[kind]!}`);

  /**
   * What a row says about its progress: trees left for a felling zone, planted for a nursery, and
   * otherwise just its size.
   *
   * `count` goes in raw — `t` formats numbers for the locale itself and picks the plural form from it,
   * so pre-formatting with `n()` would hand it a string and lose both.
   */
  const rowDetail = (row: ZoneRowView): string => {
    if (row.treesLeft !== null) return t("match.zone.treesLeft", { count: row.treesLeft });
    // A field says what is growing, which is the one thing a player acts on: bare strips want a farmer,
    // growing ones want waiting, ripe ones are about to pay. Three numbers rather than one word, because a
    // field is worked in parcels and can be all three at once.
    if (row.crop) {
      return t("match.zone.crop", {
        bare: row.crop.bare,
        growing: row.crop.growing,
        ripe: row.crop.ripe,
      });
    }
    if (row.count > 0) return t("match.zone.planted", { count: row.count });
    return t("match.zone.cells", { count: row.cells });
  };

  return (
    <Show when={props.model.settlement()}>
      <div class="hud-panel hud-zone">
        <div class="hud-zone-head">{t("match.zone.title")}</div>

        <div class="hud-zone-kinds">
          <Index each={PAINTABLE_ZONES}>
            {(kind) => (
              <button
                type="button"
                class="hud-button hud-zone-kind"
                classList={{
                  // Unhighlighted while the rubber is latched: the kind is still armed underneath, and
                  // it is not what the next stroke would do. Two lit buttons meaning two different
                  // things is how a player ends up erasing a zone they meant to paint.
                  "hud-zone-armed": props.model.brushKind() === kind() && !props.model.eraseTool(),
                }}
                title={kindLabel(kind())}
                onClick={() => props.actions.armZone(kind())}
              >
                {kindLabel(kind())}
              </button>
            )}
          </Index>
          {/* Outside the armed block, because it has to be reachable with no kind picked — latching it
              arms the tool itself. */}
          <button
            type="button"
            class="hud-button hud-zone-kind hud-zone-eraser"
            classList={{ "hud-zone-armed": props.model.eraseTool() }}
            title={t("match.zone.erase")}
            onClick={() => props.actions.toggleErase()}
          >
            {t("match.zone.erase")}
          </button>
        </div>

        <Show when={props.model.brushKind() !== null}>
          <div class="hud-zone-brush">
            <span class="hud-dim">{t("match.zone.radius")}</span>
            <button
              type="button"
              class="hud-button hud-zone-step"
              onClick={() => props.actions.brushBy(-1)}
            >
              −
            </button>
            <span class="hud-zone-radius">{props.model.brushRadius()}</span>
            <button
              type="button"
              class="hud-button hud-zone-step"
              onClick={() => props.actions.brushBy(1)}
            >
              +
            </button>
            {/* What the NEXT stroke does, which is the latch inverted by shift. Shown even when it
                agrees with the button above, because the shift key has no other feedback. */}
            <Show when={props.model.erasing()}>
              <span class="hud-warn hud-zone-erasing">{t("match.zone.erasing")}</span>
            </Show>
          </div>
          <div class="hud-zone-modes">
            {/* Rectangle first, because it is the default and the common case. */}
            <button
              type="button"
              class="hud-button hud-zone-mode"
              classList={{ "hud-zone-armed": props.model.brushMode() === "rect" }}
              onClick={() => props.actions.setBrushMode("rect")}
            >
              {t("match.zone.rect")}
            </button>
            <button
              type="button"
              class="hud-button hud-zone-mode"
              classList={{ "hud-zone-armed": props.model.brushMode() === "freehand" }}
              onClick={() => props.actions.setBrushMode("freehand")}
            >
              {t("match.zone.freehand")}
            </button>
          </div>
          {/* Only while a kind is armed. A permanent hint is noise; this is exactly when the controls
              need explaining. */}
          <div class="hud-dim hud-zone-hint">{t("match.zone.hint")}</div>
        </Show>

        <Show
          when={props.model.zones().length > 0}
          fallback={<div class="hud-dim hud-zone-empty">{t("match.zone.empty")}</div>}
        >
          <ul class="hud-zone-list">
            <For each={props.model.zones()}>
              {(row) => (
                <li class="hud-zone-row">
                  <span class="hud-zone-name">{kindLabel(row.kind)}</span>
                  <span class="hud-dim hud-zone-detail">{rowDetail(row)}</span>
                  {/* Workers against the cap, for the two kinds that have one. Highlighted when full,
                      because that is the state in which the family panel refuses to add another and the
                      reason is not otherwise on screen — and the cap is a function of AREA, so the fix is
                      to paint more ground. */}
                  <span
                    class="hud-dim hud-zone-workers"
                    classList={{
                      "hud-warn-text": row.workerCap >= 0 && row.workers >= row.workerCap,
                    }}
                  >
                    {row.workerCap < 0
                      ? t("match.zone.workers", { count: row.workers })
                      : t("match.zone.workersOf", { workers: row.workers, cap: row.workerCap })}
                  </span>
                  <button
                    type="button"
                    class="hud-button hud-zone-clear"
                    title={t("match.zone.erase")}
                    onClick={() => props.actions.clearZone(row.id)}
                  >
                    ×
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </Show>
  );
}
