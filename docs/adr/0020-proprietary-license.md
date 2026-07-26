# 20. Proprietary license

- **Status:** Accepted
- **Date:** 2026-07-26

## Context

Blico 2 is a personal commercial project. Third-party assets are used, so their
licences have to be compatible with a proprietary work and have to be recorded
where someone will actually find them.

## Decision

The codebase is **proprietary, all rights reserved** (`LICENSE`).

Third-party assets are only admitted if they permit commercial use in a proprietary
work, and each asset directory carries a `CREDITS.md` naming the source, the author
and the licence. Currently:

| Assets | Licence | Notes |
| --- | --- | --- |
| Music (11 tracks, `public/audio/`) | Pixabay Content License | Commercial use permitted, attribution not required — credited as courtesy |
| MedievalSharp (`public/fonts/`) | SIL OFL 1.1 | Self-hosted latin subset, no CDN |
| Low-poly models (`public/models/`) | CC0 / CC-BY per pack | Per-file attribution in `CREDITS.md` |

Fonts are **self-hosted**, never loaded from a CDN — a third-party font request
leaks every user's IP to that CDN.

## Consequences

- No obligation to publish source.
- Every asset's provenance is recorded next to it, so an audit is a directory
  listing rather than an archaeology project.
- A CC-BY asset carries an attribution obligation that must survive into the shipped
  build; `CREDITS.md` has to be surfaced in-product, not just in the repo.
- Contributions from others would need a CLA. Not currently relevant.

## Known limitations

- `CREDITS.md` files are not yet surfaced anywhere in the UI. A credits screen is
  required before any public release that includes CC-BY assets.
