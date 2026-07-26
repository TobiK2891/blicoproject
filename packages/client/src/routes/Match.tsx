import { MatchCanvas } from "../match/MatchCanvas";

/**
 * The match route.
 *
 * Currently only the local sandbox (`/match/sandbox`): it builds a map, bakes it, and
 * derives the world back out of the bytes exactly as a joining peer would. Once the
 * server exists this route gains a `/match/:code` sibling that takes its bake from a
 * lobby instead of generating one — the renderer and HUD below do not change, because
 * neither knows where the bytes came from.
 */
export function Match() {
  return <MatchCanvas />;
}
