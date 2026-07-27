// The wire protocol.
//
// Read order: ids (codes and colours) → limits (every bound, in one place) → handshake (the
// three-depth version gate) → lobby/commands/snapshot (payload shapes) → messages (the two unions).
//
// Validated at exactly two places: `server/net/dispatch.ts` and `client/net/socket.ts`. Nothing
// downstream re-parses, and nothing casts across the boundary.
export * from "./ids";
export * from "./limits";
export * from "./handshake";
export * from "./commands";
export * from "./lobby";
export * from "./snapshot";
export * from "./messages";
