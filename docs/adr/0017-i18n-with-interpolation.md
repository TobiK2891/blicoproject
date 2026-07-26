# 17. i18n from the start, with interpolation and pluralisation

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

The predecessor shipped English and German from day one and that was clearly right —
retrofitting i18n means touching every string in the codebase.

It also made one decision that did not survive contact with a numeric UI. Its `t()`
took **no parameters**: no interpolation, no pluralisation. Every sentence
containing a value was assembled at the call site with a template literal, e.g.
`` `${t("game.res.wood")}: ${n}` ``. That works for labels. It does not work for
sentences, and German is where it breaks first: the language inflects for case and
gender, so a sentence stitched from fragments cannot be translated correctly — the
translator never gets to see the whole sentence.

The map creator is full of numbers: metres of relief, percentages of land, counts of
rivers, spawn separations.

## Decision

We keep the predecessor's mechanism, which was sound:

- `@solid-primitives/i18n`, `flatten` + `translator`, dictionary swap as a
  `createMemo` so switching language re-renders reactively with no page reload;
- `en.ts` exports `Dictionary` and `de.ts` is declared as that type, so German
  cannot silently drift out of sync — a missing key is a type error;
- locale resolution `localStorage` → `navigator.language` → English, every storage
  access individually try/caught for private-browsing mode.

And we add what it lacked:

- **`t(key, params)` with named placeholders**, so a translator sees the whole
  sentence with its slots.
- **`Intl.PluralRules`** for count-dependent forms.
- **`Intl.NumberFormat`** for numbers and units, so a thousands separator is a
  decimal comma in German without any call site knowing that.

Two fixes to the predecessor's implementation, both found in its code:

- `<html lang>` was only corrected on the first manual language switch, so a
  German-by-default visitor was served `lang="en"` until they clicked something. It
  is now synchronised at startup.
- Three `aria-label` values were hardcoded English. They go through `t()`.

## Consequences

- Sentences are translatable as sentences.
- Numbers and plurals are correct per locale without per-call-site special casing.
- The provider is a little more code, and `t()` now has two call shapes.
- Both dictionaries still ship in the main bundle. Fine at this size; lazy loading is
  a later optimisation, not a design change.
- Only 27 of the predecessor's 486 keys were shell strings; the other 459 described
  a Catan-like island economy and are not carried over.

## Known limitations

- Keys are typed loosely (`t(key: string)`), as in the predecessor. A missing key
  falls back to the key itself, which is visible but not a compile error. A typed
  key union is possible and was deliberately deferred there too.
- No RTL support and no locale-aware date formatting yet; neither is needed.
