import { Show } from "solid-js";
import { useI18n } from "../../i18n";
import { PlayerList } from "./PlayerList";
import { SelectionPanel } from "./SelectionPanel";
import { StatusStrip } from "./StatusStrip";
import { DesyncBanner } from "./Overlays";
import { GoodsBar } from "./GoodsBar";
import { BuildMenu } from "./BuildMenu";
import { SettlementPanel } from "./SettlementPanel";
import { BuildingPanel } from "./BuildingPanel";
import { ZonePanel } from "./ZonePanel";
import { FamilyPanel } from "./FamilyPanel";
import type { HudActions, HudModel } from "./model";
import type { MatchClock } from "../clock";

/**
 * The HUD: one CSS grid with named areas, and `pointer-events: none` on the grid itself.
 *
 * That one line replaces the predecessor's positioning arithmetic — seventeen hard-placed panels and a
 * `left: 252px` — because the world stays clickable straight THROUGH the layout. Panels claim a grid
 * area and never `position: absolute` inside `.hud`; full-screen overlays are siblings of it, so a
 * player cannot issue orders through a pause screen.
 *
 * `mid-left` and `mid-right` were named and left empty when this grid was written, against the day a
 * build palette and a command card existed. They now hold the build menu and whichever of the
 * settlement and building panels applies — and adding them touched CSS and this file's markup, not
 * the layout, which is what naming unused areas bought.
 */
export function Hud(props: {
  model: HudModel;
  actions: HudActions;
  clock: MatchClock;
  localSlot: number;
  networked: boolean;
  bakeHash: string;
  /** Set by the canvas once the minimap canvas is mounted. */
  minimapRef: (element: HTMLCanvasElement) => void;
  minimapOpen: boolean;
  onMinimapPointer: (event: PointerEvent) => void;
  onToggleMinimap: () => void;
  onOpenMenu: () => void;
}) {
  const { t } = useI18n();

  return (
    <div class="hud">
      {/* One grid cell, two stacked children: the roster and the settlement's goods. */}
      <div class="hud-top-stack" style={{ "grid-area": "top-left" }}>
        <PlayerList model={props.model} localSlot={props.localSlot} />
        <GoodsBar model={props.model} />
      </div>

      {/* The two areas ADR 0023 reserved. `mid-left` stacks what the player BUILDS on what they
          BRUSH — both are "put something on the map", and keeping them in one column means the eye
          only has two places to look. `mid-right` holds whichever panel applies: a selected building
          wins over the settlement, because selecting one is the more specific act. */}
      <div class="hud-mid-stack" style={{ "grid-area": "mid-left" }}>
        <BuildMenu model={props.model} actions={props.actions} />
        <ZonePanel model={props.model} actions={props.actions} />
      </div>
      <div class="hud-mid-stack" style={{ "grid-area": "mid-right" }}>
        <Show
          when={props.model.building()}
          fallback={<SettlementPanel model={props.model} actions={props.actions} />}
        >
          <BuildingPanel model={props.model} actions={props.actions} />
        </Show>
        <FamilyPanel model={props.model} actions={props.actions} />
      </div>

      {/* One grid cell, two stacked children: two elements claiming the same area would overlap, and a
          desync banner has to sit under the status rather than on top of it. */}
      <div class="hud-top-stack" style={{ "grid-area": "top-center" }}>
        <StatusStrip model={props.model} clock={props.clock} networked={props.networked} />
        <DesyncBanner model={props.model} />
      </div>

      <div class="hud-panel hud-topright" style={{ "grid-area": "top-right" }}>
        <button type="button" class="hud-button" onClick={() => props.onOpenMenu()}>
          {t("match.menu.open")}
        </button>
        <button type="button" class="hud-button" onClick={() => props.onToggleMinimap()}>
          {props.minimapOpen ? t("match.minimap.hide") : t("match.minimap.show")}
        </button>
      </div>

      <div class="hud-bottom-stack" style={{ "grid-area": "bottom-center" }}>
        <Show when={props.model.notice()}>
          {(key) => <div class="hud-panel hud-toast">{t(key())}</div>}
        </Show>
        <SelectionPanel model={props.model} actions={props.actions} />
      </div>

      <div class="hud-minimap" style={{ "grid-area": "bottom-right" }}>
        <Show when={props.minimapOpen}>
          <div class="hud-panel">
            {/*
              A fixed backing-store size independent of the CSS size: the composite is drawn at cell
              resolution and scaled, so a larger panel costs nothing and the fog edge stays soft.
            */}
            <canvas
              ref={props.minimapRef}
              class="hud-minimap-canvas"
              width={256}
              height={256}
              onPointerDown={(event) => {
                // Captured, so a drag that leaves the widget keeps panning rather than stopping dead at
                // the border.
                event.currentTarget.setPointerCapture(event.pointerId);
                props.onMinimapPointer(event);
              }}
              onPointerMove={(event) => {
                if (event.buttons !== 0) props.onMinimapPointer(event);
              }}
              onContextMenu={(event) => event.preventDefault()}
            />
            <div class="hud-dim selectable">{props.bakeHash.slice(0, 12)}…</div>
          </div>
        </Show>
      </div>
    </div>
  );
}
