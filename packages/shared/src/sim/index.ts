// The deterministic simulation.
//
// Read order: types (what state IS) → context (what is derived once from the bake) →
// path (how movement decisions are made) → commands (validate then apply) → step.
//
// Everything here obeys the restricted-maths rule (CLAUDE.md invariant 4): `+ - * /`,
// `Math.sqrt`, comparisons and integer arithmetic. No `Math.hypot`, no trig, no
// `Math.pow`, no `Math.random`, no `Date`.
export * from "./types";
export * from "./config";
export * from "./econ/buildings";
export * from "./context";
export * from "./terrainState";
export * from "./runtime";
export * from "./height";
export * from "./fog";
export * from "./checksum";
export * from "./snapshot";
export * from "./path/grid";
export * from "./path/heap";
export * from "./path/los";
export * from "./path/astar";
export * from "./commands/types";
export * from "./commands/validate";
export * from "./commands/apply";
export * from "./econ/goods";
export * from "./econ/stock";
export * from "./commands/buildings";
export * from "./zones/types";
export * from "./zones/grid";
export * from "./zones/trees";
export * from "./zones/planting";
export * from "./zones/validate";
export * from "./zones/overlap";
export * from "./commands/zones";
export * from "./jobs/types";
export * from "./jobs/assign";
export * from "./commands/jobs";
export * from "./step/jobs";
export * from "./zones/parcels";
export * from "./step/upkeep";
export * from "./commands/growth";
export * from "./step/init";
export * from "./step/movement";
export * from "./step/construction";
export * from "./step/step";
