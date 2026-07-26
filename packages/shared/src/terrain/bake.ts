/**
 * The MapBake — the PLAY artifact.
 *
 * A bake is a self-contained, content-hashed snapshot of a finished map: the
 * quantized heightfield plus exactly the parameters needed to RE-DERIVE
 * everything else (hydrology, biomes, scatter, navigation) identically on every
 * peer. Rivers, lakes, trees and the navmesh are never stored — they are pure
 * functions of these bytes (ADR 0005).
 *
 * This is what makes lockstep safe without making the GENERATOR deterministic:
 * correctness comes from every peer holding the same bytes, verified by hash, not
 * from erosion reproducing bit-identically on every machine (ADR 0004). It is
 * also what fixes the predecessor's 5.2 MB match files — a match references a
 * `bakeHash`, and a client that already has those bytes transfers nothing.
 *
 * The hash covers the UNCOMPRESSED canonical bytes, so it is independent of how
 * the bake happens to be transported or stored.
 */

import { parseBakeHeader } from "./bake.schema";
import { createHeightfield, type Heightfield } from "./field";
import type { BiomeParams, GeneratorParams, HydrologyParams } from "./params";
import {
  createOverrides,
  deserializeOverrides,
  serializeOverrides,
  type Overrides,
  type SerializedChunk,
} from "./overrides";

/** Bumped when the binary layout changes. Independent of the recipe version. */
export const BAKE_FORMAT_VERSION = 1;

/** Metres per stored height step. int16 at this step covers ±8191 m. */
export const BAKE_HEIGHT_STEP = 0.25;

const MAX_QUANTIZED = 32767;
const MAGIC = 0x424b4c42; // "BLKB" little-endian read of "BLBK"
const HEADER_OFFSET = 12;

export interface BakeSpawn {
  x: number;
  z: number;
}

export interface MapBake {
  formatVersion: number;
  size: number;
  cellSize: number;
  /** Master seed — needed for humidity noise and the scatter streams. */
  seed: number;
  hydrology: HydrologyParams;
  biome: BiomeParams;
  spawns: BakeSpawn[];
  /**
   * Biome and density overrides only. Height overrides are already folded into
   * `heights`, so carrying them here too would double-apply them.
   */
  overrides: Overrides;
  /** Quantized elevation, row-major, `size * size` entries. */
  heights: Int16Array;
}

/**
 * Build a bake from a finished heightfield.
 *
 * `field` must already have erosion AND any sculpted height overrides applied —
 * this function only quantizes what it is given.
 */
export function createBake(
  field: Heightfield,
  params: GeneratorParams,
  spawns: readonly BakeSpawn[],
  overrides: Overrides,
): MapBake {
  const { size, cellSize, data } = field;
  const heights = new Int16Array(size * size);
  for (let k = 0; k < heights.length; k++) {
    const q = Math.round(data[k]! / BAKE_HEIGHT_STEP);
    heights[k] = q < -MAX_QUANTIZED ? -MAX_QUANTIZED : q > MAX_QUANTIZED ? MAX_QUANTIZED : q;
  }

  // Strip the height layer: it is baked into `heights` above.
  const stripped = createOverrides(size);
  for (const [key, c] of overrides.chunks) {
    if (!c.biome && !c.treeDensity && !c.rockDensity) continue;
    stripped.chunks.set(key, {
      cx: c.cx,
      cy: c.cy,
      height: null,
      biome: c.biome ? new Uint8Array(c.biome) : null,
      treeDensity: c.treeDensity ? new Uint16Array(c.treeDensity) : null,
      rockDensity: c.rockDensity ? new Uint16Array(c.rockDensity) : null,
    });
  }

  return {
    formatVersion: BAKE_FORMAT_VERSION,
    size,
    cellSize,
    seed: params.seed,
    hydrology: { ...params.hydrology },
    biome: { ...params.biome },
    spawns: spawns.map((s) => ({ x: s.x, z: s.z })),
    overrides: stripped,
    heights,
  };
}

/** Reconstruct a float heightfield from a bake. */
export function bakeToHeightfield(bake: MapBake): Heightfield {
  const field = createHeightfield(bake.size, bake.cellSize);
  for (let k = 0; k < bake.heights.length; k++) {
    field.data[k] = bake.heights[k]! * BAKE_HEIGHT_STEP;
  }
  return field;
}

/* --------------------------------------------------------------- header JSON */

/**
 * The header as the ENCODER writes it. Deliberately a hand-written interface and
 * not `z.infer<typeof BakeHeaderSchema>`: this type exists to pin the canonical
 * KEY ORDER (below), which a schema cannot express. The two are kept honest by a
 * round-trip test — `parseBakeHeader(JSON.parse(canonicalHeader(bake)))` must
 * succeed — rather than by a structural assertion that would pass while the orders
 * silently diverged.
 */
interface BakeHeader {
  size: number;
  cellSize: number;
  seed: number;
  hydrology: HydrologyParams;
  biome: BiomeParams;
  spawns: BakeSpawn[];
  overrides: SerializedChunk[];
}

/**
 * Serialize the header with an EXPLICIT key order at every level.
 *
 * `JSON.stringify` preserves insertion order for string keys and
 * `Number::toString` is fully specified by ECMAScript, so building the objects
 * in a fixed order gives byte-identical JSON on every engine — which is exactly
 * what a stable content hash requires. Relying on the field order of some
 * incoming object would not be safe; hence the field-by-field construction.
 */
function canonicalHeader(bake: MapBake): string {
  const h = bake.hydrology;
  const b = bake.biome;
  const header: BakeHeader = {
    size: bake.size,
    cellSize: bake.cellSize,
    seed: bake.seed,
    hydrology: {
      riverDensity: h.riverDensity,
      riverBaseWidth: h.riverBaseWidth,
      riverWidthGrowth: h.riverWidthGrowth,
      minLakeDepth: h.minLakeDepth,
      minLakeCells: h.minLakeCells,
      marshChance: h.marshChance,
      marshReach: h.marshReach,
      marshFloodRise: h.marshFloodRise,
      marshMaxSlope: h.marshMaxSlope,
      moistureReach: h.moistureReach,
      altitudeDrying: h.altitudeDrying,
    },
    biome: {
      beachHeight: b.beachHeight,
      rockSlope: b.rockSlope,
      snowLine: b.snowLine,
      forestMoisture: b.forestMoisture,
      desertMoisture: b.desertMoisture,
      vegetationDensity: b.vegetationDensity,
      rockDensity: b.rockDensity,
    },
    spawns: bake.spawns.map((s) => ({ x: s.x, z: s.z })),
    overrides: serializeOverrides(bake.overrides).map((c) => {
      // Rebuild each entry in a fixed key order too.
      const out: SerializedChunk = { cx: c.cx, cy: c.cy };
      if (c.biome !== undefined) out.biome = c.biome;
      if (c.tree !== undefined) out.tree = c.tree;
      if (c.rock !== undefined) out.rock = c.rock;
      return out;
    }),
  };
  return JSON.stringify(header);
}

/* ------------------------------------------------------------------- encoding */

/**
 * Encode a bake to its canonical byte form.
 *
 * `magic | version u16 | pad u16 | headerLen u32 | headerJSON (padded even) | int16 heights`
 *
 * The header is padded to an even length so the Int16Array view is 2-byte
 * aligned — an unaligned typed-array view throws.
 */
export function encodeBake(bake: MapBake): ArrayBuffer {
  const json = canonicalHeader(bake);
  const jsonBytes = new TextEncoder().encode(json);
  const padded = jsonBytes.length + (jsonBytes.length % 2);
  const total = HEADER_OFFSET + padded + bake.heights.length * 2;
  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  view.setUint32(0, MAGIC, true);
  view.setUint16(4, BAKE_FORMAT_VERSION, true);
  view.setUint16(6, 0, true);
  view.setUint32(8, jsonBytes.length, true);
  new Uint8Array(buffer, HEADER_OFFSET, jsonBytes.length).set(jsonBytes);
  new Int16Array(buffer, HEADER_OFFSET + padded, bake.heights.length).set(bake.heights);
  return buffer;
}

/**
 * Decode canonical bake bytes.
 *
 * This is a TRUST BOUNDARY: the bytes may come from an HTTP upload, a file on
 * disk, or a peer. The header therefore goes through `parseBakeHeader` (Zod) and
 * not through a cast — `size` alone drives a `size * size` allocation, so an
 * unvalidated `size: 100000` is a 20 GB request.
 *
 * The length check is `===`, not `<=`: trailing bytes mean this is not the
 * document the encoder produced, and silently ignoring them would let two peers
 * hold "the same" bake with different bytes and therefore different hashes.
 */
export function decodeBake(buffer: ArrayBuffer): MapBake {
  if (buffer.byteLength < HEADER_OFFSET) throw new Error("bake: buffer too short");
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) throw new Error("bake: bad magic");
  const version = view.getUint16(4, true);
  if (version !== BAKE_FORMAT_VERSION) {
    throw new Error(`bake: unsupported format version ${version}`);
  }
  const jsonLen = view.getUint32(8, true);
  const padded = jsonLen + (jsonLen % 2);
  if (HEADER_OFFSET + padded > buffer.byteLength) throw new Error("bake: header overruns buffer");
  const json = new TextDecoder().decode(new Uint8Array(buffer, HEADER_OFFSET, jsonLen));

  let raw: unknown;
  try {
    raw = JSON.parse(json) as unknown;
  } catch {
    throw new Error("bake: header is not valid JSON");
  }
  const header = parseBakeHeader(raw);

  const count = header.size * header.size;
  const expected = HEADER_OFFSET + padded + count * 2;
  if (expected !== buffer.byteLength) {
    throw new Error(
      `bake: expected ${expected} bytes for a ${header.size}² map, got ${buffer.byteLength}`,
    );
  }
  const heights = new Int16Array(count);
  heights.set(new Int16Array(buffer, HEADER_OFFSET + padded, count));

  return {
    formatVersion: version,
    size: header.size,
    cellSize: header.cellSize,
    seed: header.seed,
    hydrology: header.hydrology,
    biome: header.biome,
    spawns: header.spawns,
    overrides: deserializeOverrides(header.size, header.overrides),
    heights,
  };
}

/* ----------------------------------------------------------------- hash & wire */

const HEX = "0123456789abcdef";

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (let k = 0; k < bytes.length; k++) {
    const b = bytes[k]!;
    s += HEX[b >> 4]! + HEX[b & 15]!;
  }
  return s;
}

/**
 * SHA-256 of the canonical bytes, as lowercase hex. This is the map's identity:
 * the value a match references, the key a client caches under, and the check
 * that two peers really do hold the same terrain.
 */
export async function hashBakeBuffer(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return toHex(new Uint8Array(digest));
}

export async function hashBake(bake: MapBake): Promise<string> {
  return hashBakeBuffer(encodeBake(bake));
}

/**
 * Deflate the canonical bytes for storage or transport. A heightfield of smooth
 * terrain compresses well (typically 3–8×). The hash is always taken on the
 * UNCOMPRESSED form, so compression can change without invalidating any cache.
 */
export async function compressBake(buffer: ArrayBuffer): Promise<Uint8Array> {
  const stream = new Response(buffer).body;
  if (!stream || typeof CompressionStream === "undefined") return new Uint8Array(buffer);
  const compressed = stream.pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
}

export async function decompressBake(bytes: Uint8Array): Promise<ArrayBuffer> {
  // Copy into a standalone ArrayBuffer rather than handing over `bytes.buffer`:
  // the view may be a window onto a larger buffer, and a plain ArrayBuffer is
  // also the only shape `Response` accepts without a cast.
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  if (typeof DecompressionStream === "undefined") return buffer;
  const stream = new Response(buffer).body;
  if (!stream) throw new Error("bake: cannot read compressed stream");
  const out = stream.pipeThrough(new DecompressionStream("deflate-raw"));
  return new Response(out).arrayBuffer();
}
