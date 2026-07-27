import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { useNavigate } from "@solidjs/router";
import {
  BIOME_KEYS,
  BIOME_RANGES,
  EROSION_RANGES,
  HYDROLOGY_RANGES,
  MAP_SIZES,
  MAP_SIZE_KEYS,
  SHAPE_RANGES,
  SPAWN_RANGES,
  type MapSizeKey,
  type Range,
} from "@blico/shared";
import { useI18n } from "../i18n";
import { editor, TOOLS, type Tool } from "../editor/state";
import { MapCanvas } from "../editor/MapCanvas";
import { HEIGHT_BRUSH_MODES, PAINTABLE } from "../editor/brushes";
import { OVERLAY_MODES } from "../render/terrain/overlays";
import { DENSITY_TARGETS } from "../render/scatter/catalogue";
import { QUALITY_TIERS } from "../render/core/quality";
import {
  bake,
  downloadRecipe,
  fromJson,
  loadAutosave,
  saveAutosave,
  type BakeInfo,
} from "../editor/storage";
import { putBake } from "../game/bakeStore";
import { rememberMap } from "../game/mapLibrary";
import { playDone, playError } from "../audio/sound";

/**
 * The map creator.
 *
 * A generator panel, three brush sets, a spawn tool and the analysis overlays.
 * The overlays are not decoration: erosion strength, river density and the biome
 * thresholds cannot be tuned from the 3-D view alone — you cannot see why a river
 * formed where it did, or that a plausible valley is too steep to walk.
 */
export function MapEditor() {
  const { t, n, pct } = useI18n();
  const navigate = useNavigate();
  const [bakeInfo, setBakeInfo] = createSignal<BakeInfo | null>(null);
  const [baking, setBaking] = createSignal(false);
  let fileInput!: HTMLInputElement;

  onMount(() => {
    const saved = loadAutosave();
    if (saved) {
      editor.setMapName(saved.name);
      editor.setParams(saved.params);
      editor.adoptOverrides(saved.overrides, saved.spawns);
    }
    void editor.generate();

    // Autosave on a timer rather than on every change: a recipe is small, but
    // serializing the override chunks on each slider tick would be wasteful.
    const timer = window.setInterval(() => {
      if (editor.status() !== "ready") return;
      saveAutosave({
        id: "autosave",
        name: editor.mapName(),
        params: editor.params(),
        overrides: editor.overrides,
        spawns: editor.authorSpawns(),
      });
    }, 5000);

    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) editor.redo();
        else editor.undo();
      }
      if (ctrl && e.key.toLowerCase() === "y") {
        e.preventDefault();
        editor.redo();
      }
    };
    window.addEventListener("keydown", onKey);

    onCleanup(() => {
      window.clearInterval(timer);
      window.removeEventListener("keydown", onKey);
      editor.dispose();
    });
  });

  const busy = () => editor.status() === "generating" || editor.status() === "analysing";

  const slider = (
    label: string,
    range: Range,
    value: () => number,
    onChange: (v: number) => void,
    format?: (v: number) => string,
  ) => (
    <label class="ed-field">
      <span class="ed-field-label">
        {label}
        <em>{format ? format(value()) : n(value(), 2)}</em>
      </span>
      <input
        type="range"
        min={range.min}
        max={range.max}
        step={range.step}
        value={value()}
        disabled={busy()}
        onInput={(e) => onChange(Number(e.currentTarget.value))}
      />
    </label>
  );

  const metres = (v: number) => `${n(v, 0)} m`;

  const doBake = async () => {
    const current = editor.analysis();
    if (!current) return;
    setBaking(true);
    try {
      const info = await bake(current.field, editor.params(), current.spawns, editor.overrides);
      setBakeInfo(info);
      // Baking is what makes a map hostable, so the bytes go into the cache and the name into the
      // library here. Keeping the buffer was already deliberate (`BakeInfo.buffer`); this is the
      // caller that uses it.
      await putBake(info.hash, info.buffer);
      rememberMap({
        bakeHash: info.hash,
        name: editor.mapName(),
        size: MAP_SIZES[editor.params().sizeKey].size,
        bytes: info.bytes,
      });
      playDone();
    } catch {
      playError();
    } finally {
      setBaking(false);
    }
  };

  const loadFile = async (file: File) => {
    try {
      const doc = fromJson(await file.text());
      editor.setMapName(doc.name);
      editor.setParams(doc.params);
      editor.adoptOverrides(doc.overrides, doc.spawns);
      await editor.generate();
      playDone();
    } catch {
      playError();
    }
  };

  return (
    <main class="editor">
      <aside class="ed-panel">
        <header class="ed-header">
          <button type="button" class="ed-back" onClick={() => navigate("/")}>
            ‹ {t("common.back")}
          </button>
          <input
            class="ed-name selectable"
            type="text"
            value={editor.mapName()}
            onInput={(e) => editor.setMapName(e.currentTarget.value)}
            aria-label={t("editor.mapName")}
          />
        </header>

        <Show when={editor.error()}>
          <p class="ed-error selectable">{editor.error()}</p>
        </Show>

        {/* ---- generator ---- */}
        <section class="ed-section">
          <h2>{t("editor.generator")}</h2>

          <div class="ed-row">
            <For each={MAP_SIZE_KEYS}>
              {(key: MapSizeKey) => (
                <button
                  type="button"
                  class={`ed-chip${editor.params().sizeKey === key ? " active" : ""}`}
                  disabled={busy()}
                  onClick={() => {
                    editor.setSizeKey(key);
                    void editor.generate();
                  }}
                >
                  {n(MAP_SIZES[key].extent / 1000, 0)} km
                </button>
              )}
            </For>
          </div>

          <div class="ed-row">
            <label class="ed-seed">
              <span>{t("editor.seed")}</span>
              <input
                class="selectable"
                type="number"
                min="0"
                value={editor.params().seed}
                disabled={busy()}
                onChange={(e) => editor.setSeed(Number(e.currentTarget.value))}
              />
            </label>
            <button
              type="button"
              class="ed-primary"
              disabled={busy()}
              onClick={() => editor.reroll()}
            >
              {t("editor.reroll")}
            </button>
          </div>

          <button
            type="button"
            class="ed-primary wide"
            disabled={busy()}
            onClick={() => void editor.generate()}
          >
            {t("editor.generate")}
          </button>

          <h3>{t("editor.shape")}</h3>
          {slider(
            t("editor.waterLine"),
            SHAPE_RANGES.waterLine,
            () => editor.params().shape.waterLine,
            (v) => editor.patchParams("shape", { waterLine: v }),
          )}
          {slider(
            t("editor.continentScale"),
            SHAPE_RANGES.continentScale,
            () => editor.params().shape.continentScale,
            (v) => editor.patchParams("shape", { continentScale: v }),
          )}
          {slider(
            t("editor.mountainous"),
            SHAPE_RANGES.mountainous,
            () => editor.params().shape.mountainous,
            (v) => editor.patchParams("shape", { mountainous: v }),
          )}
          {slider(
            t("editor.reliefHeight"),
            SHAPE_RANGES.reliefHeight,
            () => editor.params().shape.reliefHeight,
            (v) => editor.patchParams("shape", { reliefHeight: v }),
            metres,
          )}
          {slider(
            t("editor.roughness"),
            SHAPE_RANGES.roughness,
            () => editor.params().shape.roughness,
            (v) => editor.patchParams("shape", { roughness: v }),
          )}
          {slider(
            t("editor.warp"),
            SHAPE_RANGES.warp,
            () => editor.params().shape.warp,
            (v) => editor.patchParams("shape", { warp: v }),
          )}
          {slider(
            t("editor.borderFalloff"),
            SHAPE_RANGES.borderFalloff,
            () => editor.params().shape.borderFalloff,
            (v) => editor.patchParams("shape", { borderFalloff: v }),
          )}

          <h3>{t("editor.erosion")}</h3>
          <label class="ed-toggle">
            <input
              type="checkbox"
              checked={editor.params().erosion.enabled}
              disabled={busy()}
              onChange={(e) => editor.patchParams("erosion", { enabled: e.currentTarget.checked })}
            />
            <span>{t("editor.erosionEnabled")}</span>
          </label>
          {slider(
            t("editor.erosionIntensity"),
            EROSION_RANGES.intensity,
            () => editor.params().erosion.intensity,
            (v) => editor.patchParams("erosion", { intensity: v }),
          )}
          {slider(
            t("editor.erosionRadius"),
            EROSION_RANGES.radius,
            () => editor.params().erosion.radius,
            (v) => editor.patchParams("erosion", { radius: v }),
            (v) => n(v, 0),
          )}

          <h3>{t("editor.hydrology")}</h3>
          {slider(
            t("editor.riverDensity"),
            HYDROLOGY_RANGES.riverDensity,
            () => editor.params().hydrology.riverDensity,
            (v) => editor.patchParams("hydrology", { riverDensity: v }),
          )}
          {slider(
            t("editor.moistureReach"),
            HYDROLOGY_RANGES.moistureReach,
            () => editor.params().hydrology.moistureReach,
            (v) => editor.patchParams("hydrology", { moistureReach: v }),
            metres,
          )}
          {slider(
            t("editor.marshChance"),
            HYDROLOGY_RANGES.marshChance,
            () => editor.params().hydrology.marshChance,
            (v) => editor.patchParams("hydrology", { marshChance: v }),
            (v) => pct(v),
          )}

          <h3>{t("editor.biomes")}</h3>
          {slider(
            t("editor.forestMoisture"),
            BIOME_RANGES.forestMoisture,
            () => editor.params().biome.forestMoisture,
            (v) => editor.patchParams("biome", { forestMoisture: v }),
          )}
          {slider(
            t("editor.desertMoisture"),
            BIOME_RANGES.desertMoisture,
            () => editor.params().biome.desertMoisture,
            (v) => editor.patchParams("biome", { desertMoisture: v }),
          )}
          {slider(
            t("editor.snowLine"),
            BIOME_RANGES.snowLine,
            () => editor.params().biome.snowLine,
            (v) => editor.patchParams("biome", { snowLine: v }),
            metres,
          )}
          {slider(
            t("editor.vegetationDensity"),
            BIOME_RANGES.vegetationDensity,
            () => editor.params().biome.vegetationDensity,
            (v) => editor.patchParams("biome", { vegetationDensity: v }),
          )}

          <h3>{t("editor.spawnSection")}</h3>
          {slider(
            t("editor.playerCount"),
            SPAWN_RANGES.playerCount,
            () => editor.params().spawn.playerCount,
            (v) => {
              editor.patchParams("spawn", { playerCount: Math.round(v) });
              editor.resetSpawns();
            },
            (v) => n(v, 0),
          )}
          {slider(
            t("editor.minSeparation"),
            SPAWN_RANGES.minSeparation,
            () => editor.params().spawn.minSeparation,
            (v) => {
              editor.patchParams("spawn", { minSeparation: v });
              editor.resetSpawns();
            },
            metres,
          )}
          <button
            type="button"
            class="ed-ghost wide"
            disabled={busy()}
            onClick={() => editor.resetSpawns()}
          >
            {t("editor.respawn")}
          </button>
        </section>

        {/* ---- tools ---- */}
        <section class="ed-section">
          <h2>{t("editor.tools")}</h2>
          <div class="ed-row wrap">
            <For each={TOOLS}>
              {(item: Tool) => (
                <button
                  type="button"
                  class={`ed-chip${editor.tool() === item ? " active" : ""}`}
                  onClick={() => editor.setTool(item)}
                >
                  {t(`editor.tool.${item}`)}
                </button>
              )}
            </For>
          </div>

          <Show when={editor.tool() !== "look" && editor.tool() !== "spawn"}>
            {slider(
              t("editor.brushRadius"),
              { min: 16, max: 1200, step: 4 },
              () => editor.brushRadius(),
              (v) => editor.setBrushRadius(v),
              metres,
            )}
            <p class="ed-hint">{t("editor.brushHint")}</p>
          </Show>

          <Show when={editor.tool() === "height"}>
            <div class="ed-row wrap">
              <For each={HEIGHT_BRUSH_MODES}>
                {(mode) => (
                  <button
                    type="button"
                    class={`ed-chip${editor.heightMode() === mode ? " active" : ""}`}
                    onClick={() => editor.setHeightMode(mode)}
                  >
                    {t(`editor.height.${mode}`)}
                  </button>
                )}
              </For>
            </div>
            {slider(
              t("editor.brushStrength"),
              { min: 1, max: 200, step: 1 },
              () => editor.brushStrength(),
              (v) => editor.setBrushStrength(v),
              (v) => n(v, 0),
            )}
          </Show>

          <Show when={editor.tool() === "biome"}>
            <div class="ed-row wrap">
              <For each={PAINTABLE}>
                {(b) => (
                  <button
                    type="button"
                    class={`ed-chip${editor.paintBiome() === b ? " active" : ""}`}
                    onClick={() => editor.setPaintBiome(b)}
                  >
                    {t(`editor.biome.${BIOME_KEYS[b]}`)}
                  </button>
                )}
              </For>
            </div>
          </Show>

          <Show when={editor.tool() === "density"}>
            <div class="ed-row wrap">
              <For each={DENSITY_TARGETS}>
                {(kind) => (
                  <button
                    type="button"
                    class={`ed-chip${editor.densityTarget() === kind ? " active" : ""}`}
                    onClick={() => editor.setDensityTarget(kind)}
                  >
                    {t(`editor.density.${kind}`)}
                  </button>
                )}
              </For>
            </div>
            {slider(
              t("editor.paintDensity"),
              { min: 0, max: 255, step: 5 },
              () => editor.paintDensity(),
              (v) => editor.setPaintDensity(v),
              (v) => pct(v / 255),
            )}
          </Show>

          <div class="ed-row">
            <button
              type="button"
              class="ed-ghost"
              disabled={editor.undoDepth() === 0}
              onClick={() => editor.undo()}
            >
              {t("editor.undo")}
            </button>
            <button
              type="button"
              class="ed-ghost"
              disabled={editor.redoDepth() === 0}
              onClick={() => editor.redo()}
            >
              {t("editor.redo")}
            </button>
            <button
              type="button"
              class="ed-ghost"
              disabled={!editor.hasEdits()}
              onClick={() => editor.clearEdits()}
            >
              {t("editor.clearEdits")}
            </button>
          </div>
        </section>

        {/* ---- view ---- */}
        <section class="ed-section">
          <h2>{t("editor.view")}</h2>
          <div class="ed-row wrap">
            <For each={OVERLAY_MODES}>
              {(mode) => (
                <button
                  type="button"
                  class={`ed-chip${editor.overlay() === mode ? " active" : ""}`}
                  onClick={() => editor.setOverlay(mode)}
                >
                  {t(`editor.overlay.${mode}`)}
                </button>
              )}
            </For>
          </div>
          <label class="ed-toggle">
            <input
              type="checkbox"
              checked={editor.topDown()}
              onChange={(e) => editor.setTopDown(e.currentTarget.checked)}
            />
            <span>{t("editor.topDown")}</span>
          </label>
          <div class="ed-row wrap">
            <For each={QUALITY_TIERS}>
              {(tier) => (
                <button
                  type="button"
                  class={`ed-chip${editor.quality() === tier ? " active" : ""}`}
                  onClick={() => editor.setQuality(tier)}
                >
                  {t(`editor.quality.${tier}`)}
                </button>
              )}
            </For>
          </div>
        </section>

        {/* ---- readout ---- */}
        <section class="ed-section">
          <h2>{t("editor.report")}</h2>
          <Show when={editor.analysis()} fallback={<p class="ed-hint">{t("editor.noMap")}</p>}>
            {(a) => (
              <dl class="ed-stats">
                <div>
                  <dt>{t("editor.statRivers")}</dt>
                  <dd>{t("editor.rivers", { count: a().hydrology.rivers.length })}</dd>
                </div>
                <div>
                  <dt>{t("editor.statLakes")}</dt>
                  <dd>{t("editor.lakes", { count: a().hydrology.lakes.length })}</dd>
                </div>
                <div>
                  <dt>{t("editor.statWalkable")}</dt>
                  <dd>{pct(a().nav.walkableFraction)}</dd>
                </div>
                <div>
                  <dt>{t("editor.statPeak")}</dt>
                  <dd>{metres(a().maxHeight)}</dd>
                </div>
                <div>
                  <dt>{t("editor.statSpawns")}</dt>
                  <dd>
                    {t("editor.spawns", { count: a().spawns.length })}
                    {a().spawnAnalysis.separationUsed > 0
                      ? ` · ${metres(a().spawnAnalysis.separationUsed)}`
                      : ""}
                  </dd>
                </div>
                <Show when={a().spawnAnalysis.separationUsed < editor.params().spawn.minSeparation}>
                  <p class="ed-warn">
                    {t("editor.separationRelaxed", {
                      used: n(a().spawnAnalysis.separationUsed, 0),
                      wanted: n(editor.params().spawn.minSeparation, 0),
                    })}
                  </p>
                </Show>
                <Show when={editor.pendingChunks() > 0}>
                  <div>
                    <dt>{t("editor.statRebuilding")}</dt>
                    <dd>{n(editor.pendingChunks(), 0)}</dd>
                  </div>
                </Show>
                <Show when={editor.stats()}>
                  {(s) => (
                    <div>
                      <dt>{t("editor.statTime")}</dt>
                      <dd>{`${n(s().elapsedMs, 0)} ms · ${n(s().droplets, 0)} ${t("editor.droplets")}`}</dd>
                    </div>
                  )}
                </Show>
                <Show when={a().spawns.length > 0}>
                  <div class="ed-spawn-list">
                    <For each={a().spawns}>
                      {(spawn, index) => (
                        <button
                          type="button"
                          class={`ed-spawn${editor.selectedSpawn() === index() ? " active" : ""}`}
                          onClick={() => editor.setSelectedSpawn(index())}
                        >
                          <strong>#{index() + 1}</strong>
                          <span>{pct(spawn.score.total)}</span>
                          <em>
                            {t("editor.spawnDetail", {
                              buildable: n(spawn.score.buildable * 100, 0),
                              forest: n(spawn.score.forest * 100, 0),
                              rock: n(spawn.score.rock * 100, 0),
                              water: n(spawn.score.water * 100, 0),
                            })}
                          </em>
                        </button>
                      )}
                    </For>
                  </div>
                </Show>
              </dl>
            )}
          </Show>
        </section>

        {/* ---- files ---- */}
        <section class="ed-section">
          <h2>{t("editor.files")}</h2>
          <div class="ed-row wrap">
            <button
              type="button"
              class="ed-ghost"
              onClick={() =>
                downloadRecipe({
                  id: "export",
                  name: editor.mapName(),
                  params: editor.params(),
                  overrides: editor.overrides,
                  spawns: editor.authorSpawns(),
                })
              }
            >
              {t("editor.save")}
            </button>
            <button type="button" class="ed-ghost" onClick={() => fileInput.click()}>
              {t("editor.load")}
            </button>
            <button
              type="button"
              class="ed-ghost"
              disabled={baking() || !editor.analysis()}
              onClick={() => void doBake()}
            >
              {t("editor.bake")}
            </button>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void loadFile(file);
            }}
          />
          <Show when={bakeInfo()}>
            {(info) => (
              <p class="ed-bake">
                <span class="ed-hash selectable">{info().hash}</span>
                <span class="ed-hint">{`${n(info().bytes / 1024, 0)} KiB`}</span>
              </p>
            )}
          </Show>
        </section>
      </aside>

      <div class="ed-viewport">
        <Show when={editor.analysis()}>
          <MapCanvas />
        </Show>
        <Show when={busy()}>
          <div class="ed-progress">
            <span>
              {editor.progress()
                ? t(`editor.stage.${editor.progress()!.stage}`)
                : t("editor.working")}
            </span>
            <div class="ed-bar">
              <div style={{ width: `${(editor.progress()?.overall ?? 0) * 100}%` }} />
            </div>
          </div>
        </Show>
      </div>
    </main>
  );
}
