import { Index, Show } from "solid-js";
import { PAINTABLE_ZONES, ZONE_KEYS } from "@blico/shared";
import { useI18n } from "../../i18n";
import type { HudActions, HudModel, ZoneRowView } from "./model";

/**
 * The zone tool: pick a kind, set a brush, and see what the settlement already has.
 *
 * ## Both are `Index`
 *
 * For the reason `BuildMenu` records at length. The KIND buttons are a fixed set in a fixed order, so
 * `Index` keys them by position and the nodes survive the twenty recomputations a second the tick pump
 * causes — `For` would tear them down between a real click's press and release and swallow the click
 * entirely.
 *
 * The list below is `Index` too, and that changed when it became one row per KIND rather than one per
 * zone: `kindRows` builds fresh objects every time it runs, so `For`, which keys on the object, would
 * rebuild all six rows twenty times a second for nothing. By position there are at most six of them and
 * the order is the kind order, which is fixed.
 */
export function ZonePanel(props: { model: HudModel; actions: HudActions }) {
  const { t, n } = useI18n();

  const kindLabel = (kind: number): string => t(`match.zone.${ZONE_KEYS[kind]!}`);

  /**
   * One row per KIND the settlement holds, not one per zone.
   *
   * Two reasons, and the second is the better one. It bounds the list at six however many zones a player
   * paints, which is what lets the column stop scrolling. And the worker cap is ALREADY per kind: pooled
   * across every zone of it in the settlement (`kindCrowding`, ADR 0030), so a per-zone row could only ever
   * report the pooled number beside a single zone's area and invite the reading that the two matched.
   *
   * The one thing it loses is a per-zone rub-out button. Erasing has its own tool, and a zone is now
   * clickable on the ground — which is a better way to say "that one" than a row in a list of twelve
   * identically-labelled entries.
   */
  const kindRows = (): ZoneRowView[] => {
    const byKind = new Map<number, ZoneRowView>();
    for (const zone of props.model.zones()) {
      const seen = byKind.get(zone.kind);
      if (!seen) {
        byKind.set(zone.kind, { ...zone, crop: zone.crop ? { ...zone.crop } : null });
        continue;
      }
      seen.cells += zone.cells;
      seen.count += zone.count;
      if (zone.treesLeft !== null) seen.treesLeft = (seen.treesLeft ?? 0) + zone.treesLeft;
      if (zone.crop && seen.crop) {
        seen.crop.bare += zone.crop.bare;
        seen.crop.growing += zone.crop.growing;
        seen.crop.ripe += zone.crop.ripe;
      }
      // The workers and the cap are the POOLED numbers already, identical on every zone of the kind, so
      // they are taken rather than summed — adding them would double a settlement-wide total.
    }
    return [...byKind.values()].sort((a, b) => a.kind - b.kind);
  };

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

  /**
   * Workers against the cap as `2/3`, terse, beside the kind's name.
   *
   * Terse because it has to be. Measured in German at 1280x720 the sentence form wanted 136 px of a
   * 184 px column, which left the crop tally — three numbers a player acts on — squeezed to nothing.
   * The sentence is not lost: it is `workerHint` on the tooltip, the same trade the kind buttons make.
   *
   * A kind with no cap prints the bare count through `n`, so the locale still formats the number and
   * no translated string is invented for something that is only a numeral.
   */
  const workerRatio = (row: ZoneRowView): string =>
    row.workerCap < 0
      ? n(row.workers)
      : t("match.zone.workersRatio", { workers: row.workers, cap: row.workerCap });

  const workerHint = (row: ZoneRowView): string =>
    row.workerCap < 0
      ? t("match.zone.workers", { count: row.workers })
      : t("match.zone.workersOf", { workers: row.workers, cap: row.workerCap });

  return (
    <Show when={props.model.settlement()}>
      {/* A BODY inside `ToolPanel`, whose tab already names it — see there for why the two share a panel. */}
      <div class="hud-zone">
        <div class="hud-zone-kinds">
          <Index each={PAINTABLE_ZONES}>
            {(kind) => (
              <button
                type="button"
                class="ui-btn ui-btn-sm hud-zone-kind"
                // Unlit whenever the next stroke would RUB OUT — whether the rubber is latched or shift is
                // being held. The kind is still armed underneath, and it is not what the next stroke would
                // do. Two lit buttons meaning two different things is how a player ends up erasing a zone
                // they meant to paint.
                aria-pressed={props.model.brushKind() === kind() && !props.model.erasing()}
                title={kindLabel(kind())}
                onClick={() => props.actions.armZone(kind())}
              >
                {kindLabel(kind())}
              </button>
            )}
          </Index>
          {/* Outside the armed block, because it has to be reachable with no kind picked — latching it
              arms the tool itself.

              It is lit by `erasing`, not by the latch, so holding shift lights it and releasing shift puts
              the light back on the kind. That is the whole of the shift feedback: the button that is lit is
              what the next stroke does, and it replaces a "Rubbing out" badge in the brush row below.
              The badge had nowhere to live — measured in that row it left the two stroke modes 19 px each,
              which is an ellipsis and no word. */}
          <button
            type="button"
            class="ui-btn ui-btn-sm hud-zone-kind hud-zone-eraser"
            aria-pressed={props.model.erasing()}
            title={t("match.zone.eraseHint")}
            onClick={() => props.actions.toggleErase()}
          >
            {t("match.zone.erase")}
          </button>
        </div>

        <Show when={props.model.brushKind() !== null}>
          <div class="hud-zone-brush">
            {/* The word "Brush" is a tooltip and not a label: a number between a − and a + is already a
                stepper, and in German the label cost 35 px of a row that measured 53 px too wide. */}
            <button
              type="button"
              class="ui-btn ui-btn-sm hud-zone-step"
              title={t("match.zone.radius")}
              onClick={() => props.actions.brushBy(-1)}
            >
              −
            </button>
            <span class="hud-zone-radius" title={t("match.zone.radius")}>
              {props.model.brushRadius()}
            </span>
            <button
              type="button"
              class="ui-btn ui-btn-sm hud-zone-step"
              title={t("match.zone.radius")}
              onClick={() => props.actions.brushBy(1)}
            >
              +
            </button>
            <span class="hud-zone-spacer" />
            {/* Rectangle first, because it is the default and the common case. */}
            <button
              type="button"
              class="ui-btn ui-btn-sm hud-zone-mode"
              aria-pressed={props.model.brushMode() === "rect"}
              title={t("match.zone.rect")}
              onClick={() => props.actions.setBrushMode("rect")}
            >
              {t("match.zone.rect")}
            </button>
            <button
              type="button"
              class="ui-btn ui-btn-sm hud-zone-mode"
              aria-pressed={props.model.brushMode() === "freehand"}
              title={t("match.zone.freehand")}
              onClick={() => props.actions.setBrushMode("freehand")}
            >
              {t("match.zone.freehand")}
            </button>
          </div>
        </Show>

        <Show
          when={props.model.zones().length > 0}
          fallback={<div class="ui-dim hud-zone-empty">{t("match.zone.empty")}</div>}
        >
          <ul class="ui-list hud-zone-list">
            <Index each={kindRows()}>
              {(row) => (
                <li class="hud-zone-row">
                  {/* The name and the worker count share one column, so the DETAIL gets all the rest —
                      it is the longest of the three and the only one that is a sentence. */}
                  <span class="hud-zone-name">
                    {kindLabel(row().kind)}
                    {/* Highlighted when full, because that is the state in which an assignment is refused
                        and the reason is not otherwise on screen — and the cap is a function of AREA, so
                        the fix is to paint more ground. Shown WHILE the brush is out rather than instead
                        of it, since painting is the fix. */}
                    <span
                      class="ui-dim hud-zone-workers"
                      classList={{
                        "hud-warn-text": row().workerCap >= 0 && row().workers >= row().workerCap,
                      }}
                      title={workerHint(row())}
                    >
                      {workerRatio(row())}
                    </span>
                  </span>
                  <span class="ui-dim hud-zone-detail">{rowDetail(row())}</span>
                </li>
              )}
            </Index>
          </ul>
        </Show>
      </div>
    </Show>
  );
}
