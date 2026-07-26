# 19. UI text is not user-selectable

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

An RTS is played with drag-selection and rapid clicking over the whole window. With
default browser behaviour, a drag that starts on a HUD label highlights the text,
and a double-click selects a word — both of which look like bugs and neither of
which the player wanted.

The predecessor decided this in its own ADR 0008 and the rule held. It also left one
gap: the opt-back-in class `.selectable` was applied in exactly one place (the lobby
code, which players need to copy) and never to the chat log, even though its own ADR
had anticipated chat needing it.

## Decision

`body` sets `user-select: none`. Elements that genuinely need selection opt back in:

```css
input, textarea, [contenteditable="true"], .selectable { user-select: text; }
```

`.selectable` is required on anything a user will want to copy. Concretely for this
project: map names, seeds, the bake hash, lobby codes, and chat.

The rule is enforced by convention plus this ADR. The stylesheet cites the ADR
number at the rule.

## Consequences

- Drag-select and rapid clicking behave like a game, not like a document.
- Copying text requires deliberate opt-in, which is easy to forget — as the
  predecessor's chat log demonstrates.
- Selection is also how a user copies an error message. Anything diagnostic —
  hashes, seeds, failure text — must be `.selectable`.

## Known limitations

- No automated check that copy-worthy content carries `.selectable`. A review habit,
  not a test.
- `user-select: none` does not prevent programmatic selection, so a future
  "copy to clipboard" button is unaffected and is arguably the better answer for
  hashes and seeds.
