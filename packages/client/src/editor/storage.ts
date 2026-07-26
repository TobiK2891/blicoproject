import {
  MAP_SIZES,
  RECIPE_FORMAT_VERSION,
  createBake,
  createOverrides,
  deserializeOverrides,
  encodeBake,
  hashBakeBuffer,
  parseRecipe,
  serializeOverrides,
  type GeneratorParams,
  type Heightfield,
  type Overrides,
  type Spawn,
} from "@blico/shared";

/**
 * Saving, loading and baking.
 *
 * A recipe is the authoring document — seed, parameters, sparse overrides and
 * spawns, a few kilobytes, rerollable. The bake is the play artifact: the
 * quantized heightfield plus what is needed to re-derive everything else,
 * identified by the SHA-256 of its canonical bytes (ADR 0005).
 */

const AUTOSAVE_KEY = "blico-editor-autosave";

export interface RecipeDocument {
  id: string;
  name: string;
  params: GeneratorParams;
  overrides: Overrides;
  spawns: { x: number; z: number }[];
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `map-${Math.floor(Math.random() * 1e9).toString(36)}`;
  }
}

function toJson(doc: RecipeDocument): string {
  return JSON.stringify(
    {
      formatVersion: RECIPE_FORMAT_VERSION,
      id: doc.id,
      name: doc.name,
      params: doc.params,
      overrides: serializeOverrides(doc.overrides),
      spawns: doc.spawns.map((s) => ({ x: s.x, z: s.z })),
      // `shared` never reads the clock, so the timestamp is stamped here.
      savedAt: Date.now(),
    },
    null,
    2,
  );
}

/** Parse and validate an untrusted recipe. Throws with a readable path on bad input. */
export function fromJson(text: string): RecipeDocument {
  const raw = JSON.parse(text) as { params?: { sizeKey?: string } };
  // The override arrays are indexed against a specific raster, so the size has to
  // be known before they can be deserialized.
  const sizeKey = raw.params?.sizeKey;
  const size =
    sizeKey === "small" || sizeKey === "medium" || sizeKey === "large"
      ? MAP_SIZES[sizeKey].size
      : MAP_SIZES.medium.size;
  const recipe = parseRecipe(raw, size);
  return {
    id: recipe.id,
    name: recipe.name,
    params: recipe.params,
    overrides: recipe.overrides,
    spawns: recipe.spawns,
  };
}

export function newRecipe(params: GeneratorParams, name = "Untitled"): RecipeDocument {
  return {
    id: newId(),
    name,
    params,
    overrides: createOverrides(MAP_SIZES[params.sizeKey].size),
    spawns: [],
  };
}

/** Trigger a browser download of the recipe as a `.blico.json` file. */
export function downloadRecipe(doc: RecipeDocument): void {
  const blob = new Blob([toJson(doc)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const safe = doc.name.replace(/[^\w.-]+/g, "-").toLowerCase() || "map";
  a.download = `${safe}.blico.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/* ------------------------------------------------------------------- autosave */

export function saveAutosave(doc: RecipeDocument): void {
  try {
    localStorage.setItem(AUTOSAVE_KEY, toJson(doc));
  } catch {
    // Quota or privacy mode: autosave is a convenience, never a requirement.
  }
}

export function loadAutosave(): RecipeDocument | null {
  try {
    const text = localStorage.getItem(AUTOSAVE_KEY);
    if (!text) return null;
    return fromJson(text);
  } catch {
    // A recipe from an incompatible format version is dropped rather than
    // half-loaded; the editor then simply starts fresh.
    return null;
  }
}

export function clearAutosave(): void {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    /* ignore */
  }
}

/* ----------------------------------------------------------------------- bake */

export interface BakeInfo {
  hash: string;
  bytes: number;
  /**
   * The canonical bytes themselves.
   *
   * Returned rather than discarded because the bake IS the play artifact: a match
   * is started from these bytes, not from the recipe. Re-generating from a recipe
   * would not do — ADR 0004 only promises the generator is deterministic where that
   * is free, i.e. on one engine, so a recipe cannot stand in for the bytes across
   * two machines. Whoever intends to play a map has to keep them.
   */
  buffer: ArrayBuffer;
}

/**
 * Bake the current map and return its identity plus its bytes.
 *
 * This is the artifact a match references (`MapRef.bakeHash`). Producing it in the
 * editor is how the author can see that two identical recipes really do yield the
 * same map, and what its transfer size will be.
 */
export async function bake(
  field: Heightfield,
  params: GeneratorParams,
  spawns: readonly Spawn[],
  overrides: Overrides,
): Promise<BakeInfo> {
  const buffer = encodeBake(
    createBake(
      field,
      params,
      spawns.map((s) => ({ x: s.x, z: s.z })),
      overrides,
    ),
  );
  return { hash: await hashBakeBuffer(buffer), bytes: buffer.byteLength, buffer };
}

/** Re-export so callers do not also need to import from shared. */
export { deserializeOverrides };
