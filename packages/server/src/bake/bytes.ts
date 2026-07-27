/**
 * Node `Buffer` → plain `ArrayBuffer`.
 *
 * Two reasons this is a function rather than `buffer.buffer`:
 *
 * 1. A `Buffer` is usually a VIEW onto a larger pooled allocation, so its `.buffer` contains other
 *    people's bytes. Handing that to `decodeBake` would decode whatever happened to be adjacent.
 * 2. Current `@types/node` types `.buffer` as `ArrayBuffer | SharedArrayBuffer`, which no
 *    `ArrayBuffer` parameter accepts — and casting the union away would paper over point 1.
 *
 * Copying is O(n) on a few hundred kilobytes, once per bake, and removes both problems.
 */
export function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const out = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(out).set(buffer);
  return out;
}
