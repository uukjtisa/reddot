// Builds the round-A name-box mock from the dock's REAL styles (tokens.js +
// dock.css), so the "built now" frame is the shipped dock, not a redrawing.
// Usage: node scripts/mock-name-box.mjs <out.html>

import { readFileSync, writeFileSync } from 'node:fs';
import { tokens } from '../extension/kit/tokens.js';

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/mock-name-box.mjs <out.html>');

const vars = [];
const set = (k, v) => vars.push(`${k}:${v}`);
for (const [k, v] of Object.entries(tokens.color)) set(`--c-${k}`, v);
for (const [k, v] of Object.entries(tokens.radius)) set(`--r-${k}`, v);
for (const [k, v] of Object.entries(tokens.space)) set(`--s-${k}`, v);
for (const [k, v] of Object.entries(tokens.font)) set(`--f-${k}`, v);
set('--shadow', tokens.shadow);
set('--shadow-card', tokens.shadowCard);
set('--glow-rec', tokens.glowRec);
for (const [k, v] of Object.entries(tokens.motion)) set(`--m-${k}`, v);
set('--dock-width', `${tokens.dock.width}px`);
set('--thumb-w', `${tokens.thumb.w}px`);
set('--thumb-h', `${tokens.thumb.h}px`);

const dockCss = readFileSync(new URL('../extension/dock/dock.css', import.meta.url), 'utf8').replace(/#root\b/g, '.root');

const thumbs = ['linear-gradient(135deg,#c2410c,#facc15)', 'linear-gradient(135deg,#1e3a8a,#22d3ee)', 'linear-gradient(135deg,#14532d,#86efac)'];

// One card, the way dock.js builds it.
const card = ({ id, name, dur, size, thumb, open, part, body = '' }) => `
<div class="card${open ? ' open' : ''}" data-part="${part}" data-card="${id}">
  <button class="card-head" type="button"><span class="thumbwrap"><span class="thumb" style="background:${thumb}"></span><span class="dur">${dur}</span></span><span class="card-text"><span class="card-name" data-name="${id}">${name}</span><span class="card-meta"><span class="pill ready">READY</span><span class="pill fast">DIRECT</span><span class="sub">${size}</span></span></span><span class="chev">&#9654;</span></button>
  <div class="mini"></div>${body}
</div>`;

const nameRow = (where) => `
  <div class="namerow new" data-part="P9 Name box" data-where="${where}">
    <label class="label" for="nm-${where}">Name</label>
    <div class="stack">
      <div class="field"><input id="nm-${where}" class="nm" spellcheck="false" autocomplete="off"><button class="undo" type="button" title="Use the detected name again" hidden>&#8634;</button></div>
      <span class="sub detected" hidden></span>
    </div>
  </div>`;

const body = (proposed) => `
  <div class="card-body">
    ${proposed ? nameRow('top') : ''}
    <div class="status"><span class="dot"></span><span class="status-text">Ready</span></div>
    <div class="grid">
      ${proposed ? nameRow('grid').replace('class="namerow new"', 'class="namerow new ingrid"') : ''}
      <span class="label">Speed</span>
      <div class="seg"><button class="on" type="button">1x</button><button type="button">1.5x</button><button type="button">2x</button></div>
      <label class="label">Output</label>
      <div class="stack">
        ${
          proposed
            ? `<select class="select new" data-part="P10 Output default"><option selected>Same as source (576x1024)</option><option>Auto (1080p+)</option><option>2160p</option><option>1440p</option><option>1080p</option><option>720p</option><option>480p</option></select>`
            : `<select class="select"><option selected>Auto (1080p+)</option><option>2160p</option><option>1440p</option><option>1080p</option><option>720p</option><option>480p</option><option>Same as source</option></select>`
        }
        <span class="sub">MP4</span>
      </div>
    </div>
    <div class="actions"><button class="btn rec" type="button">Record</button></div>
    <div class="dc">
      <div class="dc-head"><span class="pill fast">DIRECT</span><span class="dc-title">Video file · 0:14</span><button class="btn small" type="button">Download instantly</button></div>
      <div class="sub">Copies the stream the page already loads, without playing it. Faster than recording, and the quality is the source's. v16-webapp.tiktok.com</div>
      ${proposed ? `<div class="sub saveas new" data-part="P11 Saves as">Saves as <b class="fname"></b></div>` : ''}
    </div>
  </div>`;

const panel = (proposed) => `
<div class="root">
<section class="panel">
  <header class="head" data-part="${proposed ? 'P5' : 'P1'} Header"><span class="logo"></span><span class="title">RedDot</span><button class="icon" type="button">&#8250;</button><button class="icon" type="button">&#10005;</button></header>
  <div class="scroll">
    <section class="playbacks">
      <div class="sec"><span class="sec-t">Playbacks on this page · 3</span><button class="link" type="button">record all playing (3)</button></div>
      <div class="cards">
        ${card({ id: proposed ? 'a' : 'a0', name: proposed ? '' : 'Playback settings', dur: '0:14', size: '576x1024', thumb: thumbs[0], open: true, part: proposed ? 'P6 Open card' : 'P2 Open card', body: body(proposed) })}
        ${card({ id: proposed ? 'b' : 'b0', name: proposed ? '@bo.films · 0:21' : 'Home feed', dur: '0:21', size: '720x1280', thumb: thumbs[1], part: proposed ? 'P7 Folded card' : 'P3 Folded card' })}
        ${card({ id: proposed ? 'c' : 'c0', name: proposed ? 'Home feed · 0:47' : 'Home feed', dur: '0:47', size: '1080x1920', thumb: thumbs[2], part: proposed ? 'P8 Folded card' : 'P4 Folded card' })}
      </div>
    </section>
  </div>
  <footer class="foot"><span>v1.1.0</span><button class="link" type="button">reload extension</button></footer>
</section>
</div>`;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>RedDot: name box mock (round A)</title>
<style>
:root{${vars.join(';')}}
${dockCss}
/* ------------------------------------------------ mock page only */
html, body { background: #0b0c0f; }
body { min-height: 100vh; }
.mbar { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 16px; background: #101216; border-bottom: 1px solid var(--c-line); }
.mbar b { margin-right: 4px; }
.mbar button { font: inherit; color: var(--c-text); background: var(--c-button); border: 1px solid var(--c-line); border-radius: var(--r-s); padding: 4px 10px; cursor: pointer; }
.mbar button.on { background: var(--c-primary); color: var(--c-onPrimary); }
.mbar .sep { width: 1px; height: 20px; background: var(--c-line); margin: 0 4px; }
.stage { display: flex; gap: 40px; padding: 24px; align-items: flex-start; flex-wrap: wrap; }
.frame { display: flex; flex-direction: column; gap: 8px; }
.frame > h2 { margin: 0; font-size: 13px; color: var(--c-textDim); font-weight: 600; }
.frame > p { margin: 0; max-width: 340px; color: var(--c-textDim); font-size: 11.5px; }
.root { padding: 0; justify-content: flex-start; }
.caption { margin: 0 24px 32px; max-width: 760px; color: var(--c-textDim); line-height: 1.55; }
.caption h3 { color: var(--c-text); font-size: 13px; margin: 18px 0 6px; }
.caption li { margin: 3px 0; }
/* New parts: amber outline so they can't be confused with the direct-copy box's own dashed border */
body.marks .new { outline: 1.5px dashed var(--c-stall); outline-offset: 3px; border-radius: 4px; }
/* The proposed name box (new component: text field) */
.namerow { display: contents; }
.namerow[data-where="top"] { display: grid; grid-template-columns: 52px 1fr; gap: var(--s-2); align-items: center; }
body.pos-grid .namerow[data-where="top"], body.pos-top .namerow.ingrid { display: none; }
body.pos-grid .namerow.ingrid { display: contents; }
body.pos-grid.marks .namerow.ingrid .field { outline: 1.5px dashed var(--c-stall); outline-offset: 3px; }
body.pos-grid.marks .namerow.ingrid { outline: none; }
.field { position: relative; display: flex; align-items: center; }
.nm {
  width: 100%; min-width: 0; height: 28px; padding: 0 28px 0 var(--s-2); font: inherit; color: var(--c-text);
  background: var(--c-button); border: 1px solid var(--c-line); border-radius: var(--r-s); outline: none;
  transition: border-color var(--m-fast), box-shadow var(--m-fast);
}
.nm:hover { border-color: var(--c-buttonHover); }
.nm:focus { border-color: var(--c-focus); box-shadow: 0 0 0 3px var(--c-focusSoft); }
.undo { position: absolute; right: 3px; width: 22px; height: 22px; border: 0; border-radius: 4px; background: transparent; color: var(--c-textDim); cursor: pointer; font-size: 13px; }
.undo:hover { background: var(--c-buttonHover); color: var(--c-text); }
.detected { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.saveas { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.saveas b { color: var(--c-text); font-weight: var(--f-medium); }
.card-name.flash { animation: nameflash .6s ease-out; }
@keyframes nameflash { from { color: var(--c-focus); } to { color: inherit; } }
@media (prefers-reduced-motion: reduce) { .card-name.flash { animation: none; } }
</style>
</head>
<body class="marks pos-grid">
<div class="mbar" data-part="P0 Mock controls">
  <b>Mock</b>
  <button id="better" type="button" title="What the page reveals over time: a generic label, then the post's caption">Page finds a better name</button>
  <button id="reset" type="button">Reset demo</button>
  <span class="sep"></span>
  <b>Name row</b>
  <button data-pos="grid" class="on" type="button">In the settings grid</button>
  <button data-pos="top" type="button">Top of the card</button>
  <span class="sep"></span>
  <button id="marks" class="on" type="button">Outline new parts</button>
</div>
<div class="stage">
  <div class="frame"><h2>Built now (v1.1)</h2><p>Drawn from the shipped dock's own CSS. Three videos on one page: the names come out as player chrome and a repeated page title.</p>${panel(false)}</div>
  <div class="frame"><h2>Round A: name box</h2><p>Only the amber-outlined parts are new. Type in the box: the header and the file name follow. Reload the page: your name stays (kept per video).</p>${panel(true)}</div>
</div>
<div class="caption" data-part="P12 Notes">
  <h3>What's new (amber outline)</h3>
  <ul>
    <li><b>Name box</b>, one per video, in the open card. It's filled with the best name found and keeps following it until you type. Once you type, your name wins; &#8634; goes back to the detected one, and the dim line under the box shows what that is.</li>
    <li>Your name names <b>both</b> the recording and the direct copy (the "Saves as" line). No separate save button for the name: type it, then press Record or Download instantly as usual.</li>
    <li><b>Output</b> defaults to <b>Same as source</b>, with its size shown. Auto (1080p+) is still in the list.</li>
    <li><b>Names never repeat on a page.</b> When two videos would share a name, the handle, post id or length is added (the folded cards). A label made of player words ("Playback settings") is never used; the direct copy's file name is tried when it reads like a title.</li>
  </ul>
  <h3>What stays exactly as built</h3>
  <ul>
    <li>Header, list title, record all, every card's thumbnail, length, pills, size, chevron and coverage line, status, Speed, Output's other sizes, MP4 note, Record, the direct-copy box and its text, saves, footer. Hidden-in-this-state rows (coverage, notes, errors, saves) are unchanged.</li>
  </ul>
  <h3>Round log</h3>
  <ul><li>Round 2 (2026-12-14): approved. Name row goes <b>in the settings grid</b> (his pick); the top-of-card option stays in the toggle for reference only.</li><li>Round 1 (2026-12-14): first draft. Name row offered in two places (toggle above).</li></ul>
</div>
<script>
const DETECTED = ['Video', '@ana_cooks · pasta in 30 seconds'];
let step = 0;
const KEY = 'reddot-mock-name-a';
const field = () => document.querySelectorAll('.nm');
function detected() { return DETECTED[Math.min(step, DETECTED.length - 1)]; }
function current() { return localStorage.getItem(KEY) || detected(); }
function paint(flash) {
  const typed = localStorage.getItem(KEY);
  const name = current();
  for (const f of field()) {
    if (document.activeElement !== f) f.value = name;
    f.parentElement.querySelector('.undo').hidden = !typed;
    const d = f.closest('.stack').querySelector('.detected');
    d.hidden = !typed;
    d.textContent = 'detected: ' + detected();
  }
  const head = document.querySelector('[data-name="a"]');
  head.textContent = name;
  if (flash) { head.classList.remove('flash'); void head.offsetWidth; head.classList.add('flash'); }
  document.querySelector('.fname').textContent = (name.trim() || detected()) + '.mp4';
}
for (const f of field()) {
  f.addEventListener('input', () => {
    const v = f.value;
    if (v.trim() && v !== detected()) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY);
    for (const g of field()) if (g !== f) g.value = v;
    paint();
  });
  f.parentElement.querySelector('.undo').addEventListener('click', () => { localStorage.removeItem(KEY); paint(true); });
}
document.getElementById('better').onclick = () => { step = Math.min(step + 1, DETECTED.length - 1); paint(!localStorage.getItem(KEY)); };
document.getElementById('reset').onclick = () => { step = 0; localStorage.removeItem(KEY); paint(true); };
for (const b of document.querySelectorAll('[data-pos]')) b.onclick = () => {
  document.body.classList.remove('pos-grid', 'pos-top');
  document.body.classList.add('pos-' + b.dataset.pos);
  for (const x of document.querySelectorAll('[data-pos]')) x.classList.toggle('on', x === b);
};
document.getElementById('marks').onclick = (e) => { document.body.classList.toggle('marks'); e.target.classList.toggle('on'); };
for (const h of document.querySelectorAll('.card-head')) h.onclick = () => h.parentElement.classList.contains('open') || null;
paint();
</script>
</body>
</html>
`;
writeFileSync(out, html);
console.log(`wrote ${out}`);
