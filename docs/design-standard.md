# Design standard

RedDot has three surfaces: the dock (a floating window on the page), the
sight (the highlight on a video), and the hub page (Active, Unfinished,
History, Settings). Everything they look like comes from one
place, so a new control looks like the rest without anyone remembering how.
The visual reference is the approved round-B mock, `docs/mocks/round-b.html`.

## A new screen or control in ten lines

1. Draw it into a mock first (`docs/mocks/`: round B is `round-b.html`) and get
   it approved. A mock of a screen that exists keeps every control on it.
2. Values come from `extension/kit/tokens.js` only: colours (and their tints),
   spacing, radius, fonts, shadows, motion and easing, window geometry, hold
   times, z-index. Need a new one? Add it there first.
3. CSS reads them as variables (`var(--c-accent)`, `var(--s-2)`, `var(--r-m)`,
   `var(--m-fast)`, `var(--e-spring)`), set by `applyTokens()`; the
   Appearance settings layer on top through `applyTheme()` (`kit/theme.js`).
   JS reads `tokens.*` directly.
4. Reuse the components below before inventing one.
5. Text: one status line plus at most one dim `.sub` line under it.
6. In-page UI (dock host, sight, strip, guides) lives in a closed shadow root,
   `all: initial`, and never takes the page's pointer unless it is a control.
7. Colour meanings: red (`rec`) means recording and never changes with the
   palette; amber (`stall`) means paused, stuck or needs attention; green
   (`covered`) means recorded or done; the accent (the palette, `accent`)
   means focus, progress, direct copies, toggles and the highlight.
8. Light and dark both: every colour has its light value in `tokens.light`;
   test a new surface in both, and with Animations set to Reduced and Off.
9. Run `npm run check`: it fails on any colour literal or raw `font-family`
   outside `kit/tokens.js` (named colours like `black` are allowed).
10. Add or extend an e2e scenario that presses the new control with a real click.

## Motion

| Token | Use |
|---|---|
| `--m-fast` | hover, press, colour changes |
| `--m-med` | toggles, tab underline, panes, the pill |
| `--m-slow` | cards arriving (staggered by `--i` × 35–45 ms), the window springing in |
| `--e-spring` | things that land: the window, toggles, the pill |
| `--e-out` / `--e-emph` | things that slide or scale in: panes, menus |

The Animations setting (Full, Reduced, Off) sets `motion-reduced` or
`motion-off` on the root. Full plays as Reduced when the system asks for less
motion. Reduced drops arrivals and lifts; Off drops every animation and
transition. The sight's own animations (lock on, sweep, pulse) are the
setting's subject, so they stay on under Reduced.

## Components

| Component | Classes | Rule |
|---|---|---|
| Window | `.win`, `.wbar`, `.rz` | Floating, drag by the bar, resize from every edge and corner (touch: four corner grips; edges move it). Geometry in screen pixels, so page zoom never shrinks it. Snaps to edges and corners within 28 px, with guides. Double-click (double-tap) puts it back. |
| Pill | `.mpill` | The minimised window: red dot, RedDot / REC / PAUSED, time, progress ring, open arrow. Takes the dock's scale. Drags by exactly the drag. |
| Section label | `.sec`, `.sec-t` | Uppercase, dim, `f-s`, 10 px above its first entry; an optional compact button on the right. |
| Card | `.card` (`.open`, `.rec`, `.lit`), `.card-head`, `.cb` | One per playback; one open at a time; a recording card has the red left edge. Updated in place, never rebuilt. Opens with a grid-rows expand. |
| Status pill | `.pill` (`.rec`, `.pause`, `.held`, `.rough`, `.ready`, `.done`, `.fast`, `.caught`) | Tinted background in the state's colour, `f-xs` bold caps. State first, then DIRECT. |
| Thumbnail | `.thumbwrap`, `.thumb`, `.dur` | `tokens.thumb` size (phone 60 × 34), length badge bottom-right in mono. |
| Coverage bar | `.bar`, `.scale`, `.gaps` | 8 px pill; gaps listed with "go fill". With Trim on: two handles, the selection, typed times, Set to now, Save part, part chips. |
| Rough parts | `.rough-box` | Amber box: what looks rough, and that a re-pass is optional. |
| Direct-copy box | `.dc` | Dashed, accent wash, inside the card it copies. |
| Folding block | `.loose` (`.open`), `.fold`, `.cb` | A section label that opens and closes its list: label, count, the cards' arrow. Opens with the cards' grid-rows motion. Folding is kept once the user has chosen. |
| Found-copy row | `.list li.ur`, `.thumb.q`, `.pill` (`.maybe`) | A direct copy no video could be matched to: first frame (or ♪, ▶, ? when there is none), length and quality in bold, one pill saying what is off about it, its site. Amber only for "may not be a video". Its save row sits under it. |
| Record button | `.btn.rec`, `.btn.rec.catch`, `.swap` | Starts a recording. Red with a dot when it films the picture ("Record"); violet with a ring and dot when it catches the site's own video ("Catch video"). The label and colour follow the way it will record, and swap with `popIn` when the user switches. |
| Save row | `.job` (`.stuck`, `.done`, `.failed`) | One per save inside its card; % while measurable, sliding bar while not; amber when stuck. |
| Processing row | `.prow` (`.stuck`, `.done`, `.failed`), `.pshot`, `.ptop`, `.pline` | A save by itself, whatever tab it is from: picture, name and % on top, then what it is doing, its bar and one button (Cancel, Show, or Try again with ✕ beside it). Built by `kit/processing.js` for the dock and the hub alike, updated in place. Saved stays a minute; failed stays until tried again or dismissed. |
| Processing strip | `.proc` (`.open`), `.fold` | The dock's list of processing rows, pinned between the list and the footer and hidden when empty. Folds to one line that says how far it is; at most 176 px or 18% of the dock tall, then it scrolls, so the open card keeps the room. |
| Hub section | `.asec`, `.plist` | A heading with a count over a box of rows (the Active tab). Not shown when it has nothing in it. |
| Compact button | `.gbtn`, `.btn.small` (`.acc`, `.primary`) | Replaces underlined text links. |
| Chip | `.chip` (`.on`) | A setting you flip in place (Hold, Auto-record) or a filter. |
| Menu | `.pop`, `.pop-h`, `.opt`, `.pop-sep`, `.paste` | Scales in from its anchor; a dim heading, one row per choice (bold label, dim address), an optional paste-a-link row. Only when there is more than one choice. |
| Toast | `.toast` | One line, bottom centre, 2.6–2.8 s. |
| Sight | `reddot-outline` (`.hl`, `s-*`, `a-*`) | Style × animation, every pair valid. Dashed inner frame on by default, no dimming by default, a tag above (inside when there is no room). |
| Hub frame | `.hub`, `.hub-top`, `.tabs`, `.tabline`, `.pane` | Computer: tabs with a sliding underline. Under 720 px: a title bar with a back arrow, tabs evenly spaced at the bottom, settings as a list you tap into. |
| Setting row | `.group`, `.srow`, `.txt`, `.ctl`, `.tg`, `.seg`, `.select` | Title, one dim line, the control on the right. Additive switches are toggles; one-of choices are segmented. |
| Name-part chip | `.srow.stack`, `.nparts`, `.npart`, `.nex` | An ordered list the user builds: one chip per part, ‹ and › move it a place (greyed at the ends, focus stays on the arrow), ✕ takes it out, + Add opens a menu of every part with a tick on the ones in use. The menu stays open while picking. A live example sits under the chips. Never by dragging. |
| Signature About | `vendor/signature-about` | The maker's card, ported unchanged from the skill; RedDot maps its palette into the card's nine variables and never restyles it. |

## The checker

`scripts/check-standard.mjs` (`npm run check`) runs its own selftest first,
then scans `extension/` (vendor excluded). Exception marker, on the line
itself, with the reason: `/* standard-ok: <why> */`. Debt baseline: zero;
it may not rise.
