import { useParams } from "@solidjs/router";
import { MatchCanvas } from "../match/MatchCanvas";

/**
 * The match route.
 *
 * Two entry points, one component. `/match/sandbox` runs entirely in this tab; `/match/:code` joins a
 * real match. The canvas below is handed a `MatchSetup` either way and cannot tell them apart — which is
 * what keeps single-player and multiplayer behaviour from drifting.
 *
 * `sandbox` is not a legal lobby code (lowercase, and the alphabet excludes it), so the two cannot
 * collide.
 */
export function Match() {
  const params = useParams<{ code?: string }>();
  const code = params.code && params.code !== "sandbox" ? params.code.toUpperCase() : null;
  return <MatchCanvas code={code} />;
}
