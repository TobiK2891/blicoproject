# 35. One armed target mode, and a store the player may choose

- **Status:** Accepted
- **Date:** 2026-07-28

## Context

A family was given work by a dropdown in a settlement-wide list: one row per family, a job picker,
and a zone chosen by whatever the simulation thought was nearest. Two problems, and the first is
what forced this ADR.

**The list could not be bounded.** Fourteen families measured 562 px in a column that has about
235 at 1280×720, and after the centre upgrade every family lives one-per-hut, so the list only grows.
Any fix that keeps a per-family row in that column is arithmetic against a wall.

**The player could not say which zone, or which store.** With two fields and two fishing strips, the
job picker offered "Farmer" and the simulation picked; with a warehouse near the field and a granary
by the core, the grain went to whichever the simulation measured as closer. The original plan for
this game says job allocation happens by clicking the housing of the family — camp or house — and
then clicking the target.

Also found here: **clicking an opponent's building showed its stock.** Pick targets were built from
every building in the match and `summariseBuilding` took no slot. That is a pre-existing invariant 12
leak, and resident rows would have widened it to an opponent's family jobs, stalls and hunger.

## Decision

**A family is put to work by clicking its house, then clicking the target.** The building panel
carries one row per resident with three controls — work, storage, relocate — and each arms a *target
mode*: the next left click in the world resolves against what is under it. `relocateFamily` was fully
implemented and tested in the simulation and had never had a control anywhere.

**The armed modes are a ladder, held as data.** `ModalTool { isActive(), cancel() }` and
`MODAL_ORDER = ["aim", "brush", "placement"]`, ordered by specificity: an aim is consumed by one
click, a brush owns a stroke, a placement stays armed for a row of huts. `claim(name)` cancels the
others, `cancelTopmost()` unwinds one rung, and Escape calls it — so the pointer and the key cannot
disagree about what is in the player's hand. `isActive()` is a method and not a getter because a
getter in an object literal binds `this` to the literal.

**A click resolves against a building before a zone.** A bakery standing inside a foraging zone is
the smaller, more specific target. A zone is found with `zoneCellAt` and `zonesOnCell` over the
existing owner map, asked on the click only and never per frame, and gated on the family's own
settlement — `zoneMapFor` is built over every player's zones, so an ungated hover would trace an
opponent's exact cell set over fogged ground.

**Two zones on one cell open a chooser at the cursor**, not a modifier. On a managed wood both
choices are always legal for an idle family, so a silent layer-order tie-break would make a forester
unassignable; and a feature reachable only by holding a key while dragging is a feature nobody finds.
The chooser is a sibling of `.hud` rather than a grid child, or the click falls through to the world.

**The chosen store needs no new state.** It rides on `setJob`'s existing `targetId` and is kept in
the existing `Family.sourceId`, whose documented meaning — "the building this job is about, fixed at
assignment" — is what a store preference is. Every read of `sourceId` sits inside a Transporter or
Baker branch, and `applySetJob` writes `0` for every other job, so the field is provably free for
exactly the five producing zone jobs the preference applies to. No new command, no new `Family`
field, no checksum line, no snapshot slot, no `SNAPSHOT_KEYS` entry, no Zod element.

Riding on `setJob` is not only cheaper, it is more correct. One `setJob` computes the store, then the
work cell nearest that store, then the leg duration that `begin.ts` spends every cycle afterwards. A
separate `setFamilyStore` writing only an id would leave `travelTicks` and `workCell` measured
against the *old* store — a far warehouse would cost nothing and the figure would visibly sprint the
extra distance.

**A preference, with fallback.** `storeForJob` takes a **required** sixth parameter `preferId`, so a
future call site cannot silently drop it, consulted before the nearest-accepting scan. A full store
falls through to the nearest with room rather than stalling: stalling a lumberjack over a choice made
ten minutes ago would punish the feature, and `Stall.StoreFull` keeps meaning "nowhere at all". A
demolished store simply stops winning — no cleanup pass, because a dangling id both peers hold
identically cannot desync.

**Every refusal is one exported predicate**, so the UI and the validator ask the same question rather
than two questions that agree today: `jobProblem`, `storeProblem`, `relocateProblem`, `affordProblem`,
`placeProblem`. One new `RejectReason`, `wrong-store` — `wrong-workplace`'s string is "That is not a
bakery", and widening it would degrade a message that is currently right.

**`summariseBuilding` takes a slot and filters residents to the local player**, closing the leak
above rather than widening it.

## Consequences

**Both family lists survive, and they do different jobs.** The per-house rows carry the controls; the
settlement-wide list becomes a **workforce roster** grouped one row per job, idle first and its
members named, because "who is free" is the question that panel is opened to answer. Grouped, it is
at most ten rows however many families there are — a bound rather than a hope. A roster row selects
the housing *and centres the camera on it*, without which the world click that follows would be
off-screen.

**Re-pointing a family at a different zone drops its store choice.** That is the trade for spending
no state, and it is one sentence of behaviour against a whole column of it.

**The fall-through had to ship visible.** A player picks the warehouse, it fills, wood quietly goes
back to the log storage, and the row would still say "Warehouse". So `ResidentRowView` carries
`storeHasRoom` and the row renders the store warned when it is false. The preference stays a
preference; the panel stops lying.

**A family with no home at all is the case this design cannot serve** — there is no roof to click. Its
roster row arms Relocate directly.

**Four files had to split** to stay under 400 lines: `input.ts` lost its key handler to `keys.ts`,
`MatchCanvas.tsx` its action construction, `model.ts` its view interfaces to `views.ts`, and
`BuildingPanel.tsx` its resident rows. `sim/snapshot.ts` is 643 lines and was not split — recorded
here so it is on the record rather than quietly exceeded again.

## Known limitations

**The registry could not catch the bug the registry was for.** `modal.test.ts` asserts that arming
any tool cancels the other two in all six orders, and it passed while arming a placement did not
cancel an armed aim — because the fakes exercise the registry and the defect was a missing `claim`
at a real call site. It was found by driving the actual tools in the browser, and the lesson is that
a ladder held as data still needs every rung to ask for it.

**The store preference applies to the five producing zone jobs only.** A Transporter's destination
and a Baker's are the rule that gives those jobs their reason to exist (invariant 14), not a choice.
