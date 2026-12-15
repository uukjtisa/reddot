// Generates docs/mocks/dock-v1.1-spec.md: the mock-to-code translation spec
// for the approved v1.1 dock mock. Every citation (line numbers) is read off
// the mock and the built files by this script, never typed by hand, so it is
// re-run whenever either changes.
// Run: node scripts/mock-spec.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const MOCK = 'docs/mocks/dock-v1.1.html';
const OUT = 'docs/mocks/dock-v1.1-spec.md';
const read = (p) => readFileSync(root(p), 'utf8').split('\n');
const mock = read(MOCK);
const built = {
  css: ['extension/dock/dock.css', read('extension/dock/dock.css')],
  html: ['extension/dock/dock.html', read('extension/dock/dock.html')],
  js: ['extension/dock/dock.js', read('extension/dock/dock.js')],
  tokens: ['extension/kit/tokens.js', read('extension/kit/tokens.js')],
};

const lineOf = (lines, needle, from = 0) => {
  for (let i = from; i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return null;
};
const cite = (file, lines, needle) => {
  const n = lineOf(lines, needle);
  if (!n) throw new Error(`not found in ${file}: ${needle}`);
  return `\`${file}:${n}\``;
};
const m = (needle) => cite(MOCK, mock, needle);
const b = (kind, needle) => cite(built[kind][0], built[kind][1], needle);

// Part -> [mock anchor, built anchors...]
const PARTS = [
  ['P3 Header', 'data-part="P3 Header"', [['html', 'id="head"'], ['css', '.head {'], ['js', 'function renderCards']]],
  ['P4 List header', 'data-part="P4 List header"', [['html', 'id="listTitle"'], ['css', '.sec-t {'], ['js', 'setText($(\'listTitle\')']]],
  ['P5 Open card', 'data-part="P5 Open card"', [['css', '.card.open {'], ['js', 'function renderCards']]],
  ['P6 Card header', 'data-part="P6 Card header"', [['css', '.card-head {'], ['js', 'function makeCard']]],
  ['P7 Coverage', 'data-part="P7 Coverage"', [['html', 'id="coverage"'], ['css', '.bar {'], ['js', 'function renderCoverage']]],
  ['P8 Settings', 'data-part="P8 Settings"', [['html', 'class="grid"'], ['css', '.grid {'], ['js', 'function renderControls']]],
  ['P9 Actions', 'data-part="P9 Actions"', [['html', 'id="actions"'], ['js', 'function renderActions']]],
  ['P9b Record', 'data-part="P9b Record"', [['css', '.btn.rec {'], ['js', 'Continue recording (']]],
  ['P10 Auto-save note', 'data-part="P10 Auto-save note"', [['html', 'id="autoNote"'], ['js', 'Not saved automatically']]],
  ['P11 Direct copy', 'data-part="P11 Direct copy"', [['html', 'id="dc"'], ['css', '.dc {'], ['js', 'function renderDirect']]],
  ['P11b Several copies', 'data-part="P11b Several copies"', [['html', 'id="dcRows"'], ['css', '.src {'], ['js', 'copies found for this video']]],
  ['P12 Saves', 'data-part="P12 Saves"', [['html', 'id="jobs"'], ['css', '.job {'], ['js', 'function updateJobRow']]],
  ['P13 Folded card', 'data-part="P13 Folded card"', [['css', '.card {'], ['js', 'function updateCard']]],
  ['P14 Loading card', 'data-part="P14 Loading card"', [['js', "'LOADING'"]]],
  ['P15 Other tabs', 'data-part="P15 Other tabs"', [['html', 'id="others"'], ['js', 'function renderOthers']]],
  ['P16 Unfinished', 'data-part="P16 Unfinished"', [['html', 'id="unfinished"'], ['js', 'function renderUnfinished']]],
];

const REQUESTS = [
  ['Direct copy sits at 0% and the list keeps changing on two videos', 'one entry per stream (address without the query), probe cache, request timeout + 2 retries', [['background/manifests.js', 'export async function candidates'], ['sink/fastpath.js', 'export async function fetchBody']]],
  ['Clicking Download instantly again resets to 0', 'one running copy per stream; asking again returns it', [['background/jobs.js', 'One running copy per stream']]],
  ['Handle several downloads, direct copies and finished recordings', 'a job row per save, inside its card, keyed', [['dock/dock.js', 'function renderJobs']]],
  ['Say a copy may be faulty; offer cancel and record instead', 'no progress for tokens.stuckMs (20 s): amber row, warning, Cancel / Keep waiting', [['dock/dock.js', 'This direct copy may be faulty']]],
  ['Show that a save is progressing; "writing" must always appear', 'busy bar while starting/writing, % while building/downloading', [['dock/dock.js', "writing: 'writing the file'"]]],
  ['A cancelled duplicate auto-save showed only "user cancelled"', 'auto-save skipped when a direct copy covers the video; a browser cancel is "cancelled", not an error', [['background/jobs.js', 'auto: the recorder'], ['background/jobs.js', "item.error === 'USER_CANCELED'"]]],
  ['Direct copy inside each playback card', 'candidates matched to a card by address, frame and length', [['dock/dock.js', 'function assignCandidates']]],
  ['Make the UI better looking', 'the approved mock: pills, 64x36 thumbs, mini coverage line, uppercase sections', [['dock/dock.css', '.pill {']]],
  ['Dormant "direct copy found" state and "several copies found" state', 'P11 single source with Download instantly; P11b rows', [['dock/dock.js', 'function renderDirect']]],
  ['Two docks stacked after a reload', 'the new agent retires the old one and removes its elements', [['content/main.js', "const REPLACED = 'reddot-agent-replaced'"]]],
  ['Reload extension should reopen the dock like ✕ then the icon', 'after any reload, every tab showing a dock gets a fresh one; recording tabs are picked up', [['background/service-worker.js', 'function reviveTabs']]],
  ['Bypass "served from another site that does not allow reading its picture"', 'a CORS rule for that frame plus a reload at the same spot, before the recording opens', [['background/net.js', 'export async function allowReading'], ['content/unlock.js', 'export async function unlock']]],
  ['Direct copy failed with NETWORK_FAILED', "the page's address sent as Referer; a refused browser download is fetched through the extension instead", [['background/net.js', 'export async function sendReferrer'], ['background/jobs.js', 'async function fetchInstead']]],
  ['Continue where you left off saves only the video provider; offer every link back', 'one link per kind per recording (video, page, start, site, player), a list when there is a choice', [['kit/links.js', 'export function linkList'], ['dock/dock.js', 'reopen at']]],
  ['Writing the file needs a progress bar', "the browser's written bytes as the writing share", [['background/jobs.js', 'wpct: share'], ['dock/dock.js', "j.phase === 'writing' ? j.wpct"]]],
  ['Videos named "Playback settings"', 'player-control labels and hidden menu text are not names', [['content/describe.js', 'const uiOnly']]],
];
const ext = (p) => read(`extension/${p}`);
const citeExt = (p, needle) => cite(`extension/${p}`, ext(p), needle);

const tokenLines = built.tokens[1];
const tokenStart = lineOf(tokenLines, 'export const tokens');
const tokenEnd = lineOf(tokenLines, 'export function applyTokens');
const tokenBlock = tokenLines.slice(tokenStart - 1, tokenEnd - 2).join('\n');

const out = [];
out.push('# Dock v1.1: translation spec');
out.push('');
out.push(`Generated by \`scripts/mock-spec.mjs\` from \`${MOCK}\` (the approved round-2 mock) and the built dock. Re-run it after either changes; a citation that no longer resolves fails the script.`);
out.push('');
out.push('## Request log, in order');
out.push('');
out.push('| # | His ask | Built as | Where |');
out.push('|---|---|---|---|');
REQUESTS.forEach(([ask, how, sites], i) => out.push(`| ${i + 1} | ${ask} | ${how} | ${sites.map(([f, n]) => citeExt(f, n)).join(', ')} |`));
out.push('');
out.push('## Parts: mock to code');
out.push('');
out.push('| Part | Mock | Built |');
out.push('|---|---|---|');
for (const [name, anchor, sites] of PARTS) out.push(`| ${name} | ${m(anchor)} | ${sites.map(([k, n]) => b(k, n)).join(', ')} |`);
out.push('');
out.push('## Tokens');
out.push('');
out.push(`Every value lives in ${b('tokens', 'export const tokens')}; the mock's literal tints were moved there. The block, as built:`);
out.push('');
out.push('```js');
out.push(tokenBlock);
out.push('```');
out.push('');
out.push('## Motion');
out.push('');
out.push('| Name | Mock | Built | Duration | Easing | Iterations | Reduced motion |');
out.push('|---|---|---|---|---|---|---|');
out.push(`| blink (REC pill dot) | ${m('@keyframes blink')} | ${b('css', '@keyframes blink')} | 1.2 s (\`motion.blink\`) | ease-in-out | infinite | off |`);
out.push(`| slide (busy save bar) | ${m('@keyframes slide')} | ${b('css', '@keyframes slide')} | 1.1 s (\`motion.slide\`) | ease-in-out | infinite | full bar at 40% opacity |`);
out.push(`| chevron turn | ${m('.chev')} | ${b('css', '.card.open .chev')} | 150 ms (\`motion.fast\`) | ease | once | instant |`);
out.push('');
out.push('## Behaviour rules (not visible in a screenshot)');
out.push('');
out.push('- One card open at a time; a card the user opened stays open while it exists. On reel pages the open card follows the clip on screen.');
out.push('- The controls (`#body`) move into the open card; with no card open they are parked and hidden.');
out.push('- Pills: REC / PAUSED / COMPLETE / WAITING / DRM / LOADING / READY, then DIRECT when a usable copy exists. Red means recording only.');
out.push('- The direct-copy box shows only on the card the copy belongs to: a file by its address, a stream by the frame that requested it and its length (±1.5 s), else the only stream player there, else the main player.');
out.push('- One copy per stream runs at a time; its button turns into "copying, see below" and the row shows progress.');
out.push('- A save that has not moved for `tokens.stuckMs` (20 s) turns amber with Cancel and Keep waiting; Keep waiting hides the warning for three more periods. Writing is never called stuck (the browser does not report progress there).');
out.push('- Ended rows stay for a minute: saved (with "show"), cancelled ("save again" or "copy again"; a recording says nothing was lost), failed.');
out.push('- The recorder\'s own save when the bar fills is skipped when a direct copy of the same video in the same tab is running or done; the card says so (P10).');
out.push('- After any extension reload, every tab that showed a dock gets a fresh one, and recording tabs get their recordings picked up.');
out.push('');
out.push('## Acceptance checklist');
out.push('');
for (const [name] of PARTS) out.push(`- [ ] ${name} matches the mock (layout, colours from tokens, copy).`);
out.push('- [ ] Motion rows above present, and reduced-motion respected.');
out.push('- [ ] `npm run check` clean (no literal colours or font stacks outside tokens).');
out.push('- [ ] Every control in the v1.0 dock still present: speed, output, Save now, Stop, Record, start over, keep-alive note, errors, gaps with go fill, retract tab, ✕, reload extension, other tabs, unfinished rows (Save, Discard→Sure?, continue). The page-wide fast block was removed by approval: it moved into the cards.');
writeFileSync(root(OUT), `${out.join('\n')}\n`);
console.log(`wrote ${OUT}`);
