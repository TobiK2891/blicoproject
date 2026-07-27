/**
 * What the match view is handed, whoever built it.
 *
 * Two builders produce one of these: the local sandbox (`sandbox.ts`) and the networked join
 * (`net/matchSession.ts`). `MatchCanvas` takes it and cannot tell which — the same reason `MatchDriver`
 * exists, one level up. A canvas that knew would grow two branches, and those branches are exactly
 * where single-player and multiplayer behaviour drift apart.
 *
 * Both builders go the long way round on purpose: recipe or download → BYTES → `decodeBake` →
 * `analyseBake` → the world. A real peer never sees a generator run, so anything that hides in
 * quantization or in re-derivation disagreeing with the original is only visible if the local path
 * takes the same route.
 */

import type { BakeAnalysis, MatchPlayer } from "@blico/shared";
import type { WorldSource } from "../render/types";
import type { MatchDriver } from "./driver";

/** Where the loading screen is, for an honest progress line rather than a fake bar. */
export interface SetupProgress {
  /** Translation key suffix under `match.loading.`. */
  phase: string;
  /** 0..1 within the phase, or -1 when the phase reports no fraction. */
  fraction: number;
}

export interface MatchSetup {
  /** The map's identity — what a `MapRef` carries. */
  bakeHash: string;
  /** Everything derived from the bytes. */
  analysis: BakeAnalysis;
  /** The narrow slice the renderer needs. No analysis-overlay extras. */
  world: WorldSource;
  /** Whatever is running the simulation. */
  driver: MatchDriver;
  /** Roster, for colours and the player list. Synthetic in the sandbox. */
  players: MatchPlayer[];
  /** Generator settings the renderer reads for scatter and rock shading. */
  render: { seed: number; riverDensity: number; rockSlope: number };
  /** Match code, or null in the sandbox. */
  code: string | null;
  /** Measured costs, shown in the status strip. */
  measurements: { generateMs: number; bakeMs: number; deriveMs: number; bakeBytes: number };
  /** Detach network handlers. Safe to call twice. */
  dispose: () => void;
}
