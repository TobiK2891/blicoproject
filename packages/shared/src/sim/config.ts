/**
 * Simulation constants.
 *
 * Everything here is a CODE constant. None of it travels in a lobby message, because a
 * value `step` reads and a host can set is a way for two peers to run different rules —
 * and the resulting desync looks like a bug in the simulation rather than in the config
 * path that caused it. The tick rate is included for that reason: it is why there is no
 * host-tunable game speed.
 */

import { UnitKind, type GameConfig } from "./types";

/** Simulation ticks per second (ADR 0004). */
export const TICK_RATE = 20;

/** Metres a settler group walks per second. */
export const SETTLER_SPEED = 4;

/**
 * Footprint radius in metres, used for separation.
 *
 * Matches the placeholder's ~6 m visual footprint rather than a realistic human one:
 * separation that disagrees with what is drawn makes units look like they are pushing
 * each other from a distance.
 */
export const SETTLER_RADIUS = 6;

/**
 * Sight radius in metres.
 *
 * 384 m is 24 cells — ~9 % of the small map's edge, ~2.4 % of the large one's. Chosen so
 * exploring is a real activity without being tedious, and so height-aware vision has
 * enough cells to shadow with (a ridge is often narrower than a coarser grid would see).
 */
export const SETTLER_SIGHT = 384;

/**
 * An explorer walks twice as fast as a settler party, and sees exactly as far.
 *
 * The doubling is deliberately in the SPEED alone. A scout's job is to turn time into revealed
 * ground, and at twice the pace it already opens twice as much per minute; doubling the radius as
 * well would have quadrupled the area per stamp — `stampVision` costs ~500 rays at 384 m and rays
 * scale with the radius while the area scales with its square, so a 768 m explorer is about four
 * times the vision work of a party for every tick it moves. One number is the advantage; the other
 * is a bill.
 *
 * The radius is a person's footprint rather than a party's: a party is fifteen figures spread over
 * ~6 m and an explorer is one, so separation that used the party's number would hold two explorers
 * 12 m apart for no visible reason.
 */
export const EXPLORER_SPEED = 2 * SETTLER_SPEED;
export const EXPLORER_RADIUS = 2;
export const EXPLORER_SIGHT = SETTLER_SIGHT;

/**
 * What an explorer costs: the goods, and one household.
 *
 * The goods alone would have made scouts a function of wool, so a settlement with a big pasture
 * could field ten of them and never notice. Taking a family is the same rule the settler party
 * already has — everybody in this game comes out of a household — and it means an explorer costs a
 * worker as well as the wool. A settlement with nobody spare cannot recruit, which is the refusal
 * `no-idle-family` already spells.
 */
export const EXPLORER_COST_FOOD = 5;
export const EXPLORER_COST_WOOL = 5;

/**
 * Node expansions one path query may spend.
 *
 * Chosen from measurement, not from the graph's size. `sim/budget.test.ts` measures ~2.7 M
 * expansions per second, so 32 000 is about 12 ms — a quarter of a tick for the worst
 * imaginable single query.
 *
 * The first attempt made this a fraction of the node count (`nodes / 2`), which read as
 * principled and was not: on a large map that is 131 072 expansions and a measured 48.5 ms,
 * so ONE pathological order consumed an entire tick. What bounds the cost is expansions, and
 * expansions have nothing to do with how big the map is.
 */
export const PATH_BUDGET_PER_QUERY = 32_000;

/**
 * Total expansions all path queries in one tick may spend, match-wide.
 *
 * A per-query cap alone is not enough: eight players issuing two hard orders each in the same
 * tick would multiply it by sixteen. Bounding the TICK is what makes the worst case finite
 * regardless of how many commands arrive.
 */
export const PATH_EXPANSIONS_PER_TICK = 48_000;

/**
 * Minimum charged against the tick budget per query, however cheap it turns out.
 *
 * A query answered by the straight-line early-out reports zero expansions, but it is not
 * free: `lineClear` samples every 8 m, so a 16 km diagonal is ~2 800 walkability tests.
 * Charging a floor keeps a batch of nothing-but-early-outs bounded too.
 */
export const PATH_MIN_QUERY_CHARGE = 600;

/* ------------------------------------------------------------------ settlements */

/** Half-extent of a settlement's levelled pad, in metres. Two coarse path nodes across. */
export const SETTLEMENT_HALF_EXTENT = 32;

/**
 * How far from its core a settlement may work and build, in metres.
 *
 * The settlement's whole reach: build sites, and the zones its jobs work. 250 m is about 16 raster
 * cells, so a zone brushed at cell resolution still has room for real shapes while a settlement stays
 * something a player can see all of at once.
 *
 * Two numbers follow from this one rather than being chosen alongside it — the minimum separation and
 * the sight radius are both defined as multiples of it below. Changing this therefore changes all
 * three together, which is the point: they are one decision about how big a settlement is.
 */
export const ZONE_RADIUS = 250;

/** Metres over which the pad ramps into the surrounding slope. */
export const SETTLEMENT_BLEND = 16;

/**
 * Minimum distance between two settlement centres, in metres — between ANY two, not just one
 * player's own.
 *
 * Exactly twice `ZONE_RADIUS`, and that is the whole reason for the number: work zones reach 500 m
 * from their centre and may not overlap, so two settlements at the minimum distance have zones that
 * touch and never cross. Deriving it the other way round — picking a separation and hoping the zones
 * fit — is how the two rules would drift apart.
 */
export const SETTLEMENT_MIN_SEPARATION = 2 * ZONE_RADIUS;

/** Settlements one player may found. */
export const MAX_SETTLEMENTS_PER_PLAYER = 8;

/**
 * Settlements that may be founded in a single tick, match-wide.
 *
 * One, because each founding rebuilds the whole coarse search graph — 5–10 ms on the largest
 * map. Eight players founding simultaneously would be eight rebuilds in one tick, and the
 * per-player cap alone does not prevent that.
 */
export const SETTLEMENTS_PER_TICK = 1;

/**
 * Sight radius of a settlement, in metres.
 *
 * Twice its working radius, so a player can always see the whole area their settlement can act on,
 * plus as much again to watch the approaches. The cost is real and worth stating: at 16 m cells this
 * is a 62-cell radius, so one restamp walks ~500 rays. It is affordable because a settled player has
 * NO moving vision sources — the settler party is consumed by the founding and families are not
 * units — so the disc is stamped once and then skipped until something moves.
 */
export const SETTLEMENT_SIGHT = 2 * ZONE_RADIUS;

/* ------------------------------------------------------------------ zones */

/**
 * Ticks a planted tree needs before it is a tree: five minutes.
 *
 * ## What the number buys
 *
 * A forester plants one every thirty seconds plus the step to the next hole, so a nursery reaches a
 * steady state of about ten trees growing at once and about two maturing a minute. That is the whole
 * cadence of a managed wood, and it is why growth is a RULE here rather than a rendering flourish: a
 * lumberjack will not take a sapling (`nextFelling` is given only the grown ones), so five minutes is
 * how long the ground has to be left alone.
 *
 * ## What it costs
 *
 * An age per tree, which is per-tree state the design had deliberately avoided — `planting.ts` said so
 * out loud, and ADR 0028 recorded "a planted tree never grows" as the price. Storing the tick it went in
 * is what buys it back, and it is the smallest possible form: one integer per planted cell, written once
 * and never touched again. A remaining-ticks counter would have to be decremented for every tree every
 * tick, which is both work and a state churn that would break the copy-on-write caches.
 */
export const TREE_GROW_TICKS = 5 * 60 * TICK_RATE;

/**
 * How close a canonical tree must be for a cell to count as WOODED, in metres.
 *
 * 20 m is a little over one cell, so "wooded" means the cell itself or its immediate neighbours hold
 * a trunk. Trees stand ~13 m apart at full density, so a genuine forest cell always passes and a
 * clearing genuinely fails.
 */
export const TREE_REACH = 20;

/**
 * How much room a field needs from the nearest trunk, in metres.
 *
 * One constant served both rules at first, on the grounds that a foraging cell needs a tree close and a
 * field needs none, so two numbers could leave ground that qualifies as both or as neither. Half of that
 * risk is real and half is not, and the difference is the DIRECTION:
 *
 * - `FIELD_CLEARANCE <= TREE_REACH` — ground with a tree between the two counts as wooded AND ploughable.
 *   That is a choice offered to the player, not a hole.
 * - `FIELD_CLEARANCE > TREE_REACH` would leave a band that is NEITHER, which is a rule with a hole in it
 *   and no way for a player to see why the ground refuses everything.
 *
 * So the two may differ in one direction only, and `zones.test.ts` asserts it rather than trusting this
 * comment. 20 m for a field was too strict to build a farm with: at 13 m natural spacing a single missed
 * trunk two cells away refused the whole strip, and the player had already felled everything they could
 * see. 16 m is exactly one nav cell — a field refuses a trunk in its own cell or the one next door, and
 * nothing further out.
 */
export const FIELD_CLEARANCE = 16;

/**
 * How far from water a fisher may stand, in metres.
 *
 * A fishing cell is water, and it needs land within this distance for somebody to fish FROM. 50 m is
 * about three cells, which keeps a fishing zone against a shore or a river bank rather than letting
 * one be brushed into the middle of the ocean.
 */
export const FISHING_LAND_REACH = 50;

/* ------------------------------------------------------------------ buildings and families */

/**
 * Ticks a building takes to go up once all its wood is on site — 60 s.
 *
 * Divides evenly by THREE, which is how many authored states belong to the raising: `foundation` is the
 * wait for wood and `finished` is the finished building, leaving `stage1`, `stage2` and `stage3` at 400
 * ticks each. Regular progress rather than a stutter — see `buildStateOf` for the uneven split this
 * replaced.
 */
export const BUILD_TICKS = 60 * TICK_RATE;

/** Ticks spent loading at a store and unloading at a site — 5 s each. */
export const TRANSFER_TICKS = 5 * TICK_RATE;

/**
 * Ticks one work cycle spends actually working — 30 s.
 *
 * The gathering rate, and therefore the number the whole economy is paced against. Deliberately long:
 * a cycle a player can watch from start to finish is one whose output they can reason about, and at
 * 30 s of work plus two walks a family produces roughly one good a minute. Twenty families is then
 * twenty goods a minute, which is a settlement that grows at a readable speed rather than a spreadsheet
 * that fills up.
 */
export const WORK_TICKS = 30 * TICK_RATE;

/**
 * Ticks a forester spends putting one tree in — 24 s, not the usual 30.
 *
 * The design number for this job is a RATE: two trees a minute. Every other job's cycle is paced by
 * `WORK_TICKS` plus two walks, but a forester has no walk home (`plantAgain` says why) — its cycle is the
 * planting plus one step to the next hole. That step is real and it varies: the plantation grows outward
 * from the settlement side, so consecutive holes are a cell or two apart and the step measures 2–6 s.
 *
 * So the action is set a little under half a minute to leave room for it, and the two together come out at
 * the rate that was asked for. Measured, not assumed — `jobs.test.ts` counts the trees planted over three
 * minutes, which is the only way to state a rate that depends on how far apart two holes are.
 */
export const PLANT_TICKS = 24 * TICK_RATE;

/**
 * Ticks a sown field takes to ripen — 60 s.
 *
 * Twice a work cycle, so a single farmer working one field spends about a third of its time waiting and
 * the field is visibly the bottleneck. That is the intended shape: two fields per farmer is the answer a
 * player is meant to arrive at, and it only reads as an answer if one field is not enough.
 *
 * Ripening runs whether or not anybody is assigned. Grain in the ground grows on its own, and a field
 * that froze the moment its farmer was reassigned would make taking a family off work destructive in a
 * way nothing on screen explains.
 */
export const RIPEN_TICKS = 60 * TICK_RATE;

/**
 * Food one family eats, and how often — one every 10 minutes.
 *
 * Long on purpose. Upkeep is here to give food a reason to exist, not to be a clock the player watches:
 * at ten minutes a settlement of twenty families needs two food a minute, which one forager covers with
 * room to spare. It becomes pressure only when a player grows faster than they feed.
 *
 * A family that cannot be fed goes hungry and nothing else happens — no death, no work stoppage. There is
 * nothing to lose yet, so a starvation spiral would be a punishment with no counterplay.
 */
export const FOOD_INTERVAL_TICKS = 10 * 60 * TICK_RATE;

/**
 * Food a bakery makes from one grain.
 *
 * Three, which is the whole point of the building: grain is worth more baked than eaten, so a settlement
 * that builds a bakery feeds three times as many people from the same field. The number is a tunable; the
 * fact that it is greater than one is the mechanic.
 */
export const BAKED_FOOD_PER_GRAIN = 3;

/**
 * What a new family costs.
 *
 * Food and wool: food because people eat, wool because they have to be clothed — and because wool
 * otherwise has no use at all, which would make the Meadow a zone with no reason to paint it. Both are
 * cheap enough that the real constraint is housing, which is the constraint that makes building matter.
 */
export const FAMILY_COST_FOOD = 5;
export const FAMILY_COST_WOOL = 2;

/**
 * Goods one family carries per trip.
 *
 * One, for the same reason `HAUL_PER_TRIP` is one: the assets carry a single sack or a single log, and
 * a number that disagrees with what is drawn makes the animation a lie. A tunable to revisit from
 * measurement.
 */
export const CARRY_PER_TRIP = 1;

/**
 * Loads of wood one family carries per trip.
 *
 * One, because that is what the asset shows: `LumberjackTransporter` carries a single log on its
 * shoulder. It makes a Warehouse's eight loads a visibly long job, which is the intent — a big
 * building should look like an undertaking. A number to revisit from measurement, not from argument.
 */
export const HAUL_PER_TRIP = 1;

/**
 * What the founding party puts down in its new Camp.
 *
 * Not flavour — it is what makes the opening minutes playable at all. At tick zero a settlement has
 * five families, no huts and no jobs; without supplies the first hut would need a lumberjack, who
 * needs somewhere to store logs, which needs a hut. Ten wood is three huts, and ten food buys time
 * before anyone has to be fed.
 */
export const CARRIED_WOOD = 10;
export const CARRIED_FOOD = 10;

/** Families a settler party carries, and therefore the housing its Camp must provide. */
export const FAMILIES_PER_PARTY = 5;

/**
 * Buildings under construction at once, per settlement.
 *
 * Each site occupies a family for its whole build, so this is really a cap on how much of a
 * settlement's population can be tied up in construction. Five would let a player freeze every
 * family they own.
 */
export const MAX_SITES_PER_SETTLEMENT = 3;

/**
 * Buildings one settlement may hold.
 *
 * A game rule and a wire bound at once, so it has exactly one home — in `protocol/limits.ts`, and
 * re-exported here for the rules that read it. The same arrangement `MAX_SELECTION` has, and for the
 * same recorded reason: the predecessor's command cap existed in a schema and was never wired to
 * anything that enforced it.
 */
export { MAX_BUILDINGS_PER_SETTLEMENT } from "../protocol/limits";

/**
 * Pause cooldown per player, in ticks (60 s).
 *
 * A pause blocks its OWN starter for a minute, so nobody can pause repeatedly. Combined
 * with the free-resume window below, that is what makes pausing a game feature rather than
 * a weapon: the predecessor paused the whole match whenever anyone disconnected, which is
 * playable for two people and a liability for eight.
 */
export const PAUSE_COOLDOWN_TICKS = 60 * TICK_RATE;

/**
 * After this many ticks (30 s), ANY player may resume — not just the one who paused.
 *
 * The important half. Because resuming does not depend on the pauser, someone who pauses
 * and then leaves cannot freeze the match: thirty seconds later anybody lifts it. That is
 * the structural difference from "absence itself is the pause".
 */
export const PAUSE_FREE_RESUME_TICKS = 30 * TICK_RATE;

/**
 * Why this is per tick and not per command: the predecessor capped its A* budget per
 * QUERY only, so one tick could schedule unbounded search work. Even with a 16-command
 * cap, eight players × 16 commands is 128 searches in a single tick — each up to its own
 * full expansion budget. Bounding the tick is what makes the worst case finite.
 */

export const DEFAULT_GAME_CONFIG: GameConfig = {
  tickRate: TICK_RATE,
  stats: {
    [UnitKind.Settlers]: {
      speed: SETTLER_SPEED,
      radius: SETTLER_RADIUS,
      sight: SETTLER_SIGHT,
    },
    [UnitKind.Explorer]: {
      speed: EXPLORER_SPEED,
      radius: EXPLORER_RADIUS,
      sight: EXPLORER_SIGHT,
    },
  },
};
