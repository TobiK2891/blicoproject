import { Index, Show } from "solid-js";
import { useI18n } from "../../i18n";
import type { BuildOption, HudActions, HudModel } from "./model";

/**
 * The build menu: one button per placeable kind, with its cost and why it is unavailable.
 *
 * ## The disabled reason is not decoration
 *
 * Every entry's `problem` comes from `affordProblem` in the simulation — the same function
 * `validate` calls. So an entry is greyed out for exactly the reasons a placement would be refused,
 * and the tooltip says which. A menu with its own idea of affordability is a second set of rules,
 * and the two drift until the menu offers something the simulation will not accept; the
 * predecessor's lobby did precisely that with its colour rule and left new players in a dead end
 * with nothing on screen to explain it.
 *
 * ## Two kinds of unavailable, kept apart
 *
 * A button greys out for cost, population and caps — things that do not change as the mouse moves.
 * Ground is the ghost's business, and it turns the PREVIEW red rather than the button grey. Mixing
 * them would make the whole menu flicker as the cursor crossed a hillside.
 */
export function BuildMenu(props: { model: HudModel; actions: HudActions }) {
  const { t, n } = useI18n();

  const label = (option: BuildOption): string => t(`match.build.${option.key}`);
  const title = (option: BuildOption): string => {
    const cost = t("match.build.cost", { wood: n(option.cost) });
    if (!option.problem) return `${label(option)} — ${cost}`;
    return `${label(option)} — ${cost} · ${t(`match.reject.${option.problem}`)}`;
  };

  return (
    <Show when={props.model.settlement() && props.model.buildOptions().length > 0}>
      <div class="hud-panel hud-build" style={{ "grid-area": "mid-left" }}>
        <div class="hud-build-head">{t("match.build.title")}</div>
        {/*
          `Index`, NOT `For`, and this is a correctness fix rather than an optimisation.

          `For` is keyed by item REFERENCE, and the canvas recomputes these entries from `GameState`
          every tick — fresh objects, twenty times a second. So `For` tore down all eight buttons and
          rebuilt them on every tick: a real click takes about a hundred milliseconds, the mouse-down
          landed on one DOM node and the mouse-up on its replacement, and the browser therefore never
          produced a `click` event at all. The buttons looked and hovered perfectly and could not be
          pressed.

          `Index` keys by POSITION, which is what this list actually is — a fixed set of kinds in a
          fixed order, where only each entry's availability changes. The nodes persist and only the
          text and the `disabled` flag update.
        */}
        <Index each={props.model.buildOptions()}>
          {(option) => (
            <button
              type="button"
              class="hud-button hud-build-entry"
              classList={{ "hud-build-armed": props.model.armed() === option().kind }}
              disabled={option().problem !== null}
              title={title(option())}
              onClick={() => props.actions.arm(option().kind)}
            >
              <span class="hud-build-name">{label(option())}</span>
              <span class="hud-dim hud-build-cost">
                <img src="/icons/goods/wood.png" alt={t("match.goods.wood")} />
                {n(option().cost)}
              </span>
            </button>
          )}
        </Index>
        <Show when={props.model.armed() !== null}>
          {/* Only while something is armed: a permanent hint would be noise, and this is exactly
              when a player needs to know the controls exist. */}
          <div class="hud-dim hud-build-hint">{t("match.build.hint")}</div>
          <Show when={props.model.placeProblem()}>
            {(problem) => <div class="hud-warn">{t(`match.reject.${problem()}`)}</div>}
          </Show>
        </Show>
      </div>
    </Show>
  );
}
