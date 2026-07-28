import { createEffect, onCleanup, onMount } from "solid-js";
import {
  BufferAttribute,
  BufferGeometry,
  Group,
  Line,
  LineBasicMaterial,
  type Camera,
  type OrthographicCamera,
  type PerspectiveCamera,
} from "three";
import type { MapControls } from "three/addons/controls/MapControls.js";
import type { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { extentOf } from "@blico/shared";
import { TerrainView } from "../render/TerrainView";
import {
  clampTarget,
  createEditCamera,
  createEditControls,
  createViewCamera,
  createViewControls,
} from "../render/core/cameras";
import { screenToGround } from "../render/core/coords";
import { detectAutoTier, type ResolvedTier } from "../render/core/quality";
import { editor } from "./state";
import { playBrush } from "../audio/sound";

/**
 * The three.js host.
 *
 * Follows the lifecycle shape the predecessor's editor canvas used: build in
 * `onMount`, drive a requestAnimationFrame loop, let `createEffect` do selective
 * rebuilds keyed on individual signals, and tear everything down in `onCleanup`.
 * That last part matters — browsers allow only a handful of live WebGL contexts,
 * so a leaked one on every route change silently kills the canvas.
 */

/** Segments in the brush cursor ring. */
const CURSOR_SEGMENTS = 48;

/** Metres the cursor ring floats above the surface, to avoid z-fighting. */
const CURSOR_LIFT = 1.5;

export function MapCanvas() {
  let host!: HTMLDivElement;

  onMount(() => {
    const first = editor.analysis();
    if (!first) return;

    let autoTier: ResolvedTier = "med";
    const extent = extentOf(first.field);

    const view = new TerrainView({
      host,
      // A `ViewAnalysis` is both halves at once: the world to render and the extras
      // the eight analysis overlays read.
      world: first,
      overlays: first,
      seed: editor.params().seed,
      riverDensity: editor.params().hydrology.riverDensity,
      rockSlope: editor.params().biome.rockSlope,
      tier: editor.quality(),
      autoTier,
    });

    // GPU detection is async and must not delay the first frame; re-apply when it
    // lands, and only if the user has not chosen a tier explicitly.
    void detectAutoTier(view.renderer.getContext()).then((tier) => {
      autoTier = tier;
      if (editor.quality() === "auto") view.setQuality("auto", tier);
    });

    let perspective: PerspectiveCamera = createViewCamera(
      host.clientWidth / host.clientHeight || 1,
      extent,
    );
    let ortho: OrthographicCamera = createEditCamera(host.clientWidth, host.clientHeight, extent);
    let orbit: MapControls = createViewControls(perspective, view.renderer.domElement, extent);
    let pan: OrbitControls = createEditControls(ortho, view.renderer.domElement, extent);

    const activeCamera = (): Camera => (editor.topDown() ? ortho : perspective);
    const activeControls = () => (editor.topDown() ? pan : orbit);

    view.buildAll();
    void view.loadModels();

    // ---- brush cursor ----
    const ringGeo = new BufferGeometry();
    const ringPositions = new Float32Array((CURSOR_SEGMENTS + 1) * 3);
    ringGeo.setAttribute("position", new BufferAttribute(ringPositions, 3));
    const cursor = new Line(
      ringGeo,
      new LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75 }),
    );
    cursor.frustumCulled = false;
    cursor.visible = false;
    view.scene.add(cursor);

    /** Lay the ring on the terrain so it reads as a footprint, not a floating disc. */
    const placeCursor = (x: number, z: number, radius: number): void => {
      const field = editor.analysis()?.field;
      if (!field) return;
      for (let s = 0; s <= CURSOR_SEGMENTS; s++) {
        const a = (s / CURSOR_SEGMENTS) * Math.PI * 2;
        const px = x + Math.cos(a) * radius;
        const pz = z + Math.sin(a) * radius;
        ringPositions[s * 3] = px;
        ringPositions[s * 3 + 1] = (screenlessHeight(px, pz) ?? 0) + CURSOR_LIFT;
        ringPositions[s * 3 + 2] = pz;
      }
      ringGeo.getAttribute("position").needsUpdate = true;
      ringGeo.computeBoundingSphere();
    };

    const screenlessHeight = (x: number, z: number): number | null => {
      const field = editor.analysis()?.field;
      if (!field) return null;
      const gx = Math.round(x / field.cellSize);
      const gz = Math.round(z / field.cellSize);
      if (gx < 0 || gz < 0 || gx >= field.size || gz >= field.size) return 0;
      return field.data[gz * field.size + gx]!;
    };

    // ---- spawn markers ----
    // Vertical posts, so a start position is findable from any camera angle and
    // over any terrain. Rebuilt whenever the spawn list changes.
    const spawnGroup = new Group();
    view.scene.add(spawnGroup);
    const spawnMaterial = new LineBasicMaterial({ color: 0xffd24a });
    const selectedMaterial = new LineBasicMaterial({ color: 0xffffff, linewidth: 2 });

    const rebuildSpawnMarkers = (): void => {
      for (const child of [...spawnGroup.children]) {
        spawnGroup.remove(child);
        (child as Line).geometry.dispose();
      }
      const spawns = editor.analysis()?.spawns ?? [];
      const postHeight = Math.max(60, extent * 0.012);
      for (let s = 0; s < spawns.length; s++) {
        const spawn = spawns[s]!;
        const y = screenlessHeight(spawn.x, spawn.z) ?? 0;
        const geo = new BufferGeometry();
        geo.setAttribute(
          "position",
          new BufferAttribute(
            Float32Array.from([spawn.x, y, spawn.z, spawn.x, y + postHeight, spawn.z]),
            3,
          ),
        );
        const line = new Line(geo, editor.selectedSpawn() === s ? selectedMaterial : spawnMaterial);
        line.frustumCulled = false;
        spawnGroup.add(line);
      }
    };

    // ---- input ----
    const brushActive = () => {
      const t = editor.tool();
      return t === "height" || t === "biome" || t === "density";
    };

    let painting = false;
    let brushSoundAt = 0;

    const pick = (e: PointerEvent) => {
      const field = editor.analysis()?.field;
      if (!field) return null;
      return screenToGround(e.clientX, e.clientY, view.renderer.domElement, activeCamera(), field);
    };

    /** Index of the spawn nearest a world position, within a grab radius. */
    const nearestSpawn = (x: number, z: number): number | null => {
      const spawns = editor.analysis()?.spawns ?? [];
      // Scale the grab radius with the map so it feels the same at any footprint.
      const grab = extent * 0.03;
      let best: number | null = null;
      let bestDist = grab * grab;
      for (let s = 0; s < spawns.length; s++) {
        const dx = spawns[s]!.x - x;
        const dz = spawns[s]!.z - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDist) {
          bestDist = d2;
          best = s;
        }
      }
      return best;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;

      if (editor.tool() === "spawn") {
        const hit = pick(e);
        if (!hit) return;
        const near = nearestSpawn(hit.x, hit.z);
        // Click a spawn to grab it; click elsewhere to drop the grabbed one there.
        if (near !== null) editor.setSelectedSpawn(near);
        else {
          const selected = editor.selectedSpawn();
          if (selected !== null) editor.moveSpawn(selected, hit.x, hit.z);
        }
        return;
      }

      if (!brushActive()) return;
      const hit = pick(e);
      if (!hit) return;
      painting = true;
      // Suspend the camera so a drag sculpts instead of orbiting.
      activeControls().enabled = false;
      view.renderer.domElement.setPointerCapture(e.pointerId);
      editor.beginStroke(hit.x, hit.z);
      const rect = editor.strokeSample(hit.x, hit.z);
      if (rect) view.invalidateRegion(rect.minI, rect.minJ, rect.maxI, rect.maxJ);
    };

    const onPointerMove = (e: PointerEvent) => {
      const hit = pick(e);
      if (hit && brushActive()) {
        cursor.visible = true;
        placeCursor(hit.x, hit.z, editor.brushRadius());
      } else {
        cursor.visible = false;
      }
      if (!painting || !hit) return;
      const rect = editor.strokeSample(hit.x, hit.z);
      if (rect) {
        view.invalidateRegion(rect.minI, rect.minJ, rect.maxI, rect.maxJ);
        const now = performance.now();
        if (now - brushSoundAt > 140) {
          brushSoundAt = now;
          playBrush();
        }
      }
    };

    const endPaint = (e: PointerEvent) => {
      if (!painting) return;
      painting = false;
      activeControls().enabled = true;
      if (view.renderer.domElement.hasPointerCapture(e.pointerId)) {
        view.renderer.domElement.releasePointerCapture(e.pointerId);
      }
      const rect = editor.endStroke();
      if (rect) view.invalidateRegion(rect.minI, rect.minJ, rect.maxI, rect.maxJ);
    };

    const onLeave = () => {
      cursor.visible = false;
    };

    const onWheel = (e: WheelEvent) => {
      // Ctrl+wheel resizes the brush, the convention every paint tool uses.
      if (!e.ctrlKey || !brushActive()) return;
      e.preventDefault();
      editor.setBrushRadius(editor.brushRadius() * (e.deltaY > 0 ? 1.12 : 1 / 1.12));
    };

    const dom = view.renderer.domElement;
    dom.addEventListener("pointerdown", onPointerDown);
    dom.addEventListener("pointermove", onPointerMove);
    dom.addEventListener("pointerup", endPaint);
    dom.addEventListener("pointercancel", endPaint);
    dom.addEventListener("pointerleave", onLeave);
    dom.addEventListener("wheel", onWheel, { passive: false });

    // ---- reactive updates ----
    createEffect(() => {
      const next = editor.analysis();
      if (!next) return;
      view.setAnalysis(next, editor.params().seed, editor.params().hydrology.riverDensity);
      rebuildSpawnMarkers();
    });

    createEffect(() => {
      editor.selectedSpawn();
      rebuildSpawnMarkers();
    });

    // Markers would only clutter a data view.
    createEffect(() => {
      spawnGroup.visible = editor.overlay() === "terrain" || editor.tool() === "spawn";
    });

    createEffect(() => view.setOverlay(editor.overlay()));
    createEffect(() => view.setQuality(editor.quality(), autoTier));

    // Dev-only handle, the same bargain `__blicoMatch` strikes: the editor's scatter is streamed into
    // the scene and cannot be inspected from the outside, so a question like "did that reroll actually
    // move the trees" has no answer without one.
    if (import.meta.env.DEV) {
      (window as unknown as { __blicoEditor?: unknown }).__blicoEditor = { view, editor };
      onCleanup(() => delete (window as unknown as { __blicoEditor?: unknown }).__blicoEditor);
    }

    // ---- resize ----
    const resize = () => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w === 0 || h === 0) return;
      view.resize(w, h);
      perspective.aspect = w / h;
      perspective.updateProjectionMatrix();
      const half = extent * 0.55;
      const aspect = w / h;
      ortho.left = -half * aspect;
      ortho.right = half * aspect;
      ortho.top = half;
      ortho.bottom = -half;
      ortho.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    // ---- frame loop ----
    let raf = 0;
    let reportedPending = -1;
    const started = performance.now();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const controls = activeControls();
      controls.update();
      clampTarget(controls.target, extent);
      view.render(activeCamera(), controls.target, (performance.now() - started) / 1000);
      // Only on change: writing a signal every frame would invalidate the panel
      // sixty times a second for nothing.
      const pending = view.pendingChunks;
      if (pending !== reportedPending) {
        reportedPending = pending;
        editor.setPendingChunks(pending);
      }
    };
    raf = requestAnimationFrame(loop);

    onCleanup(() => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      dom.removeEventListener("pointerdown", onPointerDown);
      dom.removeEventListener("pointermove", onPointerMove);
      dom.removeEventListener("pointerup", endPaint);
      dom.removeEventListener("pointercancel", endPaint);
      dom.removeEventListener("pointerleave", onLeave);
      dom.removeEventListener("wheel", onWheel);
      orbit.dispose();
      pan.dispose();
      ringGeo.dispose();
      (cursor.material as LineBasicMaterial).dispose();
      for (const child of spawnGroup.children) (child as Line).geometry.dispose();
      spawnMaterial.dispose();
      selectedMaterial.dispose();
      view.dispose();
    });
  });

  return <div class="map-canvas" ref={host} />;
}
