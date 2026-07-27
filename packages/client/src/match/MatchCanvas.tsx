import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { useNavigate } from "@solidjs/router";
import type { PerspectiveCamera } from "three";
import type { MapControls } from "three/addons/controls/MapControls.js";
import { extentOf, PAUSE_FREE_RESUME_TICKS, SETTLER_RADIUS, TICK_RATE } from "@blico/shared";
import { MatchView } from "../render/MatchView";
import { createMatchControls, createViewCamera } from "../render/core/cameras";
import { CameraDrive } from "../render/core/cameraDrive";
import { detectAutoTier, type ResolvedTier } from "../render/core/quality";
import { sandboxSetup } from "./sandbox";
import { joinMatch, type NetworkSetup } from "../net/matchSession";
import { useSession } from "../net/session";
import type { MatchSetup, SetupProgress } from "./setup";
import { MatchClock } from "./clock";
import { TickPump } from "./tickPump";
import { coloursForSlots, SELECTION_HEX } from "./palette";
import { attachMatchInput } from "./input";
import { Selection, type Rect } from "./selection";
import { FrameDriver } from "./frame";
import { Minimap } from "./minimap/minimapCanvas";
import { Hud } from "./hud/Hud";
import { createHudModel, type HudActions } from "./hud/model";
import {
  buildOptions,
  focusSettlement,
  summariseBuilding,
  summariseSettlement,
} from "./hud/summary";
import { Placement } from "./placement";
import { pauseCooldownSeconds } from "./hud/StatusStrip";
import { PauseOverlay, EndedOverlay, HotkeySheet } from "./hud/Overlays";
import { useI18n } from "../i18n";

/**
 * The in-match three.js host.
 *
 * Same lifecycle shape as the editor's `MapCanvas`: build in `onMount`, drive one
 * `requestAnimationFrame` loop, tear everything down in `onCleanup` — that last part because browsers
 * allow only a handful of live WebGL contexts, so a leaked one on every route change silently kills the
 * canvas.
 *
 * Everything else lives elsewhere on purpose: scene composition in `MatchView`, camera behaviour in
 * `CameraDrive`, input rules in `input.ts`, what a frame may show in `frame.ts`, and the simulation
 * behind `MatchDriver` — so this component cannot tell a local sandbox from a networked match.
 */

/** Largest frame step the camera acts on. A backgrounded tab returns with a huge gap. */
const MAX_FRAME_DT = 0.05;

/**
 * Selection ring radius in metres.
 *
 * The unit's own footprint radius, which is also what the simulation separates by — so the ring
 * marks the space the party actually occupies. It used to be wider than the footprint, which made
 * sense around a single oversized marker and stopped making sense once a party became fifteen
 * figures spread over roughly this much ground.
 */
const SELECTION_RADIUS_M = SETTLER_RADIUS;

const MINIMAP_KEY = "blico-minimap-open";

export interface MatchDebugHandle {
  camera: PerspectiveCamera;
  controls: MapControls;
  drive: CameraDrive;
  setup: MatchSetup;
  selection: Selection;
  clock: MatchClock;
  /**
   * The scene and the frame driver.
   *
   * Exposed so figure and building counts can be read, and so ONE frame can be driven by hand.
   * That is not only a convenience: an embedded pane that never composites gets no
   * `requestAnimationFrame` at all, so the render path is otherwise unreachable and unverifiable
   * there — while the worker-driven tick pump keeps the simulation running perfectly.
   */
  view: MatchView;
  frame: FrameDriver;
  /** Build mode, so a placement can be inspected without going through the pointer. */
  placement: Placement;
}

declare global {
  interface Window {
    __blicoMatch?: MatchDebugHandle;
  }
}

export function MatchCanvas(props: { code: string | null }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const session = useSession();
  let host!: HTMLDivElement;

  const model = createHudModel();
  const [progress, setProgress] = createSignal<SetupProgress | null>({
    phase: "generating",
    fraction: 0,
  });
  const [ready, setReady] = createSignal<MatchSetup | null>(null);
  const [failed, setFailed] = createSignal<string | null>(null);
  const [marquee, setMarquee] = createSignal<Rect | null>(null);
  const [minimapOpen, setMinimapOpen] = createSignal(readMinimapPref());
  const [sheetOpen, setSheetOpen] = createSignal(false);
  /**
   * The tick clock, published once the setup finishes.
   *
   * A signal rather than a plain variable, because the HUD reads it during render and Solid has to know
   * when it appears. Constructing one inline in the markup would build a fresh clock on every re-render
   * and report a nonsense interval.
   */
  const [clock, setClock] = createSignal<MatchClock | null>(null);

  /**
   * Actions the HUD can take, wired once the driver exists.
   *
   * Callbacks rather than reaching into the match from the markup: the HUD is rebuilt by Solid whenever
   * a signal changes, and it must not close over objects that only exist after the async setup.
   *
   * ## Why this object is never replaced
   *
   * It used to be a `let` that the async setup reassigned, and that silently broke EVERY button in
   * the HUD — "found settlement", "centre camera", and pause and resume in the overlays all did
   * nothing, with no error anywhere. Solid's compiler wraps a JSX attribute in a getter only when the
   * expression looks reactive; `actions={actions}` is a bare identifier, so it is read ONCE when the
   * markup is created and the components kept the stubs forever. (The same file already works around
   * this for the minimap, with `onMinimapPointer={(event) => onMinimapPointer(event)}` — the wrapper
   * is what makes that one re-read the variable. This object was simply missed.)
   *
   * So the identity is fixed at module-body time and each method delegates through `live`. Nothing
   * downstream has to be reactive, nothing has to remember to wrap, and a future action added here
   * cannot reintroduce the bug.
   */
  let live: HudActions | null = null;
  const actions: HudActions = {
    foundSettlement: () => live?.foundSettlement(),
    centreCamera: () => live?.centreCamera(),
    pause: () => live?.pause(),
    resume: () => live?.resume(),
    // Reachable before the driver exists — a player may leave while the map is still downloading.
    leave: () => (live ? live.leave() : navigate("/")),
    arm: (kind) => live?.arm(kind),
    upgradeCentre: () => live?.upgradeCentre(),
    cancelBuilding: (id) => live?.cancelBuilding(id),
    demolishBuilding: (id) => live?.demolishBuilding(id),
  };
  let minimap: Minimap | null = null;
  let minimapCanvas: HTMLCanvasElement | null = null;
  let attachMinimap: (() => void) | null = null;
  let onMinimapPointer: (event: PointerEvent) => void = () => {};

  onMount(() => {
    let disposed = false;
    let view: MatchView | null = null;
    let raf = 0;
    let observer: ResizeObserver | null = null;
    let controls: MapControls | null = null;
    let pump: TickPump | null = null;
    let detachInput: (() => void) | null = null;
    let setup: MatchSetup | null = null;

    void (async () => {
      try {
        setup = props.code
          ? await joinMatch(props.code, session, setProgress)
          : await sandboxSetup({
              onProgress: (p) => setProgress({ phase: p.phase, fraction: p.fraction }),
            });
      } catch (error) {
        if (!disposed) setFailed(error instanceof Error ? error.message : String(error));
        return;
      }
      if (disposed) {
        setup.dispose();
        return;
      }

      const active = setup;
      const driver = active.driver;
      const network = props.code ? (active as NetworkSetup) : null;
      setProgress(null);
      setReady(active);
      model.setPlayers(
        active.players.map((player) => ({
          slot: player.slot,
          name: player.name,
          color: player.color,
          away: false,
        })),
      );

      const extent = extentOf(active.world.field);
      const selection = new Selection();
      const matchClock = new MatchClock(TICK_RATE, performance.now());
      setClock(matchClock);

      let autoTier: ResolvedTier = "med";
      view = new MatchView({
        host,
        world: active.world,
        size: active.analysis.size,
        extent,
        seed: active.render.seed,
        riverDensity: active.render.riverDensity,
        rockSlope: active.render.rockSlope,
        tier: "auto",
        autoTier,
        colours: coloursForSlots(active.players.map((player) => player.slot)),
        selectionColour: SELECTION_HEX,
        selectionRadius: SELECTION_RADIUS_M,
      });
      const activeView = view;

      void detectAutoTier(activeView.renderer.getContext()).then((tier) => {
        autoTier = tier;
        if (!disposed) activeView.terrain.setQuality("auto", tier);
      });
      void activeView.loadModels();
      // Warm only the roles this scope can actually show. The nine character GLBs are ~23 MB
      // together and the Settler is 4.3 MB of that; fetching the set up front would put a stall in
      // front of a match that needs exactly one of them. The rest arrive with the jobs that use
      // them, on first sight, which is what `CharacterCatalogue` is built around.
      activeView.characters.warm(["Settler"]);
      activeView.buildAll();

      const camera: PerspectiveCamera = createViewCamera(
        host.clientWidth / host.clientHeight || 1,
        extent,
      );
      const dom = activeView.renderer.domElement;
      controls = createMatchControls(camera, dom, extent);
      const activeControls = controls;
      const drive = new CameraDrive({ extent });

      // Frame on the local player's own unit rather than the map centre — on a mostly oceanic map the
      // centre is often open water, which reads as a broken load.
      const own = driver.state.units.find((unit) => unit.owner === driver.localSlot);
      if (own) drive.focusOn(own.x, own.z, camera, activeControls);

      const centreOnSelection = () => {
        const mine = driver.state.units.filter(
          (unit) =>
            unit.owner === driver.localSlot && (selection.size === 0 || selection.has(unit.id)),
        );
        if (mine.length === 0) return;
        const x = mine.reduce((sum, unit) => sum + unit.x, 0) / mine.length;
        const z = mine.reduce((sum, unit) => sum + unit.z, 0) / mine.length;
        drive.focusOn(x, z, camera, activeControls);
      };

      /**
       * Show a transient message, and clear it only if nothing newer replaced it.
       *
       * Shared by the simulation's own rejections and by a placement the client refused locally, so
       * both look the same to the player — which they should: "that cannot go there" is one kind of
       * answer whether the client worked it out or the server did.
       */
      const showNotice = (key: string): void => {
        model.setNotice(key);
        window.setTimeout(
          () => model.setNotice((current) => (current === key ? null : current)),
          1600,
        );
      };

      /** The settlement the HUD talks about, and the one a placement belongs to. */
      const focus = () => focusSettlement(driver.state, driver.localSlot);

      const placement = new Placement({
        driver,
        view: activeView,
        dom,
        camera,
        settlement: focus,
        onChange: () => {
          model.setArmed(placement.kind);
          model.setArmedRot(placement.rot);
          model.setPlaceProblem(placement.problem);
        },
        onRefused: (reason) => showNotice(`match.reject.${reason}`),
      });

      live = {
        foundSettlement: () => {
          const mine = driver.state.units.filter(
            (unit) => unit.owner === driver.localSlot && selection.has(unit.id),
          );
          if (mine.length === 0) return;
          driver.submit({
            type: "foundSettlement",
            owner: driver.localSlot,
            unitId: mine[0]!.id,
          });
        },
        centreCamera: centreOnSelection,
        pause: () => driver.submit({ type: "pauseMatch", owner: driver.localSlot }),
        resume: () => driver.submit({ type: "resumeMatch", owner: driver.localSlot }),
        leave: () => {
          if (props.code) session.send({ t: "leaveMatch" });
          navigate("/");
        },
        arm: (kind) => placement.arm(kind as never),
        upgradeCentre: () => {
          const settlement = focus();
          if (settlement) {
            driver.submit({
              type: "upgradeCentre",
              owner: driver.localSlot,
              settlementId: settlement.id,
            });
          }
        },
        cancelBuilding: (id) => {
          driver.submit({ type: "cancelBuilding", owner: driver.localSlot, buildingId: id });
          model.setBuilding(null);
        },
        demolishBuilding: (id) => {
          driver.submit({ type: "demolishBuilding", owner: driver.localSlot, buildingId: id });
          model.setBuilding(null);
        },
      };

      const bitmap = {
        field: active.world.field,
        biomeField: active.world.biomeField,
        isWater: active.world.hydrology.isWater,
        minHeight: -active.world.hydrology.maxLandHeight,
      };

      const frame = new FrameDriver({
        view: activeView,
        driver,
        clock: matchClock,
        selection,
        camera,
        minimap: () => minimap,
        dom,
        bitmap,
      });

      // Built lazily, because a collapsed minimap must cost nothing at all — not "be drawn and hidden".
      attachMinimap = () => {
        if (minimap || !minimapCanvas) return;
        minimap = new Minimap(minimapCanvas, bitmap, active.world.hydrology.rivers);
      };
      onMinimapPointer = (event) => {
        if (!minimap) return;
        const world = minimap.pick(event.offsetX, event.offsetY);
        if (event.buttons === 2 || event.button === 2) {
          // Right-click orders there — free once `minimapToWorld` exists, and RTS standard.
          const ids = driver.state.units
            .filter((unit) => unit.owner === driver.localSlot && selection.has(unit.id))
            .map((unit) => unit.id);
          if (ids.length > 0) {
            driver.submit({
              type: "moveUnits",
              owner: driver.localSlot,
              unitIds: ids,
              x: world.x,
              z: world.z,
              queue: false,
            });
          }
          return;
        }
        drive.focusOn(world.x, world.z, camera, activeControls);
      };
      if (minimapOpen()) attachMinimap();

      const syncSelection = () => {
        model.setSelectedCount(selection.size);
        const moving = driver.state.units.some(
          (unit) =>
            unit.owner === driver.localSlot &&
            selection.has(unit.id) &&
            unit.path.length > unit.pathSeg,
        );
        model.setOrder(moving ? "moving" : "idle");
      };

      /**
       * Push the settlement, the menu and the selected building into the HUD.
       *
       * Called from the tick pump rather than from a Solid effect: the source is `GameState`, which is
       * not reactive, so there is nothing for an effect to track. Solid drops writes that do not
       * change a value, so recomputing every tick costs a comparison per signal.
       */
      /**
       * The last values pushed, as strings, so an unchanged settlement costs one comparison.
       *
       * Solid drops a write that does not change a value, but these are fresh OBJECTS every tick, so
       * every write looks like a change and every consumer re-runs. That is not merely wasteful: it
       * is what made the build menu unclickable, because `For` rebuilt its buttons between a real
       * click's press and release. `Index` fixed the menu; this stops the churn reaching anything
       * else that gets added here later.
       */
      let lastSettlement = "";
      let lastOptions = "";

      const syncEconomy = () => {
        const settlement = focus();
        const summary = settlement ? summariseSettlement(driver.state, settlement) : null;
        const summaryKey = summary ? JSON.stringify(summary) : "";
        if (summaryKey !== lastSettlement) {
          lastSettlement = summaryKey;
          model.setSettlement(summary);
        }
        const options = settlement ? buildOptions(driver.state, settlement) : [];
        const optionsKey = JSON.stringify(options);
        if (optionsKey !== lastOptions) {
          lastOptions = optionsKey;
          model.setBuildOptions(options);
        }
        const selected = model.building();
        if (selected) {
          const next = summariseBuilding(driver.state, selected.id);
          // Compared against what is already displayed rather than against a remembered string: the
          // selected building changes when the player clicks a different one, and that write must get
          // through even if the two happen to summarise identically.
          if (!next || JSON.stringify(next) !== JSON.stringify(selected)) model.setBuilding(next);
        }
        // The armed building's validity depends on state as well as on the cursor — wood arriving or
        // a family being freed can turn a red ghost green without the mouse moving.
        placement.refresh();
      };

      detachInput = attachMatchInput({
        dom,
        camera,
        controls: activeControls,
        drive,
        match: driver,
        view: activeView,
        selection,
        // No `field` here on purpose: input reads the heights the terrain is DRAWN from, live off the
        // view. Levelling a pad replaces that heightfield, so a reference passed once would go stale
        // the moment a settlement was founded.
        localSlot: driver.localSlot,
        onSelectionChange: syncSelection,
        onMarquee: setMarquee,
        placement,
        onBuildingPicked: (id) => {
          model.setBuilding(id === null ? null : summariseBuilding(driver.state, id));
        },
      });

      const onKey = (event: KeyboardEvent) => {
        if (event.target instanceof HTMLInputElement) return;
        if (event.key === "F1") {
          event.preventDefault();
          setSheetOpen((open) => !open);
        } else if (event.key === "m" || event.key === "M") {
          toggleMinimap();
        } else if (event.key === "Escape") {
          setSheetOpen(false);
        } else if (event.key === "p" || event.key === "P") {
          if (driver.state.pause) actions.resume();
          else actions.pause();
        } else if (event.key === " ") {
          event.preventDefault();
          centreOnSelection();
        }
      };
      window.addEventListener("keydown", onKey);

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

      /**
       * The 20 Hz pump.
       *
       * A plain interval. The networked driver applies whatever has arrived and submits for a future
       * tick, so a slow interval delays this client rather than the match — which is the correct
       * failure mode and the reason the relay has a deadline at all.
       */
      let lastNotice = 0;
      let lastTick = driver.state.tick;
      pump = new TickPump(TICK_RATE, () => {
        driver.pump();
        if (driver.state.tick !== lastTick) {
          lastTick = driver.state.tick;
          matchClock.onTick(performance.now());
        }
        model.setTick(driver.state.tick);
        selection.retain(new Set(driver.state.units.map((unit) => unit.id)));

        const pause = driver.state.pause;
        model.setPause(
          pause
            ? {
                by: pause.by,
                // Counted in TICKS and converted here, because the rule lives in the simulation.
                // Deriving it from a wall clock would drift from what the sim will actually allow.
                freeIn: Math.max(
                  0,
                  Math.ceil(
                    (PAUSE_FREE_RESUME_TICKS - (driver.state.tick - pause.sinceTick)) / TICK_RATE,
                  ),
                ),
                mine: pause.by === driver.localSlot,
              }
            : null,
        );

        const me = driver.state.players.find((player) => player.slot === driver.localSlot);
        model.setPauseCooldown(me ? pauseCooldownSeconds(driver.state.tick, me.lastPauseTick) : 0);

        if (network) {
          model.setBehind(network.driver.behind);
          model.setDesync(network.status.desync);
          model.setEnded(network.status.ended);
          model.setResends(network.status.resends);
          const away = new Set(network.status.awaySlots);
          model.setPlayers((players) =>
            players.map((player) => ({ ...player, away: away.has(player.slot) })),
          );
        }

        // Every tick, not only when the SELECTION changes: the selection can stay identical while what
        // it is doing changes — an order arriving, a destination reached — and syncing only on selection
        // changes left the panel claiming "holding position" about a unit that was visibly walking.
        // Solid drops writes that do not change the value.
        syncSelection();
        syncEconomy();

        // `eventSerial`, not `events.length`: the log is capped at 64, so once it fills its length
        // never changes again and every later rejection would be swallowed silently.
        const latest = driver.eventSerial;
        if (latest > lastNotice) {
          lastNotice = latest;
          const event = driver.events[driver.events.length - 1]!;
          if (event.type === "commandRejected") showNotice(`match.reject.${event.reason}`);
        }
      });
      pump.start();

      if (import.meta.env.DEV) {
        window.__blicoMatch = {
          camera,
          controls: activeControls,
          drive,
          setup: active,
          selection,
          clock: matchClock,
          view: activeView,
          frame,
          placement,
        };
      }

      const started = performance.now();
      let last = started;
      const loop = () => {
        raf = requestAnimationFrame(loop);
        const now = performance.now();
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;

        drive.update(dt, camera, activeControls);
        activeControls.update();
        frame.render(now, activeControls.target, (now - started) / 1000);
      };
      raf = requestAnimationFrame(loop);

      onCleanup(() => window.removeEventListener("keydown", onKey));
    })();

    onCleanup(() => {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      pump?.stop();
      detachInput?.();
      observer?.disconnect();
      controls?.dispose();
      view?.dispose();
      setup?.dispose();
      if (import.meta.env.DEV) delete window.__blicoMatch;
    });
  });

  function toggleMinimap(): void {
    setMinimapOpen((open) => {
      const next = !open;
      try {
        localStorage.setItem(MINIMAP_KEY, next ? "1" : "0");
      } catch {
        /* preference only */
      }
      if (next) {
        // Deferred one frame: the canvas element does not exist until Solid has rendered it.
        queueMicrotask(() => attachMinimap?.());
      } else {
        // Dropped entirely rather than merely not drawn, so a collapsed panel costs nothing.
        minimap = null;
      }
      return next;
    });
  }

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

      <Show when={ready() !== null && clock() !== null}>
        <Hud
          model={model}
          actions={actions}
          clock={clock()!}
          localSlot={ready()!.driver.localSlot}
          networked={props.code !== null}
          bakeHash={ready()!.bakeHash}
          minimapRef={(element) => {
            minimapCanvas = element;
            attachMinimap?.();
          }}
          minimapOpen={minimapOpen()}
          onMinimapPointer={(event) => onMinimapPointer(event)}
          onToggleMinimap={toggleMinimap}
          onOpenMenu={() => setSheetOpen(true)}
        />
      </Show>

      {/*
        Siblings of `.hud`, never grid children: the grid lets clicks through so the world stays
        interactive, and an overlay inside it would inherit that — letting a player issue orders during a
        pause while the simulation silently refused them, which reads as a freeze rather than a pause.
      */}
      <PauseOverlay model={model} actions={actions} />
      <EndedOverlay model={model} actions={actions} />
      <HotkeySheet open={sheetOpen()} onClose={() => setSheetOpen(false)} />

      <Show when={progress()}>
        {(p) => (
          <div class="match-loading">
            <h1>{t("match.loading.title")}</h1>
            <p>{t(`match.loading.${p().phase}`)}</p>
            <Show when={p().fraction >= 0}>
              <div class="match-loading-bar">
                <div
                  class="match-loading-fill"
                  style={{ width: `${Math.round(Math.max(0, p().fraction) * 100)}%` }}
                />
              </div>
            </Show>
          </div>
        )}
      </Show>

      <Show when={failed()}>
        {(message) => (
          <div class="match-loading">
            <h1>{t("match.loading.failed")}</h1>
            <p class="selectable">{message()}</p>
            <button type="button" class="ed-primary" onClick={() => navigate("/")}>
              {t("common.back")}
            </button>
          </div>
        )}
      </Show>
    </div>
  );
}

function readMinimapPref(): boolean {
  try {
    // Default OPEN: the minimap is the answer to "where are my units", and a new player who has to
    // discover a toggle first does not have that answer.
    return localStorage.getItem(MINIMAP_KEY) !== "0";
  } catch {
    return true;
  }
}
