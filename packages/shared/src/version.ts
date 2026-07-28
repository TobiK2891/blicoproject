/**
 * Version constants — deliberately THREE independent numbers.
 *
 * The predecessor project had a single `PROTOCOL_VERSION` that covered the wire
 * format, the simulation rules and the map format at once. It reached 20, and
 * because almost every bump was a gameplay tweak, every rules change invalidated
 * every saved match: 27 persisted games ended up unreadable history. Splitting
 * the three concerns means a balance change no longer throws away save files, and
 * a transport fix no longer forces a resave (ADR 0012).
 *
 * Bump exactly one of these, and say why in its changelog.
 */

/** Human-facing build version. */
export const BLICO_VERSION = "2.0.0-alpha.1";

/**
 * Wire handshake compatibility. Bump ONLY when a client and server that disagree
 * could not talk to each other: message shapes, framing, handshake order.
 *
 * 1 — initial.
 */
export const TRANSPORT_VERSION = 1;

/**
 * Simulation rules compatibility. Gates whether a persisted match can resume:
 * a mismatch means the stored state would step differently than it was recorded.
 *
 * 1 — no simulation yet (map creator stage).
 * 2 — units, movement, one A*, pause, checksum, snapshot.
 * 3 — settlements: build pads in state, so walkability changes during a match.
 * 4 — fog of war: a per-player explored bitset in state, folded into the checksum.
 * 5 — the economy's first half: buildings, families, storage, and a founding that consumes
 *     the party it was ordered from.
 * 6 — zones: brushed cell sets in state, and a simulation that derives canonical trees.
 * 7 — gathering jobs: a family works a zone, fells a tree, and fills a store.
 * 8 — zone cells subdivided to 8 m, and a move order that ends where it was aimed rather than at
 *     the centre of the 32 m node containing it.
 * 9 — the economy's second half: a two-stage field that ripens on its own clock, a shepherd, a
 *     staffed bakery, per-family food upkeep, and families and settler parties that can be bought.
 *     Three fields joined the state (`Zone.stage`, `Zone.stageTicks`, `Family.fedTick`) and one was
 *     split out of another: a transporter's `sourceId` used to share `targetId`, which cost it a
 *     wasted loaded leg and a spurious stall every cycle.
 * 10 — wood becomes renewable. A planted tree is a cell in the new `state.planted` rather than a counter
 *     on its nursery, so it belongs to the LAND: it survives the zone being erased, a felling zone can
 *     take it, and `treeWithin` sees it. Gathering zones also gained a worker cap per unit area, and the
 *     raising of a building became three even thirds instead of four uneven quarters.
 * 11 — a planting zone may LAYER over the kinds whose rules do not forbid a tree, so a managed wood is a
 *     felling zone and a nursery on the same cells. Felled trees moved from a per-zone count into
 *     `state.felled`, which let the tree that goes be the one nearest the store rather than the next in the
 *     generator's order; `Zone.count` is gone. Workers on one zone no longer share a work cell.
 * 12 — two rule changes with no new state: a field needs 16 m from the nearest trunk rather than 20, and the
 *     worker cap on gathering ground counts every zone of the kind in the settlement together instead of one
 *     zone at a time. Both change which commands a peer accepts, so both have to move this number.
 * 13 — a second unit kind and an age per planted tree. `UnitKind.Explorer` walks at 8 m/s and cannot found,
 *     so the stat table is now read per kind and the snapshot carries the kind it always encoded but never
 *     restored. `state.plantedTick` joins the state, index-aligned with `planted`: a tree needs five
 *     minutes before a lumberjack may take it, which makes the age a RULE rather than a size. A forester
 *     also stopped walking home, so it plants two a minute instead of two thirds of one.
 * 14 — a field is worked in 50-cell PARCELS, one farmer to each, and the crop is a deadline rather than a
 *     countdown. `Zone.stage` and `Zone.stageTicks` become `Zone.ripeAt`, one world tick per parcel, and the
 *     per-tick `advanceFields` pass is gone with them — so two farmers on one field now produce twice what
 *     one does instead of taking turns undoing each other's work. The clock they are measured against is the
 *     new `GameState.grownTicks`, counted only on unpaused ticks, which `plantedTick` and `fedTick` moved
 *     onto as well: all three used to read `tick`, so a pause matured a plantation and made every family
 *     hungry at once. A family may also be told WHICH store its output goes to, carried on `setJob` into
 *     the existing `Family.sourceId` and refused with the new `wrong-store` — a validity change, so it
 *     belongs to this number even though it adds no state.
 * 15 — the ground under a building is cleared, and the water is wider. Placing a site or founding a
 *     settlement now adds the canonical trees inside its footprint to `state.felled`, which is what makes
 *     a camp stand in a clearing rather than in a wood the simulation still believed in. And the river
 *     mask finally reads `RiverPoint.half`: it used to mark the single nearest vertex per centreline
 *     point whatever the channel's width, so a 40 m river blocked 16 m of movement and grew forest on
 *     the other 24. Rivers under 300 m of traced channel are no longer drawn at all. All three change
 *     what a peer derives from an UNCHANGED bake — walkability, tree density, canonical trees — so a
 *     match stored on 14 would resume on different ground.
 *
 *     The golden run cannot see any of it: its fixture is a synthetic heightfield with `walkable` and
 *     `treeDensity` supplied by hand and nothing marked as water, so it never runs hydrology or the
 *     biome pass. That is the same blind spot entry 12 records, and the same rule covers it.
 *
 * Bumps 2–11 were each forced by `determinism.test.ts` refusing its committed golden digest, which is the
 * only thing in the codebase that enforces ADR 0012's rule that this number must move when behaviour does.
 * 12 is the case that mechanism cannot catch and the rule still covers: a VALIDITY change. The golden script
 * paints its field far from the wood and never approaches a worker cap, so both rule sets accept exactly the
 * same commands and the run's digest was identical under both — it changed only because this number is
 * hashed into it. Two peers on 11 and 12 would nonetheless disagree about whether a field may be brushed,
 * which is precisely what this number exists to prevent. A quiet digest is not evidence that nothing changed.
 */
export const SIM_VERSION = 15;

/**
 * Map recipe and bake format compatibility. Gates whether a stored map can be
 * read at all. Kept separate from `SIM_VERSION` so that changing gameplay rules
 * never invalidates the map library.
 *
 * 1 — heightfield recipe + content-hashed bake.
 */
export const MAP_FORMAT_VERSION = 1;
