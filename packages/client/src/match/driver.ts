/**
 * What the match view needs from whatever is running the simulation.
 *
 * Two implementations satisfy it: `LocalMatch` (this tab only, no server) and `NetMatch` (lockstep
 * against the relay). The view, the input layer and the HUD are written against this interface and
 * cannot tell which they have — which is the point. A renderer that knew would grow branches, and
 * those branches would be the places where single-player and multiplayer behaviour drift.
 *
 * `pump` rather than `tick` because the two advance differently and the difference matters: the local
 * driver steps exactly once per call, while the networked one steps as many ticks as the inbox holds
 * and possibly none at all. A client that stepped on a schedule instead of on arrival would not be
 * running lockstep.
 */

import type { Command, GameState, SimContext, SimEvent, SimRuntime } from "@blico/shared";

export interface MatchDriver {
  /** Derived terrain, path scratch and fog. The renderer reads `fog` and `terrain.pads`. */
  readonly runtime: SimRuntime;
  /** Rolling event log. Bounded by the driver; the HUD shows the last few. */
  readonly events: SimEvent[];
  /**
   * How many events have EVER been produced, including ones already trimmed from `events`.
   *
   * A consumer cannot use `events.length` to notice new ones, and the failure is silent: the log is
   * capped, so once it saturates its length never changes again and every later event looks like
   * nothing happened. That is precisely what made "found settlement does nothing" so hard to
   * diagnose — the simulation was refusing the command and explaining why, and the toast that would
   * have said so had stopped firing.
   */
  readonly eventSerial: number;
  readonly state: GameState;
  /** State one tick ago, for interpolation. Equals `state` before the first tick. */
  readonly prevState: GameState;
  readonly context: SimContext;
  /** Bumped when a settlement changes the terrain, so the renderer knows to rebuild. */
  readonly terrainVersion: number;
  /** Which slot this tab plays. Everything else is somebody else's units. */
  readonly localSlot: number;

  /**
   * Issue a command.
   *
   * Never applied immediately by either implementation, even locally where nothing would stop it: a
   * local driver that applied out of band would let the UI develop habits lockstep cannot honour, and
   * the resulting bugs would only appear once a second player joined.
   */
  submit: (command: Command) => void;

  /** Advance as far as this driver can. Called at the tick rate. */
  pump: () => void;
}
