// Public surface of the Blico engine library.
//
// Dependencies point inward only: client and server may import @blico/shared,
// but @blico/shared must never import from either. Everything here is pure —
// no DOM, no renderer, no network, no clock.
export * from "./version";
export * from "./terrain";
export * from "./sim";
export * from "./protocol";
