import { createSignal } from "solid-js";
import {
  Biome,
  MAP_SIZES,
  StrokeRecorder,
  cloneGeneratorParams,
  createOverrides,
  defaultGeneratorParams,
  isOverridesEmpty,
  pruneOverrides,
  restoreSnapshot,
  sampleHeight,
  type BiomeId,
  type ChunkSnapshot,
  type GeneratorParams,
  type MapSizeKey,
  type Overrides,
  type Spawn,
} from "@blico/shared";
import type { OverlayMode } from "../render/terrain/overlays";
import type { QualityTier } from "../render/core/quality";
import type { ViewAnalysis } from "../render/types";
import {
  applyBiomeBrush,
  applyDensityBrush,
  applyHeightBrush,
  recoverBase,
  unionRect,
  type DirtyRect,
  type HeightBrushMode,
} from "./brushes";
import { GenerationClient, type GenerationStats, type Progress } from "./generationClient";

/**
 * Editor state as module-level Solid signals, following the pattern the
 * predecessor's editor used — it kept the state completely renderer-agnostic,
 * which is what made replacing its whole renderer a bounded change.
 *
 * The override set and the base elevation are deliberately NOT signals: they are
 * large mutable buffers, and copying them to satisfy reactivity would defeat the
 * point. A `revision` counter announces that they changed.
 */

export type Tool = "look" | "height" | "biome" | "density" | "spawn";
export const TOOLS: Tool[] = ["look", "height", "biome", "density", "spawn"];

export type DensityTarget = "treeDensity" | "rockDensity";

export type Status = "empty" | "generating" | "analysing" | "ready" | "failed";

const client = new GenerationClient();

/* --------------------------------------------------------------------- signals */

const [params, setParamsSignal] = createSignal<GeneratorParams>(defaultGeneratorParams(1));
const [mapName, setMapName] = createSignal("Untitled");
const [analysis, setAnalysis] = createSignal<ViewAnalysis | null>(null);
const [status, setStatus] = createSignal<Status>("empty");
const [progress, setProgress] = createSignal<Progress | null>(null);
const [stats, setStats] = createSignal<GenerationStats | null>(null);
const [error, setError] = createSignal<string | null>(null);
const [revision, setRevision] = createSignal(0);

const [overlay, setOverlay] = createSignal<OverlayMode>("terrain");
const [topDown, setTopDown] = createSignal(false);
const [quality, setQualitySignal] = createSignal<QualityTier>("auto");
const [tool, setToolSignal] = createSignal<Tool>("look");
const [heightMode, setHeightMode] = createSignal<HeightBrushMode>("raise");
const [brushRadius, setBrushRadiusSignal] = createSignal(120);
const [brushStrength, setBrushStrengthSignal] = createSignal(30);
const [paintBiome, setPaintBiome] = createSignal<BiomeId>(Biome.Forest);
const [densityTarget, setDensityTarget] = createSignal<DensityTarget>("treeDensity");
const [paintDensity, setPaintDensitySignal] = createSignal(200);
const [selectedSpawn, setSelectedSpawn] = createSignal<number | null>(null);
const [authorSpawns, setAuthorSpawns] = createSignal<{ x: number; z: number }[]>([]);
const [undoDepth, setUndoDepth] = createSignal(0);
const [redoDepth, setRedoDepth] = createSignal(0);
/** Terrain chunks still awaiting a rebuild — shown so the author can see progress. */
const [pendingChunks, setPendingChunks] = createSignal(0);

/* ------------------------------------------------------- non-reactive buffers */

let overrides: Overrides = createOverrides(MAP_SIZES.medium.size);
/** Pre-override (eroded) elevation, so brushes can write exact values. */
let baseHeight: Float32Array | null = null;

const undoStack: ChunkSnapshot[][] = [];
const redoStack: ChunkSnapshot[][] = [];
const UNDO_LIMIT = 60;

/** Set while a drag is in progress. */
let stroke: { recorder: StrokeRecorder; dirty: DirtyRect; flattenAnchor: number } | null = null;
let lastSampleTime = 0;

/* --------------------------------------------------------------------- helpers */

function clampRadius(v: number): number {
  return Math.max(16, Math.min(1200, v));
}

/** Re-derive in the worker after a stroke or a spawn move, if one is not running. */
async function reanalyse(): Promise<void> {
  if (client.busy) return;
  const current = analysis();
  if (!current) return;
  setStatus("analysing");
  setError(null);
  try {
    const result = await client.analyse(params(), overrides, authorSpawns(), setProgress);
    baseHeight = recoverBase(result.analysis.field, overrides);
    setAnalysis(result.analysis);
    setStats(result.stats);
    setStatus("ready");
  } catch (e) {
    setError(e instanceof Error ? e.message : String(e));
    setStatus("ready"); // the previous analysis is still valid and on screen
  } finally {
    setProgress(null);
  }
}

let reanalyseTimer: number | null = null;

/**
 * Debounce the worker round trip.
 *
 * Sculpting already updates the live field and the touched chunks immediately, so
 * the re-derivation only needs to land once the user pauses — running it per
 * stroke sample would queue up work nobody sees.
 */
function scheduleReanalyse(delayMs = 350): void {
  if (reanalyseTimer !== null) window.clearTimeout(reanalyseTimer);
  // Deliberately UNtracked: this is an imperative action fired by user input, not
  // a derivation. Tracking it would re-run the worker on every unrelated signal
  // the read happens to touch.
  // eslint-disable-next-line solid/reactivity
  reanalyseTimer = window.setTimeout(() => {
    reanalyseTimer = null;
    void reanalyse();
  }, delayMs);
}

function pushUndo(snapshot: ChunkSnapshot[]): void {
  if (snapshot.length === 0) return;
  undoStack.push(snapshot);
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  redoStack.length = 0;
  setUndoDepth(undoStack.length);
  setRedoDepth(0);
}

/* ---------------------------------------------------------------------- actions */

export const editor = {
  // accessors
  params,
  mapName,
  analysis,
  status,
  progress,
  stats,
  error,
  revision,
  overlay,
  topDown,
  setTopDown,
  quality,
  tool,
  heightMode,
  brushRadius,
  brushStrength,
  paintBiome,
  densityTarget,
  paintDensity,
  selectedSpawn,
  authorSpawns,
  undoDepth,
  redoDepth,
  pendingChunks,
  setPendingChunks,

  setMapName,
  setOverlay,
  setHeightMode,
  setPaintBiome,
  setDensityTarget,
  setSelectedSpawn,
  setBrushRadius: (v: number) => setBrushRadiusSignal(clampRadius(v)),
  setBrushStrength: (v: number) => setBrushStrengthSignal(Math.max(1, Math.min(200, v))),
  setPaintDensity: (v: number) => setPaintDensitySignal(Math.max(0, Math.min(255, Math.round(v)))),
  setQuality: (q: QualityTier) => setQualitySignal(q),

  setTool(next: Tool) {
    setToolSignal(next);
    if (next !== "spawn") setSelectedSpawn(null);
  },

  /** The live override set. Not reactive; watch `revision` instead. */
  get overrides(): Overrides {
    return overrides;
  },

  /**
   * Whether anything has been painted. Reads `revision` first so Solid tracks it:
   * the override set is a mutable buffer rather than a signal, so a plain getter
   * would never re-evaluate.
   */
  hasEdits: (): boolean => {
    revision();
    return !isOverridesEmpty(overrides);
  },

  /** Replace the whole parameter set (used by the panel and by loading a recipe). */
  setParams(next: GeneratorParams) {
    setParamsSignal(cloneGeneratorParams(next));
  },

  /** Update one parameter group in place, e.g. `patchParams("shape", { warp: 0.5 })`. */
  patchParams<K extends keyof GeneratorParams>(group: K, patch: Partial<GeneratorParams[K]>) {
    const current = cloneGeneratorParams(params());
    current[group] = { ...(current[group] as object), ...(patch as object) } as GeneratorParams[K];
    setParamsSignal(current);
  },

  setSizeKey(sizeKey: MapSizeKey) {
    const current = cloneGeneratorParams(params());
    if (current.sizeKey === sizeKey) return;
    // A different footprint means a different raster, so the overrides — which are
    // indexed against the old one — cannot carry over.
    current.sizeKey = sizeKey;
    setParamsSignal(current);
    overrides = createOverrides(MAP_SIZES[sizeKey].size);
    undoStack.length = 0;
    redoStack.length = 0;
    setUndoDepth(0);
    setRedoDepth(0);
    setAuthorSpawns([]);
  },

  setSeed(seed: number) {
    const current = cloneGeneratorParams(params());
    current.seed = seed >>> 0;
    setParamsSignal(current);
  },

  /** New random seed. Sculpting is kept: the deltas sit on top of the new base. */
  reroll() {
    this.setSeed(Math.floor(Math.random() * 0xffffffff));
    void this.generate();
  },

  async generate(): Promise<void> {
    if (client.busy) return;
    const p = params();
    if (overrides.size !== MAP_SIZES[p.sizeKey].size) {
      overrides = createOverrides(MAP_SIZES[p.sizeKey].size);
    }
    setStatus("generating");
    setError(null);
    try {
      const result = await client.generate(p, overrides, authorSpawns(), setProgress);
      baseHeight = recoverBase(result.analysis.field, overrides);
      setAnalysis(result.analysis);
      setStats(result.stats);
      // The generator's proposal becomes the author's, so re-analysing after a
      // stroke does not silently shuffle the spawns.
      if (authorSpawns().length === 0) {
        setAuthorSpawns(result.analysis.spawns.map((s) => ({ x: s.x, z: s.z })));
      }
      setStatus("ready");
      setRevision((r) => r + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("failed");
    } finally {
      setProgress(null);
    }
  },

  /** Discard the generator's spawn proposal and ask for a fresh one. */
  resetSpawns() {
    setAuthorSpawns([]);
    scheduleReanalyse(0);
  },

  /* ------------------------------------------------------------------ strokes */

  beginStroke(worldX: number, worldZ: number) {
    const current = analysis();
    if (!current) return;
    stroke = {
      recorder: new StrokeRecorder(overrides),
      dirty: { minI: 0, minJ: 0, maxI: -1, maxJ: -1 },
      flattenAnchor: sampleHeight(current.field, worldX, worldZ),
    };
    lastSampleTime = performance.now();
  },

  /**
   * Add a sample to the active stroke. Returns the vertex rectangle changed, so the
   * caller can rebuild exactly the chunks affected.
   */
  strokeSample(worldX: number, worldZ: number): DirtyRect | null {
    const current = analysis();
    if (!stroke || !current || !baseHeight) return null;
    const now = performance.now();
    // Cap dt so a stalled frame cannot land one enormous brush impulse.
    const dt = Math.min(0.05, Math.max(0.001, (now - lastSampleTime) / 1000));
    lastSampleTime = now;

    const radius = brushRadius();
    let rect: DirtyRect | null = null;

    switch (tool()) {
      case "height":
        rect = applyHeightBrush(
          current.field,
          baseHeight,
          overrides,
          stroke.recorder,
          {
            mode: heightMode(),
            x: worldX,
            z: worldZ,
            radius,
            strength: brushStrength(),
            dt,
          },
          stroke.flattenAnchor,
        );
        break;
      case "biome":
        rect = applyBiomeBrush(current.field, overrides, stroke.recorder, {
          x: worldX,
          z: worldZ,
          radius,
          biome: paintBiome(),
        });
        break;
      case "density":
        rect = applyDensityBrush(
          current.field,
          overrides,
          stroke.recorder,
          {
            x: worldX,
            z: worldZ,
            radius,
            kind: densityTarget(),
            density: paintDensity(),
            strength: 0.5,
          },
          current.biomeField[densityTarget()],
        );
        break;
      default:
        return null;
    }

    if (rect) stroke.dirty = unionRect(stroke.dirty, rect);
    return rect;
  },

  /** Finish the stroke: record it for undo and queue the re-derivation. */
  endStroke(): DirtyRect | null {
    if (!stroke) return null;
    const dirty = stroke.dirty;
    pushUndo(stroke.recorder.commit());
    stroke = null;
    pruneOverrides(overrides);
    setRevision((r) => r + 1);
    scheduleReanalyse();
    return dirty;
  },

  get strokeActive(): boolean {
    return stroke !== null;
  },

  /* --------------------------------------------------------------- undo / redo */

  undo() {
    const snapshot = undoStack.pop();
    if (!snapshot) return;
    redoStack.push(restoreSnapshot(overrides, snapshot));
    setUndoDepth(undoStack.length);
    setRedoDepth(redoStack.length);
    setRevision((r) => r + 1);
    scheduleReanalyse(0);
  },

  redo() {
    const snapshot = redoStack.pop();
    if (!snapshot) return;
    undoStack.push(restoreSnapshot(overrides, snapshot));
    setUndoDepth(undoStack.length);
    setRedoDepth(redoStack.length);
    setRevision((r) => r + 1);
    scheduleReanalyse(0);
  },

  clearEdits() {
    overrides = createOverrides(overrides.size);
    undoStack.length = 0;
    redoStack.length = 0;
    setUndoDepth(0);
    setRedoDepth(0);
    setRevision((r) => r + 1);
    scheduleReanalyse(0);
  },

  /* ------------------------------------------------------------------- spawns */

  moveSpawn(index: number, x: number, z: number) {
    const list = [...authorSpawns()];
    if (index < 0 || index >= list.length) return;
    list[index] = { x, z };
    setAuthorSpawns(list);
    scheduleReanalyse(200);
  },

  /** Replace the whole override set (used when loading a recipe). */
  adoptOverrides(next: Overrides, spawns: { x: number; z: number }[]) {
    overrides = next;
    undoStack.length = 0;
    redoStack.length = 0;
    setUndoDepth(0);
    setRedoDepth(0);
    setAuthorSpawns(spawns);
    setRevision((r) => r + 1);
  },

  spawnsWithScores(): Spawn[] {
    return analysis()?.spawns ?? [];
  },

  dispose() {
    if (reanalyseTimer !== null) window.clearTimeout(reanalyseTimer);
    client.dispose();
  },
};
