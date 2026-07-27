/**
 * Generating a map inside the lobby.
 *
 * The full editor stays the place where maps are *designed*; this is a seed, a size and a player count,
 * for a group that just wants to play. Both paths end at the same place — a content hash the server
 * holds — so the lobby, the match and the bake store cannot tell them apart.
 *
 * It stops at the BYTES rather than going on to `analyseBake`. The host is the only one waiting here,
 * and the world it will play on gets derived from those bytes by the match route exactly as every other
 * peer derives it. Deriving twice would be a second code path that could disagree with the first.
 */

import {
  createBake,
  createOverrides,
  defaultGeneratorParams,
  encodeBake,
  hashBakeBuffer,
  MAP_SIZES,
  type GeneratorParams,
  type MapSizeKey,
} from "@blico/shared";
import { GenerationClient, type Progress } from "../editor/generationClient";
import { putBake } from "./bakeStore";
import { rememberMap } from "./mapLibrary";

export interface MadeMap {
  bakeHash: string;
  bytes: ArrayBuffer;
  name: string;
  size: number;
  spawnCount: number;
}

export interface MakeMapOpts {
  seed: number;
  sizeKey: MapSizeKey;
  /** How many start positions to ask the generator for. The lobby's real player ceiling. */
  spawnCount: number;
  name: string;
  onProgress?: (fraction: number, stage: string) => void;
}

/** Generate, bake, cache and index a map. Does not upload — the caller decides when. */
export async function makeMap(opts: MakeMapOpts): Promise<MadeMap> {
  const base = defaultGeneratorParams(opts.seed, opts.sizeKey);
  const params: GeneratorParams = {
    ...base,
    spawn: { ...base.spawn, playerCount: opts.spawnCount },
  };
  const size = MAP_SIZES[opts.sizeKey].size;
  const overrides = createOverrides(size);

  const client = new GenerationClient();
  let generated;
  try {
    generated = await client.generate(params, overrides, [], (progress: Progress) =>
      opts.onProgress?.(progress.overall, progress.stage),
    );
  } finally {
    // One shot. A live worker holds the whole eroded base — 4.2 MB on the large map.
    client.dispose();
  }

  const spawns = generated.analysis.spawns.map((spawn) => ({ x: spawn.x, z: spawn.z }));
  if (spawns.length === 0) {
    // The generator scores candidate positions and can come up empty on a hostile seed. Failing here is
    // right: a lobby on a map with no spawns would refuse to start with no explanation.
    throw new Error("map: the generator found no viable start positions");
  }

  const bytes = encodeBake(createBake(generated.analysis.field, params, spawns, overrides));
  const bakeHash = await hashBakeBuffer(bytes);

  await putBake(bakeHash, bytes);
  rememberMap({ bakeHash, name: opts.name, size, bytes: bytes.byteLength });

  return { bakeHash, bytes, name: opts.name, size, spawnCount: spawns.length };
}
