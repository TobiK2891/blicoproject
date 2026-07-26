# 1. Record architecture decisions

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Blico 2 rebuilds the engine of its predecessor (`../Blico`) from scratch. The
predecessor kept 28 ADRs and they proved their worth — most of the non-obvious
decisions in that codebase are still legible years later because the reasoning
sits next to the code.

It also showed one clear gap: 28 numbered files with **no index**. Finding
whether a topic had already been decided meant grepping the directory, and no
ADR was ever marked superseded even where a later one plainly overrode it.

## Decision

We keep ADRs as short Markdown files in `docs/adr/`, numbered sequentially, in
Michael Nygard's format: Status, Date, Context, Decision, Consequences, and an
optional "Known limitations".

Beyond the predecessor's practice:

- **`docs/adr/README.md` is an index table** — number, title, status, date and
  supersession links. It is updated in the same commit as the ADR.
- **`docs/adr/0000-template.md`** is the starting point for a new record.
- An ADR is **immutable once accepted**. A reversal is a NEW ADR, and the old one
  gets its status changed to `Superseded by …` — the only edit ever made to an
  accepted ADR.
- **Code cites ADR numbers** in comments where a decision is non-obvious from the
  code itself. Those citations are load-bearing: renumbering an ADR breaks them.

## Consequences

- Decisions are discoverable in version control, next to the code they govern.
- The index makes "has this been decided?" a five-second question.
- Citations from code to ADR mean the numbering cannot be casually reshuffled.
- It costs discipline: an architectural decision without an ADR is a decision
  that will be re-litigated.
