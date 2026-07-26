// Terrain core: the heightfield and everything derived from it.
//
// Read order for a newcomer: field (the raster) → params (the knobs) →
// base → erosion → hydrology → biome → scatter, then recipe/bake for how a map
// is stored and shared, and generate.ts for the pipeline that runs it all.
export * from "./field";
export * from "./params";
export * from "./rng";
export * from "./noise";
export * from "./base";
export * from "./erosion";
export * from "./hydrology";
export * from "./biome";
export * from "./nav";
export * from "./scatter";
export * from "./overrides";
export * from "./spawns";
export * from "./pads";
// `paramSchemas` is deliberately NOT re-exported: it is a shared building block for
// `recipe` and `bake.schema`, and its `ranged` helper is far too generic a name for
// the package's public surface.
export * from "./recipe";
export * from "./bake";
export * from "./bake.schema";
// Two entry points into the pipeline: `generate` is the editor's (recipe → map),
// `analyseBake` is the match's (bake → map). See the header of each.
export * from "./generate";
export * from "./analyseBake";
export * from "./visibility";
export * from "./raycast";
export * from "./distance";
