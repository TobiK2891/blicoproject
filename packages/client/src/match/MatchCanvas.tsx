import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { PerspectiveCamera } from "three";
import type { MapControls } from "three/addons/controls/MapControls.js";
import { extentOf, PAUSE_FREE_RESUME_TICKS, TICK_RATE } from "@blico/shared";
import { MatchView } from "../render/MatchView";
import { createMatchControls, createViewCamera } from "../render/core/cameras";
import { CameraDrive } from "../render/core/cameraDrive";
import { detectAutoTier, type ResolvedTier } from "../render/core/quality";
import type { UnitView } from "../render/units/unitLayer";
import type { OrderMarker } from "../render/units/groundMarkers";
import { buildSandbox, type Sandbox, type SandboxProgress } from "./sandbox";
import { LocalMatch } from "./localMatch";
import { MatchClock } from "./clock";
import { coloursForSlots, SELECTION_HEX } from "./palette";
import { attachMatchInput } from "./input";
import { Selection, type Rect } from "./selection";
import { useI18n } from "../i18n";

/**
 * The in-match three.js host.
 *
 * Same lifecycle shape as the editor's `MapCanvas`: build in `onMount`, drive one
 * `requestAnimationFrame` loop, tear everything down in `onCleanup` — that last part
 * because browsers allow only a handful of live WebGL contexts, so a leaked one on every
 * route change silently kills the canvas.
 *
 * Everything else lives elsewhere on purpose: scene composition in `MatchView`, camera
 * behaviour in `CameraDrive`, input rules in `input.ts`, selection rules in `selection.ts`.
 * What stays here is the part that genuinely needs the framework and the DOM.
 */

/** Largest frame step the camera acts on. A backgrounded tab returns with a huge gap. */
const MAX_FRAME_DT = 0.05;

/** Selection ring radius in metres — a little wider than the unit's own footprint. */
const SELECTION_RADIUS_M = 9;

/**
 * Live match internals, exposed on `window` in development only.
 *
 * Camera and selection behaviour is state inside three.js objects, and this window does not
 * composite so a screenshot is not available either — this handle is how those checks are
 * made at all. The `F3` debug overlay will read the same values, so it is the beginning of
 * that panel rather than a throwaway.
 */
export interface MatchDebugHandle {
  camera: PerspectiveCamera;
  controls: MapControls;
  drive: CameraDrive;
  match: LocalMatch;
  selection: Selection;
  clock: MatchClock;
}

declare global {
  interface Window {
    __blicoMatch?: MatchDebugHandle;
  }
}

export function MatchCanvas() {
  const { t, n } = useI18n();
  let host!: HTMLDivElement;

  const [progress, setProgress] = createSignal<SandboxProgress | null>({
    phase: "generating",
    fraction: 0,
    detail: "base",
  });
  const [ready, setReady] = createSignal<Sandbox | null>(null);
  const [failed, setFailed] = createSignal<string | null>(null);
  const [tick, setTick] = createSignal(0);
  const [selectedCount, setSelectedCount] = createSignal(0);
  const [orderState, setOrderState] = createSignal<"idle" | "moving">("idle");
  const [marquee, setMarquee] = createSignal<Rect | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  /** Pause view: who paused, and seconds until anyone may lift it (0 = now). */
  const [paused, setPaused] = createSignal<{ by: number; freeIn: number; mine: boolean } | null>(
    null,
  );
  /**
   * Submits `foundSettlement`, wired once the match exists.
   *
   * A callback rather than reaching into the match from the markup: the HUD is rebuilt by Solid
   * whenever a signal changes, and it must not close over objects that only exist after the async
   * setup has finished.
   */
  let foundSettlement: (() => void) | null = null;

  onMount(() => {
    let disposed = false;
    let view: MatchView | null = null;
    let raf = 0;
    let observer: ResizeObserver | null = null;
    let controls: MapControls | null = null;
    let pump: number | null = null;
    let detachInput: (() => void) | null = null;

    void (async () => {
      let sandbox: Sandbox;
      try {
        sandbox = await buildSandbox({ onProgress: setProgress });
      } catch (err) {
        if (!disposed) setFailed(err instanceof Error ? err.message : String(err));
        return;
      }
      if (disposed) return;

      setProgress(null);
      setReady(sandbox);

      const extent = extentOf(sandbox.world.field);
      // One player per spawn, all locally controlled. The sandbox has no opponent; slot 0 is
      // "me" and the rest exist so unit colours and separation are exercised rather than
      // merely theoretical.
      const slots = sandbox.analysis.spawns.map((_, index) => index);
      const localSlot = 0;
      const match = new LocalMatch(
        sandbox.simContext,
        slots.map((slot) => ({ slot, spawnIndex: slot })),
      );
      const selection = new Selection();
      const clock = new MatchClock(TICK_RATE, performance.now());

      let autoTier: ResolvedTier = "med";
      view = new MatchView({
        host,
        world: sandbox.world,
        size: sandbox.analysis.size,
        extent,
        seed: sandbox.params.seed,
        riverDensity: sandbox.params.hydrology.riverDensity,
        rockSlope: sandbox.params.biome.rockSlope,
        tier: "auto",
        autoTier,
        colours: coloursForSlots(slots),
        selectionColour: SELECTION_HEX,
        selectionRadius: SELECTION_RADIUS_M,
      });
      const activeView = view;

      void detectAutoTier(activeView.renderer.getContext()).then((tier) => {
        autoTier = tier;
        if (!disposed) activeView.terrain.setQuality("auto", tier);
      });
      void activeView.loadModels();
      activeView.buildAll();

      const camera: PerspectiveCamera = createViewCamera(
        host.clientWidth / host.clientHeight || 1,
        extent,
      );
      const dom = activeView.renderer.domElement;
      controls = createMatchControls(camera, dom, extent);
      const activeControls = controls;
      const drive = new CameraDrive({ extent });

      // Frame on the local player's own unit rather than the map centre — on a mostly
      // oceanic map the centre is often open water, which reads as a broken load.
      const own = match.state.units.find((u) => u.owner === localSlot);
      if (own) {
        camera.position.set(own.x, 420, own.z + 420);
        activeControls.target.set(own.x, 0, own.z);
        activeControls.update();
      }

      foundSettlement = () => {
        const own = match.state.units.filter(
          (u) => u.owner === localSlot && selection.has(u.id),
        );
        if (own.length === 0) return;
        match.submit({ type: "foundSettlement", owner: localSlot, unitId: own[0]!.id });
      };

      const syncSelection = () => {
        setSelectedCount(selection.size);
        const moving = match.state.units.some(
          (u) => u.owner === localSlot && selection.has(u.id) && u.path.length > u.pathSeg,
        );
        setOrderState(moving ? "moving" : "idle");
      };

      detachInput = attachMatchInput({
        dom,
        camera,
        controls: activeControls,
        drive,
        match,
        view: activeView,
        selection,
        field: sandbox.world.field,
        localSlot,
        onSelectionChange: syncSelection,
        onMarquee: setMarquee,
      });

      const resize = () => {
        const w = host.clientWidth;
        const h = host.clientHeight;
        if (w === 0 || h === 0) return;
        activeView.resize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      observer = new ResizeObserver(resize);
      observer.observe(host);
      resize();

      // The 20 Hz simulation pump. A plain interval for now; the networked driver replaces
      // it with a worker-pumped loop, because a backgrounded tab throttles page timers to
      // once a minute while worker timers keep running at once a second.
      let lastNotice = 0;
      pump = window.setInterval(() => {
        match.tick();
        clock.onTick(performance.now());
        setTick(match.state.tick);
        selection.retain(new Set(match.state.units.map((u) => u.id)));

        const pause = match.state.pause;
        setPaused(
          pause
            ? {
                by: pause.by,
                // Counted in TICKS and converted here, because the rule lives in the
                // simulation. Deriving it from a wall clock would drift from what the sim
                // will actually allow.
                freeIn: Math.max(
                  0,
                  Math.ceil(
                    (PAUSE_FREE_RESUME_TICKS - (match.state.tick - pause.sinceTick)) / TICK_RATE,
                  ),
                ),
                mine: pause.by === localSlot,
              }
            : null,
        );
        // Every tick, not only when the SELECTION changes: the selection can stay identical
        // while what it is doing changes — an order arriving, a destination reached — and
        // syncing only on selection changes left the panel claiming "holding position" about
        // a unit that was visibly walking. Solid drops writes that do not change the value.
        syncSelection();

        const latest = match.events.length;
        if (latest > lastNotice) {
          lastNotice = latest;
          const event = match.events[latest - 1]!;
          if (event.type === "commandRejected") {
            const key = `match.reject.${event.reason}`;
            setNotice(key);
            window.setTimeout(
              () => setNotice((current) => (current === key ? null : current)),
              1600,
            );
          }
        }
      }, 1000 / TICK_RATE);

      if (import.meta.env.DEV) {
        window.__blicoMatch = { camera, controls: activeControls, drive, match, selection, clock };
      }

      const started = performance.now();
      let last = started;
      let seenTerrainVersion = -1;
      let fogPrimed = false;
      const unitViews: UnitView[] = [];
      const loop = () => {
        raf = requestAnimationFrame(loop);
        const now = performance.now();
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        drive.update(dt, camera, activeControls);
        activeControls.update();

        // Push the simulation's fog into the mask texture. Rate-limited to the tick, never per
        // frame: we render at up to 144 Hz and a 51×51-cell dirty rect is ~10 KB of upload.
        const fogState = match.runtime.fog.get(localSlot);
        const localPlayer = match.state.players.find((p) => p.slot === localSlot);
        if (fogState && localPlayer) {
          if (!fogPrimed) {
            // Once, at the start: the whole map, so unexplored terrain is washed out from the first
            // frame rather than appearing and then being hidden.
            activeView.fog.applyAll(localPlayer.explored, fogState.vision);
            fogPrimed = true;
          } else if (fogState.dirty) {
            activeView.fog.apply(localPlayer.explored, fogState.vision, fogState.dirty);
          }
        }

        // A settlement changed the terrain. Polled from a counter rather than driven by an event,
        // so a frame that happens to fall between the tick and the event cannot render a levelled
        // pad with the old ground under it.
        if (match.terrainVersion !== seenTerrainVersion) {
          seenTerrainVersion = match.terrainVersion;
          activeView.setPads(
            match.runtime.terrain.pads,
            match.state.settlements.map((s) => ({
              id: s.id,
              owner: s.owner,
              x: s.pad.x,
              z: s.pad.z,
              level: s.pad.level,
            })),
          );
        }

        // Pair each unit with where it was one tick ago, and filter by visibility HERE — once per
        // frame, into one flat array. No layer below this reads the fog: a hidden unit is simply
        // absent, never tinted, because a fog-coloured silhouette is still an intel leak. Doing it
        // in one pass is also what avoids the predecessor's `O(entities × stamps)` cost, where six
        // render memos each linearly scanned a list of reveal circles.
        unitViews.length = 0;
        const prev = match.prevState;
        const cell = sandbox.world.field.cellSize;
        for (const unit of match.state.units) {
          if (unit.owner !== localSlot) {
            const i = Math.round(unit.x / cell);
            const j = Math.round(unit.z / cell);
            // Enemies are drawn only where the local player can see RIGHT NOW. Remembered ground
            // does not remember who was standing on it — that would be a "last known position",
            // which is per-player path-dependent state and is deliberately not in this scope.
            if (!activeView.fog.isVisible(i, j)) continue;
          }
          const before = prev.units.find((u) => u.id === unit.id);
          unitViews.push({
            id: unit.id,
            owner: unit.owner,
            x: unit.x,
            z: unit.z,
            prevX: before?.x ?? unit.x,
            prevZ: before?.z ?? unit.z,
          });
        }

        activeView.setFrame(
          unitViews,
          clock.alpha(now),
          // Rings follow the INTERPOLATED position, so they do not trail the unit by a tick.
          selection
            .list()
            .map((id) => activeView.unitPositions.get(id))
            .filter((p): p is { x: number; y: number; z: number } => p !== undefined),
          match.state.units
            .filter((u) => u.owner === localSlot && selection.has(u.id))
            .map<OrderMarker>((u) => ({
              path: u.path.slice(u.pathSeg),
              fromX: u.x,
              fromZ: u.z,
            })),
        );

        activeView.render(camera, activeControls.target, (now - started) / 1000);
      };
      raf = requestAnimationFrame(loop);
    })();

    onCleanup(() => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      if (pump !== null) window.clearInterval(pump);
      detachInput?.();
      observer?.disconnect();
      controls?.dispose();
      view?.dispose();
      if (import.meta.env.DEV) delete window.__blicoMatch;
    });
  });

  return (
    <div class="match">
      <div class="match-canvas" ref={host} />

      <Show when={marquee()}>
        {(box) => (
          <div
            class="match-marquee"
            style={{
              left: `${box().minX}px`,
              top: `${box().minY}px`,
              width: `${box().maxX - box().minX}px`,
              height: `${box().maxY - box().minY}px`,
            }}
          />
        )}
      </Show>

      {/*
        A SIBLING of `.hud`, not a grid child: an overlay that let clicks through would let a
        player keep issuing orders during a pause, and the simulation refusing them silently
        would look like the game had frozen rather than paused.
      */}
      <Show when={paused()}>
        {(p) => (
          <div class="match-overlay">
            <h1>{t("match.pause.title")}</h1>
            <p>{t("match.pause.by", { name: t("match.pause.player", { slot: p().by + 1 }) })}</p>
            <p class="hud-dim">
              {p().mine || p().freeIn === 0
                ? t("match.pause.canResume")
                : t("match.pause.freeIn", { seconds: p().freeIn })}
            </p>
            <p class="hud-dim">{t("match.pause.hint")}</p>
          </div>
        )}
      </Show>

      <Show when={progress()}>
        {(p) => (
          <div class="match-loading">
            <h1>{t("match.loading.title")}</h1>
            <p>{t(`match.loading.${p().phase}`)}</p>
            <div class="match-loading-bar">
              <div
                class="match-loading-fill"
                style={{ width: `${Math.round(Math.max(0, p().fraction) * 100)}%` }}
              />
            </div>
          </div>
        )}
      </Show>

      <Show when={failed()}>
        {(message) => (
          <div class="match-loading">
            <h1>{t("match.loading.failed")}</h1>
            <p class="selectable">{message()}</p>
          </div>
        )}
      </Show>

      <Show when={ready()}>
        {(sandbox) => (
          <div class="hud">
            <div class="hud-panel hud-status" style={{ "grid-area": "top-center" }}>
              <div>
                {t("match.status.tick")} {n(tick(), 0)}
              </div>
              <div class="hud-dim">
                {t("match.status.generated", { ms: n(sandbox().measurements.generateMs, 0) })} ·{" "}
                {t("match.status.derived", { ms: n(sandbox().measurements.deriveMs, 0) })} ·{" "}
                {t("match.status.bakeSize", {
                  kib: n(sandbox().measurements.bakeBytes / 1024, 0),
                })}
              </div>
              <div class="hud-dim selectable">{sandbox().bakeHash.slice(0, 16)}…</div>
            </div>

            {/* One grid cell, two stacked children: two elements claiming the same
                `grid-area` would overlap, and the toast has to sit above the panel. */}
            <div class="hud-bottom-stack" style={{ "grid-area": "bottom-center" }}>
              <Show when={notice()}>
                {(key) => <div class="hud-panel hud-toast">{t(key())}</div>}
              </Show>
              <div class="hud-panel hud-selection">
                <Show
                  when={selectedCount() > 0}
                  fallback={<span class="hud-dim">{t("match.selection.empty")}</span>}
                >
                  <div>
                    {t("match.unit.settlers", { count: selectedCount() })} ·{" "}
                    <span class="hud-dim">{t(`match.selection.order.${orderState()}`)}</span>
                  </div>
                  <div class="hud-actions">
                    {/*
                      Enabled whenever something is selected and idle. The full rule set — clear of
                      other settlements, suitable ground, one per tick — lives in the simulation,
                      and mirroring it here would be a second set of rules that could disagree with
                      the first. A refused attempt surfaces as a toast that says why.
                    */}
                    <button
                      type="button"
                      class="hud-button"
                      disabled={orderState() === "moving"}
                      onClick={() => foundSettlement?.()}
                    >
                      {t("match.selection.found")}
                    </button>
                  </div>
                </Show>
              </div>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
