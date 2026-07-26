import { createSignal, onCleanup, onMount, Show } from "solid-js";
import type { PerspectiveCamera } from "three";
import type { MapControls } from "three/addons/controls/MapControls.js";
import { extentOf } from "@blico/shared";
import { TerrainView } from "../render/TerrainView";
import { createMatchControls, createViewCamera } from "../render/core/cameras";
import { CameraDrive } from "../render/core/cameraDrive";
import { detectAutoTier, type ResolvedTier } from "../render/core/quality";
import { buildSandbox, type Sandbox, type SandboxProgress } from "./sandbox";
import { useI18n } from "../i18n";

/**
 * Largest frame step the camera will act on, in seconds.
 *
 * A backgrounded tab resumes with a multi-second gap, and pan speed is
 * metres-per-second — without this clamp the first frame back teleports the camera
 * clear across the map.
 */
const MAX_FRAME_DT = 0.05;

/**
 * Live match internals, exposed on `window` in development only.
 *
 * Camera behaviour — edge scrolling, keyboard pan, the azimuth ease — cannot be
 * verified from the outside: it is state inside three.js objects, and this window does
 * not composite so a screenshot is not available either. This handle is how those
 * checks are made at all. The `F3` debug overlay will read the same values, so this is
 * the beginning of that panel rather than a throwaway.
 */
export interface MatchDebugHandle {
  camera: PerspectiveCamera;
  controls: MapControls;
  drive: CameraDrive;
}

declare global {
  interface Window {
    __blicoMatch?: MatchDebugHandle;
  }
}

/** True when a text field has focus, so WASD types instead of driving the camera. */
function typing(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || (el as HTMLElement).isContentEditable;
}

/**
 * The in-match three.js host.
 *
 * Same lifecycle shape as the editor's `MapCanvas`: build in `onMount`, drive one
 * `requestAnimationFrame` loop, tear everything down in `onCleanup` — that last part
 * because browsers allow only a handful of live WebGL contexts, so a leaked one on
 * every route change silently kills the canvas.
 *
 * It constructs `TerrainView` with a `WorldSource` and **no overlay extras**, which is
 * the whole point of narrowing that type: a match has no summed-area tables, no spawn
 * analysis and no moisture raster to give it, and now does not need to invent them.
 *
 * Camera handling here is deliberately the editor's orbit preset. The RTS camera —
 * edge scrolling, screen-relative keyboard pan, minimap jump — is its own milestone;
 * borrowing the working one keeps this milestone about the data path.
 */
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

  onMount(() => {
    let disposed = false;
    let view: TerrainView | null = null;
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
      // The route may have been left while the worker was still eroding.
      if (disposed) return;

      setProgress(null);
      setReady(sandbox);

      const extent = extentOf(sandbox.world.field);
      let autoTier: ResolvedTier = "med";

      view = new TerrainView({
        host,
        world: sandbox.world,
        seed: sandbox.params.seed,
        riverDensity: sandbox.params.hydrology.riverDensity,
        rockSlope: sandbox.params.biome.rockSlope,
        tier: "auto",
        autoTier,
      });
      const activeView = view;

      void detectAutoTier(activeView.renderer.getContext()).then((tier) => {
        autoTier = tier;
        if (!disposed) activeView.setQuality("auto", tier);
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

      // Start looking at the first spawn rather than the map centre — on a mostly
      // oceanic map the centre is often open water, which reads as a broken load.
      const first = sandbox.analysis.spawns[0];
      if (first) {
        // Place the camera due south of and above the spawn, then let `focusOn` centre
        // it. Setting position and target independently is how you end up with a
        // camera pointing somewhere other than where the controls think it is.
        camera.position.set(first.x, 900, first.z + 900);
        activeControls.target.set(first.x, 0, first.z);
        activeControls.update();
      }

      // ---- input for the camera ----
      // Listeners live here rather than inside CameraDrive so the class stays
      // testable without a DOM and can also be driven from the minimap later.
      const onKey = (e: KeyboardEvent) => {
        if (typing()) return;
        if (e.type === "keydown" && e.code === "Home") {
          drive.resetAzimuth();
          return;
        }
        drive.setKey(e.code, e.type === "keydown");
      };
      const onPointerMove = (e: PointerEvent) => {
        const rect = dom.getBoundingClientRect();
        drive.setPointer(
          e.clientX - rect.left,
          e.clientY - rect.top,
          rect.width,
          rect.height,
          true,
        );
      };
      // Moving onto a HUD panel fires this, because a panel with `pointer-events: auto`
      // becomes the target and the canvas is left. Without it the last known pointer
      // position could sit in the edge band forever and scroll the map on its own.
      const onPointerLeave = () => drive.clearPointer();
      const onPointerDown = () => {
        drive.setPointerDown(true);
        // Any deliberate mouse action cancels an in-flight azimuth ease — fighting the
        // user's own rotation would feel like the camera is stuck.
        drive.cancelAzimuthReset();
      };
      const onPointerUp = () => drive.setPointerDown(false);
      const onWheel = () => drive.cancelAzimuthReset();
      const onBlur = () => drive.setWindowFocused(false);
      const onFocus = () => drive.setWindowFocused(true);

      window.addEventListener("keydown", onKey);
      window.addEventListener("keyup", onKey);
      window.addEventListener("blur", onBlur);
      window.addEventListener("focus", onFocus);
      dom.addEventListener("pointermove", onPointerMove);
      dom.addEventListener("pointerleave", onPointerLeave);
      dom.addEventListener("pointerdown", onPointerDown);
      dom.addEventListener("pointerup", onPointerUp);
      dom.addEventListener("pointercancel", onPointerUp);
      dom.addEventListener("wheel", onWheel, { passive: true });
      detachInput = () => {
        window.removeEventListener("keydown", onKey);
        window.removeEventListener("keyup", onKey);
        window.removeEventListener("blur", onBlur);
        window.removeEventListener("focus", onFocus);
        dom.removeEventListener("pointermove", onPointerMove);
        dom.removeEventListener("pointerleave", onPointerLeave);
        dom.removeEventListener("pointerdown", onPointerDown);
        dom.removeEventListener("pointerup", onPointerUp);
        dom.removeEventListener("pointercancel", onPointerUp);
        dom.removeEventListener("wheel", onWheel);
      };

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

      // A 20 Hz pump standing in for the simulation. There is no `step()` yet, so it
      // only advances a counter — but it is the same cadence and the same ownership
      // (one interval, cleaned up on unmount) the real tick loop will have, which is
      // what makes the harness worth having before the sim exists.
      pump = window.setInterval(() => setTick((k) => k + 1), 50);

      if (import.meta.env.DEV) {
        window.__blicoMatch = { camera, controls: activeControls, drive };
      }

      const started = performance.now();
      let last = started;
      const loop = () => {
        raf = requestAnimationFrame(loop);
        const now = performance.now();
        const dt = Math.min((now - last) / 1000, MAX_FRAME_DT);
        last = now;
        // Drive first, then let the controls apply damping to the result. The other
        // order would have damping chase a target the drive is about to overwrite.
        drive.update(dt, camera, activeControls);
        activeControls.update();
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
              {/* Measured on this machine, not estimated. The derive figure is what a
                  joining peer pays before it can render anything. */}
              <div class="hud-dim">
                {t("match.status.generated", { ms: n(sandbox().measurements.generateMs, 0) })} ·{" "}
                {t("match.status.derived", { ms: n(sandbox().measurements.deriveMs, 0) })} ·{" "}
                {t("match.status.bakeSize", {
                  kib: n(sandbox().measurements.bakeBytes / 1024, 0),
                })}
              </div>
              <div class="hud-dim selectable">{sandbox().bakeHash.slice(0, 16)}…</div>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
}
