# Design standard

The dock is the product's only screen. Everything it looks like comes from one
place, so a new control looks like the rest without anyone remembering how.

## A new screen or control in ten lines

1. Draw it into a mock first (`docs/mocks/`: the v1.1 dock is `dock-v1.1.html`,
   translated in `dock-v1.1-spec.md`); get it approved.
2. Values come from `extension/kit/tokens.js` only: colours (and their tints),
   spacing, radius, fonts, shadows, motion, sizes, z-index. Need a new one?
   Add it there first.
3. CSS reads them as variables (`var(--c-focus)`, `var(--s-2)`, `var(--r-m)`,
   `var(--m-fast)`), set by `applyTokens()`; JS reads `tokens.*` directly.
4. Reuse the components below before inventing one.
5. Text: one status line plus at most one dim `.sub` line under it.
6. Sizes the host frame needs (widths, heights) come from `tokens.dock`, never
   from measuring the current layout (a retracted frame measures tab-sized).
7. In-page UI (strip, dock host, outline) lives in a closed shadow root,
   `all: initial`.
8. Dark only. Red (`rec`) means recording, nothing else; amber (`stall`) means
   paused or stuck; green (`covered`) means recorded or done; blue (`focus`)
   means a direct copy or progress.
9. Run `npm run check`: it fails on any colour literal or raw `font-family`
   outside `kit/tokens.js`.
10. Add or extend an e2e scenario that presses the new control with a real click.

## Components

| Component | Classes | Rule |
|---|---|---|
| Section label | `.sec`, `.sec-t` | Uppercase, dim, `f-s`; an optional `.link` on the right. |
| Card | `.card` (`.open`, `.rec`), `.card-head`, `.card-body` | One per playback; one open at a time; a recording card has the red left edge. Updated in place, never rebuilt. |
| Pill | `.pill` (`.rec`, `.pause`, `.ready`, `.done`, `.fast`) | Tinted background in the state's colour, `f-xs` bold caps. State first, then DIRECT. |
| Thumbnail | `.thumbwrap`, `.thumb`, `.dur` | `tokens.thumb` size, length badge bottom-right in mono. |
| Mini coverage line | `.mini` | 3 px, under a card header, same spans as the big bar. |
| Coverage bar | `.bar`, `.scale`, `.gaps` | 8 px pill; gaps listed with "go fill". |
| Direct-copy box | `.dc`, `.dc-head`, `.srcs`, `.src` | Dashed, blue wash, inside the card it copies; one row per source when there are several. |
| Save row | `.job` (`.stuck`, `.done`, `.failed`), `.jbar` (`.busy`) | One per save inside its card; % while measurable, sliding bar while not; amber when stuck. |
| Note | `.note` | A boxed dim sentence for "why" (keep-alive, auto-save skipped). |
| Row card | `.list li` | Other tabs and unfinished recordings: thumb or pill, name, dim line, small buttons. |
| Page outline | `reddot-outline` | `tokens.outline`; shown while a card header is hovered. |
| Text field | `.field` > `.nm`, `.undo` | Same box as `.select` (28px, `--c-button`, `--c-line`, `--r-s`); focus = `--c-focus` border + 3px `--c-focusSoft` ring; an optional ↺ inside the right end (22px, dim, only when it would change something); a dim `.sub` line under it for what ↺ brings back. A grid row like Speed/Output. |
| Link menu | `.cmenu`, `.mi` | Under its row, full width; a dim heading line, then one row per choice (bold label, dim address). Only when there is more than one choice. |

## The checker

`scripts/check-standard.mjs` (`npm run check`) runs its own selftest first,
then scans `extension/` (vendor excluded). Exception marker, on the line
itself, with the reason: `/* standard-ok: <why> */`. Debt baseline: zero;
it may not rise.
