# Design standard

RedDot has three surfaces: the dock (a floating window on the page), the
sight (the highlight on a video), and the hub page (Active, Unfinished,
History, Settings). Everything they look like comes from one
place, so a new control looks like the rest without anyone remembering how.
The visual reference is the approved round-B mock, `docs/mocks/round-b.html`;
for calls, `docs/mocks/calls.html`.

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
| Status pill | `.pill` (`.rec`, `.pause`, `.held`, `.rough`, `.ready`, `.done`, `.fast`, `.caught`, `.call`) | Tinted background in the state's colour, `f-xs` bold caps. AUDIO first on a sound-only card (plain, like DRM: it says what kind of playback it is), then the state, then DIRECT or CALL (both in the accent: they say what it is, not how it goes). |
| Thumbnail | `.thumbwrap`, `.thumb`, `.dur` | `tokens.thumb` size (phone 60 × 34), length badge bottom-right in mono. |
| Cover thumbnail | `.athumb`, `.acover` | A sound-only card keeps the same 16:9 slot, so every card's text lines up: the square cover sits in the middle on a blurred, darkened copy of itself. No cover: the ♪ placeholder. |
| Coverage bar | `.bar`, `.scale`, `.gaps` | 8 px pill; gaps listed with "go fill". With Trim on: two handles, the selection, typed times, Set to now, Save part, part chips. It is also the video's seek bar: a 2 px white line (`.skph`) shows where the page's video is, never a knob, so it hides no part of the bar; click or drag anywhere off the handles and the video goes there, hover shows a fainter line with the time (`.skhov`). Scrubbing never presses play. Before Record a video with a length gets the same bar, plain grey, "Not recorded yet"; Settings › Dock › Playback controls on cards (on by default) turns the bar's seeking, Controls and that plain bar off together. |
| Controls row | `.ctlbtn`, `.seekctl`, `.skips`, `.gorow` | Under the coverage bar, behind a `Controls ▾` gbtn at the end of the "recorded" line; open or closed is remembered. One even row of seven gbtns: ←10 ←5 ←1 ▶/❚❚ 1→ 5→ 10→ (arrow + seconds, mono). Under it "Go to" and a `.tin` showing where the video is; type a time, Enter goes there, a bad time flashes red. Play is off while Auto drives the video. |
| Info button | `.ibtn`, `.note` | A 15 px round "i" right after a grid label; opens a `.note` across the grid's full width under that row, and closes it again. Says what the control does in this card's way of recording, in two short paragraphs at most. Accent while open. |
| Rough parts | `.rough-box` | Amber box: what looks rough, and that a re-pass is optional. |
| Locked playback | `.btn`, `.note` | Locked (DRM) sound: the record button becomes a plain `.btn` "Continue anyway" (never the red or violet record style, so the risky choice never looks like the default), with the use-it-responsibly `.note` under it. No direct-copy box. Locked video keeps its greyed record button. |
| Direct-copy box | `.dc` | Dashed, accent wash, inside the card it copies. |
| Folding block | `.loose` (`.open`), `.fold`, `.cb` | A section label that opens and closes its list: label, count, the cards' arrow. Opens with the cards' grid-rows motion. Folding is kept once the user has chosen. |
| Image grid | `.ibar`, `.igrid`, `.itile` (`.busy`, `.done`, `.small`), `.iget`, `.isz`, `.ikind` | "Images on this page · n" is a folding block under Also found: folded on a page with players, open on a page with none. Nothing is picked: everything is at the top, so nothing needs a scroll. First a row of compact controls: `.btn.small.acc` "↓ Download all n" (every tile shown; the small ones only while they're shown), the "+ n small" chip, and a dim right-aligned "Biggest first" line. Under it, a dim "All go to … one to …" line. Then three square tiles a row, biggest first, each tile one button that saves its picture: the picture cropped to fill, SVG, BG or CANVAS top-left in `f-xs` caps, the size it saves at bottom-right in mono like `.dur`, and a 20 px round `.iget` badge top-right. The badge shows ↓, then a turning ring while saving (`.busy`), then ✓ on accent once saved (`.done`, kept while the page is open; the tile's border turns accent). A ✓ tile clicked again saves again. Under 150 px on either side is hidden behind the chip. (Until 2026-12-20: ticks, Pick all, and one Save button under the grid, a long scroll away on a page of pictures.) |
| Image Save chip | `reddot-imgsave` | In Hover mode, on the page: the image under the pointer gets the Sight's outline and a 26 px pill at its top-right corner inside the image: the red dot, "Save", the size in dim mono. Dark glass, never covers more than the corner, and page clicks off it still reach the page. On a phone it appears on press-and-hold. |
| Found-copy row | `.list li.ur`, `.thumb.q`, `.pill` (`.maybe`) | A direct copy no video could be matched to: first frame (or ♪, ▶, ? when there is none), length and quality in bold, one pill saying what is off about it, its site. Amber only for "may not be a video". Its save row sits under it. |
| Record button | `.btn.rec`, `.btn.rec.catch`, `.swap` | Starts a recording. Red with a dot when it films the picture ("Record"); violet with a ring and dot when it catches the site's own video ("Catch video"). The label and colour follow the way it will record, and swap with `popIn` when the user switches. |
| Continue row | `#continueRow`, `.link` | Under the Record button when the video has an unfinished recording: "An unfinished recording of this video exists. start over instead". Start over starts nothing and deletes nothing: the button becomes a fresh Record (or Catch video), the line says "New recording. The unfinished one (12:30) is replaced when you press Record. continue instead", and the old one goes only when Record is pressed. (Until 2026-12-20 Start over began recording at once.) |
| Save row | `.job` (`.stuck`, `.done`, `.failed`) | One per save inside its card; % while measurable, sliding bar while not; amber when stuck. |
| Processing row | `.prow` (`.stuck`, `.done`, `.failed`), `.pshot`, `.ptop`, `.pline` | A save by itself, whatever tab it is from: picture, name and % on top, then what it is doing, its bar and one button (Cancel, Show, or Try again with ✕ beside it). Built by `kit/processing.js` for the dock and the hub alike, updated in place. Saved stays a minute; failed stays until tried again or dismissed. A save waiting its turn (big ones go two at a time on a computer, one on a phone) says "Waiting: 2 saves ahead" (`waitingText`; in a private window it adds why), has no bar, and its title explains the turns. |
| Processing strip | `.proc` (`.open`), `.fold` | The dock's list of processing rows, pinned between the list and the footer and hidden when empty. Folds to one line that says how far it is; at most 176 px or 18% of the dock tall, then it scrolls, so the open card keeps the room. |
| Pane head | `.ph`, `.phr` | The pane's title on the left; on the right its dim line, then at most one small action (`.btn.small`): the History search, Free up space on Recordings. On a phone the title moves to the top bar and the right side keeps the line and the action. |
| Hub section | `.asec`, `.plist`, `.usub` | A heading with a count over a box of rows. The Recordings tab is made of them, in this order: Record a call in an app (when asked), Recording now, Building, Downloading, Unfinished (with its dim `.usub` line: how long they are kept). Not shown when it has nothing in it. (Until 2026-12-20 Unfinished was a tab of its own and the rest was "Active".) |
| Hub live card | `.lcard` (`.paused`), `.lhead`, `.lstat`, `.lcov`, `.lnote`, `.ljob` | One per recording running in any tab, two a row (one on a phone). It says what the dock's card says, in the same words (`kit/rec-status.js`), from the recorder's own status: name, the state pill, size and how much is recorded; where it is; the dot and status line; the coverage bar with rough parts and stalls in the dock's colours, and its scale (no seeking and no Trim: those stay in the dock); recorded, the first gap, codec; the notes; its save's own line (building %, ✓ Saved · file, failed). Then Go to tab, Save now ("Saving…" while one runs) and Stop. Stop and Save now go through the recorder in its tab, as the dock's do; a stopped card moves to Unfinished at once. Before the first status arrives it shows what the store knows (recorded, plain bar). Amber left edge while paused. |
| Call card | `.callsec`, `.card`, `.levels`, `.microw`, `.saverow` | A playback card for a whole call, in its own section above the playbacks and open by default. Same head, pills, grid and red edge as any card; its own parts are the ask-first box, the meters and the mic row. In the hub it is an `.lcard.call`. Shared CSS: `kit/call.css`. |
| Ask-first box | `.askfirst` (`.agreed`) | The reminder before a call records. Open once: one bold line, the country with its law link, one dim line, I agree. After that one line for good. It sits in the card it belongs to, never over the page, and holds back only the button it is about. |
| Step box | `.steps`, `.step` (`.done`, `.now`), `.why` | A short numbered path for a click the browser insists on. Amber left edge (needs attention). Done steps ticked and dim; the current one bold, saying exactly where to click (it adapts: toolbar, the puzzle-piece menu, or the right-click menu), an optional dim shortcut line; one dim line saying why; Cancel. It replaces the button it continues, inside the card it belongs to. The toolbar icon says GO meanwhile. |
| Picture row | `.viewrow`, `.seg`, `.chip` (`.on`, `.off`) | In a call card's grid: Picture is a two-way `.seg` (Whole call, ⌖ Focus) with the Follow share chip beside Whole call, and one dim line saying what is recorded now. People is a row of chips ("Person n ✕", dimmed `.off` while that picture can't be seen) ending in + Add, at most four. Focus and + Add pick on the page: the dock steps aside, the highlight follows the pointer over pictures, a click picks, Esc cancels, and nothing reaches the call meanwhile. The pill's time gets ⌖ while focused. |
| Sound meter | `.levels`, `.lv` (`.off`) | 6 px bar in `covered`: how loud, 0 to -60 dB. Only beside something being recorded, as proof its sound goes into the file. Empty while paused or off. |
| Switch row | `.microw`, `.tgl` (`.on`) | A small toggle in a card with its state in words beside it ("Off. Only the others are recorded."). Settings use `.tg`. |
| Compact button | `.gbtn`, `.btn.small` (`.acc`, `.primary`) | Replaces underlined text links. |
| Chip | `.chip` (`.on`) | A setting you flip in place (Hold, Auto-record) or a filter. |
| Menu | `.pop`, `.pop-h`, `.opt`, `.pop-sep`, `.paste` | Scales in from its anchor; a dim heading, one row per choice (bold label, dim address), an optional paste-a-link row. Only when there is more than one choice. |
| Toast | `.toast` | One line, bottom centre, 2.6–2.8 s. |
| Sight | `reddot-outline` (`.hl`, `s-*`, `a-*`) | Style × animation, every pair valid. Dashed inner frame on by default, no dimming by default, a tag above (inside when there is no room). |
| Hub frame | `.hub`, `.hub-top`, `.tabs`, `.tabline`, `.pane` | Three tabs: Recordings, History, Settings (`#now` and the old `#unf` both open Recordings, `#unf` at its Unfinished section). Computer: tabs with a sliding underline. Under 720 px: a title bar with a back arrow, tabs evenly spaced at the bottom, settings as a list you tap into. |
| Setting row | `.group`, `.srow`, `.txt`, `.ctl`, `.tg`, `.seg`, `.select` | Title, one dim line, the control on the right. Additive switches are toggles; one-of choices are segmented. |
| Space used | `.space`, `.sp-rec`, `.sp-hist`, `#spaceHeld` | Settings › Storage & history: the bar (recordings, history), the line of what they take, and a second dim line of what RedDot holds besides them (built files kept for Try again, leftover pieces, the room left, "in this private window" there). Then Free up space, Clear unfinished, Clear history. Free up space never deletes a recording and says what it freed in a toast ("Freed 300 MB · room for 14 GB more"; with nothing hidden, which unfinished recordings hold the room). The same action sits atop the Recordings tab and on the dock's low-room note (wording in `kit/rec-status.js`). |
| Name-part chip | `.srow.stack`, `.nparts`, `.npart`, `.nex` | An ordered list the user builds: one chip per part, ‹ and › move it a place (greyed at the ends, focus stays on the arrow), ✕ takes it out, + Add opens a menu of every part with a tick on the ones in use. The menu stays open while picking. A live example sits under the chips. Never by dragging. Four lists, in this order: a video with a name, a video without a name, audio (parts join with " - "), an image. |
| Signature About | `vendor/signature-about` | The maker's card, ported unchanged from the skill; RedDot maps its palette into the card's nine variables and never restyles it. |

## The checker

`scripts/check-standard.mjs` (`npm run check`) runs its own selftest first,
then scans `extension/` (vendor excluded). Exception marker, on the line
itself, with the reason: `/* standard-ok: <why> */`. Debt baseline: zero;
it may not rise.

It fails on:

- a colour literal or a raw font stack anywhere but `kit/tokens.js`;
- **one class, two parts.** A class with a rule of its own at the top of a
  stylesheet (`.info { … }`) styles everything that carries it, so it may be
  the first class of one part only. Used as an extra class on another part
  (`sub info`), that part takes the first one's look. Both bugs it was made
  for came that way: an Unfinished row drawn as a 15 px circle, and the
  stall card's Keep waiting button hidden as a 2 px line. A class meant to
  go on anything (`.sub`, `.ph-only`) carries the marker on its rule's line.
  New part, new name: check `grep -rn "<name>" extension/` first.
