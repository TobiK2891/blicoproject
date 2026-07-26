/**
 * Integer min-heap for the A* open set.
 *
 * ## Why the ordering is total, and why it is all integers
 *
 * Two peers must pop nodes in exactly the same sequence, or their searches diverge and
 * they disagree about a path — a desync that only shows up when a unit walks near an
 * obstacle. Two properties give that for free:
 *
 * 1. **Everything compared is an int32.** Costs are octile 10/14, so `g`, `f` and `h`
 *    are exact integers. There is no `√2`, no float accumulation, and therefore no
 *    argument to have about IEEE-754. The predecessor used `Math.hypot` for its
 *    heuristic — the one function CLAUDE.md invariant 4 singles out as not
 *    bit-specified — inside determinism-critical code.
 * 2. **The order is TOTAL**: `f` ascending, then `h` ascending, then node index
 *    ascending. Without the final tie-break, two equal-cost nodes could pop in either
 *    order depending on incidental heap shape. The `h` tie-break is not just for
 *    determinism — steering ties toward the goal measurably cuts expansions on open
 *    terrain, which is most of this map.
 *
 * Lazy deletion, no decrease-key: a better route to an already-queued node pushes a
 * second entry, and the stale one is skipped when popped because the node is closed by
 * then. That trades a little memory for a much simpler structure.
 */

/** Growth factor when the arrays fill. */
const GROWTH = 2;

export class IntHeap {
  /** Parallel arrays rather than objects: no allocation per push, no GC pressure. */
  private f: Int32Array;
  private h: Int32Array;
  private node: Int32Array;
  private count = 0;

  constructor(capacity = 1024) {
    this.f = new Int32Array(capacity);
    this.h = new Int32Array(capacity);
    this.node = new Int32Array(capacity);
  }

  get size(): number {
    return this.count;
  }

  clear(): void {
    this.count = 0;
  }

  /** True when `a` must pop before `b`. The total order lives here, in one place. */
  private before(ai: number, bi: number): boolean {
    const fa = this.f[ai]!;
    const fb = this.f[bi]!;
    if (fa !== fb) return fa < fb;
    const ha = this.h[ai]!;
    const hb = this.h[bi]!;
    if (ha !== hb) return ha < hb;
    return this.node[ai]! < this.node[bi]!;
  }

  private swap(a: number, b: number): void {
    const f = this.f[a]!;
    const h = this.h[a]!;
    const n = this.node[a]!;
    this.f[a] = this.f[b]!;
    this.h[a] = this.h[b]!;
    this.node[a] = this.node[b]!;
    this.f[b] = f;
    this.h[b] = h;
    this.node[b] = n;
  }

  private grow(): void {
    const capacity = this.f.length * GROWTH;
    const f = new Int32Array(capacity);
    const h = new Int32Array(capacity);
    const node = new Int32Array(capacity);
    f.set(this.f);
    h.set(this.h);
    node.set(this.node);
    this.f = f;
    this.h = h;
    this.node = node;
  }

  push(node: number, f: number, h: number): void {
    if (this.count === this.f.length) this.grow();
    let i = this.count++;
    this.f[i] = f;
    this.h[i] = h;
    this.node[i] = node;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!this.before(i, parent)) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  /** Pop the smallest node index, or -1 when empty. */
  pop(): number {
    if (this.count === 0) return -1;
    const top = this.node[0]!;
    this.count--;
    if (this.count > 0) {
      this.f[0] = this.f[this.count]!;
      this.h[0] = this.h[this.count]!;
      this.node[0] = this.node[this.count]!;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        if (left >= this.count) break;
        const right = left + 1;
        let child = left;
        if (right < this.count && this.before(right, left)) child = right;
        if (!this.before(child, i)) break;
        this.swap(i, child);
        i = child;
      }
    }
    return top;
  }
}
