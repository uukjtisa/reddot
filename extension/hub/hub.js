// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// The hub page: Active (what is recording, building and downloading now, in
// every tab), Unfinished, History and Settings, with About (the signature card, credits, the update check) as
// Settings' last group. Opened from the dock (grid button, Open hub, the
// version in its footer), the toolbar icon's right-click menu, and the
// browser's extension options.
//
// Addresses: #now, #now/app (record a call in an app), #unf, #hist, #set, #set/<group> (for example #set/g-about).
// A narrow window (a phone) gets the phone layout: a title bar with a back
// arrow, the tabs at the bottom, settings as a list you tap into.

import { applyTokens, tokens } from '../kit/tokens.js';
import { applyTheme, isLight } from '../kit/theme.js';
import { getSettings, onSettings, setSetting, get } from '../kit/settings.js';
import { getHandle, setHandle, dropHandle, canPickFolders, folderState } from '../kit/fs-store.js';
import { clock, fileBase, cleanParts, NAME_PARTS, SOUND_SEP } from '../kit/names.js';
import { processing, running, paintRows, watchStill, ENDED, stateOf, shareOf } from '../kit/processing.js';
import { recLine, recPill, recNotes, fileLine, heldLine, freedLine } from '../kit/rec-status.js';
import { coarse, coarsePoints } from '../kit/ranges.js';
import { platform } from '../kit/platform.js';
import { SIGHT_CSS } from '../content/sight.js';
import { RELEASES, newer } from '../background/updates.js';
import { updateNow, hasFolder } from './updater.js';
import { createCalls } from './calls.js';

const $ = (id) => document.getElementById(id);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const root = document.documentElement;
const toSw = (msg) => chrome.runtime.sendMessage({ to: 'sw', ...msg }).catch(() => null);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const VERSION = chrome.runtime.getManifest().version;
const PLAT = platform();

const S = {
  set: null,
  tab: 'now',
  group: null, // the settings group open on a phone
  sessions: [],
  status: new Map(), // sessionId -> what its recorder last said (Recorder.status), with when
  jobs: new Map(), // jobId -> save, of every tab
  history: [],
  exists: new Map(), // downloadId -> the file is still there
  filter: 'all',
  query: '',
  update: null,
  updating: null, // { text, pct } while Update now runs
  confirm: null, // which two-press button is armed
  tabTitles: new Map(),
};

// ------------------------------------------------------------ small helpers

function toast(msg) {
  const t = $('toast');
  t.querySelector('span').textContent = msg;
  t.classList.add('on');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('on'), 2800);
}

function ago(at) {
  if (!at) return '';
  const s = (Date.now() - at) / 1000;
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = new Date(at);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 1) return 'yesterday';
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function when(at) {
  const d = new Date(at);
  const today = new Date().setHours(0, 0, 0, 0);
  const t = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (at >= today) return `Today ${t}`;
  if (at >= today - 86400000) return `Yesterday ${t}`;
  return ago(at);
}

function bytes(n) {
  if (!(n > 0)) return '0 KB';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};
const shortUrl = (u) => String(u || '').replace(/^https?:\/\/(www\.)?/, '').slice(0, 60);
const nameOf = (s) => s.name || s.title || 'video';
// Inside a style="" attribute: single quotes, and no quote of either kind left in the URL.
const shotStyle = (thumb) => (thumb ? `background-image:url('${String(thumb).replace(/"/g, '%22').replace(/'/g, '%27')}')` : '');

function openUrl(url) {
  chrome.tabs.create({ url }).catch(() => window.open(url, '_blank', 'noopener'));
}

// A button pressed twice within 3 s does it (Discard, Clear).
function armed(key, btn, label, armedLabel) {
  if (S.confirm === key) {
    S.confirm = null;
    btn.textContent = label;
    btn.classList.remove('warn');
    return true;
  }
  S.confirm = key;
  btn.textContent = armedLabel;
  btn.classList.add('warn');
  setTimeout(() => {
    if (S.confirm !== key) return;
    S.confirm = null;
    btn.textContent = label;
    btn.classList.remove('warn');
  }, 3000);
  return false;
}

// ------------------------------------------------------------ menus

let popOff = null;
function closePop() {
  $('popLayer').innerHTML = '';
  popOff?.();
  popOff = null;
}
function openPop(anchor, html, onAct) {
  closePop();
  const pop = document.createElement('div');
  pop.className = 'pop';
  pop.innerHTML = html;
  $('popLayer').append(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  const left = Math.max(8, Math.min(innerWidth - w - 8, r.left));
  const below = r.bottom + 6 + h < innerHeight - 8;
  pop.style.left = `${left}px`;
  pop.style.top = `${below ? r.bottom + 6 : Math.max(8, r.top - 6 - h)}px`;
  pop.style.setProperty('--oy', below ? 'top' : 'bottom');
  pop.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (b) onAct(b.dataset.act, pop, b);
  });
  const away = (e) => {
    if (!pop.contains(e.target) && e.target !== anchor) closePop();
  };
  const esc = (e) => {
    if (e.key === 'Escape') closePop();
  };
  setTimeout(() => {
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc);
  });
  popOff = () => {
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', esc);
  };
  return pop;
}

// ------------------------------------------------------------ layout and routing

// Unfinished was a tab of its own until 2026-12-20: #unf still opens
// Recordings, at its Unfinished section.
const TITLES = { now: 'Recordings', hist: 'History', set: 'Settings' };
const GROUPS = [
  ['g-save', 'Saving', '<path d="M8 2v8M4.5 6.5L8 10l3.5-3.5M3 13h10"/>'],
  ['g-media', 'Audio & images', '<circle cx="5" cy="11.5" r="2"/><path d="M7 11.5V3.5l6-1.5v8"/><circle cx="11" cy="10" r="2"/>'],
  ['g-rec', 'Recording', '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2.2" fill="currentColor"/>'],
  ...(PLAT.mobile ? [] : [['g-call', 'Calls', '<path d="M2.5 4.5h7.5v7H2.5zM10 7l3.5-2v6L10 9"/>']]),
  ['g-dock', 'Dock', '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M2 6h12"/>'],
  ['g-hover', 'Hover tool', '<circle cx="8" cy="8" r="5"/><path d="M8 1v3M8 12v3M1 8h3M12 8h3"/>'],
  ['g-store', 'Storage & history', '<ellipse cx="8" cy="4" rx="5" ry="2"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>'],
  ['g-look', 'Appearance', '<circle cx="8" cy="8" r="6"/><circle cx="5.5" cy="6.5" r="1" fill="currentColor"/><circle cx="8.5" cy="5" r="1" fill="currentColor"/><circle cx="10.8" cy="7.5" r="1" fill="currentColor"/>'],
  ['g-priv', 'Private windows', '<path d="M2 7h12M4 7l1-4h6l1 4"/><circle cx="5" cy="11" r="2"/><circle cx="11" cy="11" r="2"/><path d="M7 11h2"/>'],
  ['g-about', 'About', '<circle cx="8" cy="8" r="6"/><path d="M8 7v4M8 5v.01"/>'],
];

const narrow = () => root.classList.contains('narrow');

function layout() {
  root.classList.toggle('mobile', PLAT.mobile);
  root.classList.toggle('narrow', innerWidth < 720);
  placeTabline();
}

function route() {
  const [tab, group] = location.hash.replace(/^#/, '').split('/');
  const t = TITLES[tab] ? tab : 'now';
  S.tab = t;
  S.group = t === 'set' && group && GROUPS.some((g) => g[0] === group) ? group : null;
  closePop();
  // Asked for from the icon's menu. Taken off the address at once, so asking
  // again is a change of address again.
  if (t === 'now' && group === 'app') {
    history.replaceState(null, '', '#now');
    calls.askApp();
  }
  showTab();
  if (tab === 'unf') setTimeout(() => $('secUnf')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  if (S.tab === 'set' && S.group && !narrow()) {
    setTimeout(() => $(S.group)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    markNav(S.group);
  }
}

function go(hash) {
  if (location.hash === `#${hash}`) route();
  else location.hash = hash;
}

function showTab() {
  for (const b of $$('[data-tab]')) b.classList.toggle('on', b.dataset.tab === S.tab);
  for (const p of $$('.pane')) p.hidden = p.dataset.pane !== S.tab;
  const grp = S.tab === 'set' && S.group && GROUPS.find((g) => g[0] === S.group);
  root.classList.toggle('in-group', !!grp);
  for (const g of $$('#setBody .group')) g.classList.toggle('open', !!grp && g.id === grp[0]);
  $('phTitle').textContent = grp ? grp[1] : TITLES[S.tab];
  $('phBack').hidden = !grp;
  $('phLogo').hidden = !!grp;
  document.title = `${grp ? grp[1] : TITLES[S.tab]} · RedDot`;
  placeTabline();
  paintPane();
  if (narrow()) scrollTo({ top: 0 });
}

function placeTabline() {
  const t = document.querySelector(`.tab[data-tab="${S.tab}"]`);
  const l = $('tabline');
  if (!t || !t.offsetWidth) return;
  l.style.left = `${t.offsetLeft + 10}px`;
  l.style.width = `${t.offsetWidth - 20}px`;
}

function markNav(id) {
  for (const b of $$('#snav button')) b.classList.toggle('on', b.dataset.go === id);
}

function paintPane() {
  if (S.tab === 'now') paintNow();
  if (S.tab === 'hist') paintHist();
  if (S.tab === 'set') paintSettings();
  paintSaving();
}

// ------------------------------------------------------------ sessions

// A call that just ended is on its way to a file, not unfinished.
const building = (s) => s.method === 'call' && [...S.jobs.values()].some((j) => j.sessionId === s.id && running(j));
const unfinishedOf = (list) => list.filter((s) => !s.attached && !building(s) && (s.finished ? s.rough?.length : s.unsaved || s.state === 'stopped'));
// In the order they started, so they hold still: the list comes newest-
// updated first, and three recordings updating every second kept swapping
// places (each swap rebuilt the page).
const liveOf = (list) => list.filter((s) => s.attached && s.state === 'recording').sort((a, b) => (a.created || 0) - (b.created || 0) || (a.id < b.id ? -1 : 1));

// Rows keyed by id: a list whose ids didn't change only swaps the rows that
// did, without their arrival animation (a refresh every 1.5 s must not
// replay it).
function keyedHtml(box, rows) {
  const ids = rows.map((r) => r.id).join('|');
  const prev = box._rows || new Map();
  if (box._ids === ids) {
    for (const r of rows) {
      if (prev.get(r.id) === r.html) continue;
      const old = box.querySelector(`[data-id="${CSS.escape(r.id)}"]`);
      if (!old) continue;
      const t = document.createElement('template');
      t.innerHTML = r.html;
      const n = t.content.firstElementChild;
      n.classList.add('still');
      old.replaceWith(n);
    }
  } else {
    box.innerHTML = rows.map((r) => r.html).join('');
  }
  box._ids = ids;
  box._rows = new Map(rows.map((r) => [r.id, r.html]));
}

async function refreshSessions() {
  const list = await toSw({ op: 'list' });
  if (!Array.isArray(list)) return;
  S.sessions = list;
  const live = liveOf(list);
  await Promise.all(
    live.filter((s) => s.attached.tabId != null).map(async (s) => {
      const tab = await chrome.tabs.get(s.attached.tabId).catch(() => null);
      if (tab) S.tabTitles.set(s.attached.tabId, { title: tab.title || '', windowId: tab.windowId, active: tab.active });
    }),
  );
  paintCounts();
  if (S.tab === 'now') paintNow();
}

function paintCounts() {
  const live = liveOf(S.sessions).length;
  const unf = unfinishedOf(S.sessions).length;
  const n = (id, v, isLive) => {
    const e = $(id);
    e.hidden = !v;
    e.textContent = v;
    e.classList.toggle('live', !!isLive);
  };
  // Everything the Recordings tab lists; red while something records.
  const now = live + unf + [...S.jobs.values()].filter((j) => running(j) || j.phase === 'error').length;
  n('nNow', now, live > 0);
  n('nHist', S.history.length);
  n('bNow', now, live > 0);
  placeTabline(); // a count makes its tab wider
  $('brandLogo').classList.toggle('live', live > 0);
  $('phLogo').classList.toggle('live', live > 0);
}

const calls = createCalls(S, { $, esc, clock, toSw, toast, nameOf, shotStyle, refresh: () => refreshSessions(), paintNow: () => paintNow() });

let myWindow = null;
chrome.windows?.getCurrent().then((w) => (myWindow = w.id)).catch(() => {});

// The Recordings tab: recordings, then files being built from them, then
// direct copies, then the unfinished ones. A section with nothing in it is
// not shown.
function paintNow() {
  const live = liveOf(S.sessions);
  const jobs = processing(S.jobs.values());
  const down = jobs.filter((j) => j.direct);
  const build = jobs.filter((j) => !j.direct);
  const unf = unfinishedOf(S.sessions);
  for (const [sec, count, n] of [['secLive', 'cLive', live.length], ['secBuild', 'cBuild', build.length], ['secDown', 'cDown', down.length], ['secUnf', 'cUnf', unf.length]]) {
    $(sec).hidden = !n;
    $(count).textContent = n ? `· ${n}` : '';
  }
  $('nowEmpty').hidden = live.length + jobs.length + unf.length > 0 || calls.asking;
  paintUnf();
  const about = (j) => ({ still: stillFor(j), site: j.site, thumb: S.sessions.find((s) => s.id === j.sessionId)?.thumb });
  paintRows($('buildList'), build, actJob, about);
  paintRows($('downList'), down, actJob, about);
  paintLive(live);
}

const stillFor = watchStill(tokens.stuckMs);
async function actJob(what, j) {
  if (what === 'show') chrome.downloads.show(j.downloadId);
  if (what === 'cancel') await toSw({ op: 'cancel-job', jobId: j.jobId });
  if (what === 'drop') await toSw({ op: 'drop-job', jobId: j.jobId });
  if (what === 'again') {
    const r = await toSw({ op: 'retry-job', jobId: j.jobId });
    toast(r?.jobId ? `Trying again · ${j.name || j.title || 'that save'}` : r?.error || 'Could not start it again');
  }
  refreshJobs();
}

function paintLive(live) {
  const grid = $('liveGrid');
  const ids = live.map((s) => s.id).join('|');
  if (grid._ids !== ids) {
    grid._ids = ids;
    grid.innerHTML = live.map((s, i) => (s.method === 'call' ? calls.card(s, i) : liveCard(s, i))).join('');
  }
  for (const s of live) {
    const card = grid.querySelector(`[data-id="${CSS.escape(s.id)}"]`);
    if (!card) continue;
    if (s.method === 'call') calls.update(card, s);
    else updateLive(card, s);
  }
}

// A recording's card: what the dock's card says about it (kit/rec-status.js),
// from what its recorder says about once a second; until it has said
// anything, what the store knows. Updated in place.
function liveCard(s, i) {
  return `<div class="lcard" style="--i:${i}" data-id="${esc(s.id)}">
    <span class="shot${s.thumb ? '' : ' none'}" style="${shotStyle(s.thumb)}"></span>
    <div class="body">
      <div class="lhead"><div class="card-name"></div><span class="pill rec" data-f="pill">REC</span><span class="sub" data-f="size"></span></div>
      <div class="sub" data-f="where"></div>
      <div class="lstat"><span class="dot rec"></span><span data-f="line"></span></div>
      <div class="lcov"></div>
      <div class="lscale"><span>0:00</span><span data-f="end"></span></div>
      <div class="sub" data-f="time"></div>
      <div class="sub lnote" data-f="notes"></div>
      <div class="sub ljob" data-f="job"></div>
      <div class="acts"><button class="btn small" data-a="tab">Go to tab</button><button class="btn small primary" data-a="save">Save now</button><button class="btn small" data-a="stop">Stop</button></div>
    </div></div>`;
}

// What its recorder last said; a word older than 6 s is not trusted (the
// tab may be asleep, or the recorder gone).
const statusOf = (s) => {
  const st = S.status.get(s.id);
  return st && Date.now() - st.seen < 6000 ? st : null;
};

// Its save's own line: the running one, else the latest that ended.
function jobOf(s) {
  const mine = processing(S.jobs.values()).filter((j) => j.sessionId === s.id && !j.direct);
  return mine.find(running) || mine.sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;
}

function jobLine(j) {
  if (j.phase === 'saved') return `✓ Saved · ${(j.path || j.filename || '').split(/[\\/]/).pop() || nameOf(j)}`;
  if (j.phase === 'error') return `Failed: ${j.message || 'unknown error'}`;
  const share = shareOf(j);
  return `Saving · ${stateOf(j).toLowerCase()}${share != null ? ` ${Math.round(share * 100)}%` : ''}`;
}

function updateLive(card, s) {
  const st = statusOf(s);
  const sum = st?.summary || null;
  const put = (f, text) => {
    const n = card.querySelector(`[data-f="${f}"]`);
    if (n.textContent !== text) n.textContent = text;
  };
  const nm = card.querySelector('.card-name');
  if (nm.textContent !== nameOf(s)) {
    nm.textContent = nameOf(s);
    nm.title = nameOf(s);
  }
  const recorded = sum?.recorded ?? s.recorded ?? 0;
  const duration = sum?.duration ?? s.duration ?? null;
  const [pc, pl] = st ? recPill(st, sum) : ['rec', 'REC'];
  const pill = card.querySelector('[data-f="pill"]');
  if (pill.className !== `pill ${pc}`) pill.className = `pill ${pc}`;
  put('pill', pl);
  const share = duration ? `${Math.min(100, Math.floor((recorded / duration) * 100))}% recorded` : `${clock(recorded)} recorded`;
  put('size', [st?.out ? `${st.out.w}x${st.out.h}` : '', share].filter(Boolean).join(' · '));
  put('where', whereLine(s));
  const line = st ? recLine(st, sum) : { text: 'Recording', cls: 'dot rec' };
  const dot = card.querySelector('.dot');
  if (dot.className !== line.cls) dot.className = line.cls;
  put('line', line.text);
  card.classList.toggle('paused', line.cls === 'dot pause');
  // The coverage bar, in the dock's colours: before the recorder has said
  // anything, what is recorded from the start.
  const scale = sum?.scale || duration || Math.max(recorded, 1);
  const covered = sum?.covered || (recorded ? [[0, recorded]] : []);
  const sig = JSON.stringify([scale, covered, sum?.stalls || [], sum?.rough || []]);
  const bar = card.querySelector('.lcov');
  if (bar.dataset.sig !== sig) {
    bar.dataset.sig = sig;
    const at = (t) => `${(t / scale) * 100}%`;
    bar.innerHTML = [
      ...coarse(covered, scale).map(([a, b]) => `<div class="seg-covered" style="left:${at(a)};width:${at(b - a)}"></div>`),
      ...coarse(sum?.rough || [], scale).map(([a, b]) => `<div class="seg-rough" style="left:${at(a)};width:${Math.max(0.6, ((b - a) / scale) * 100)}%"></div>`),
      ...coarsePoints(sum?.stalls || [], scale).map((t) => `<div class="seg-stall" style="left:${at(t)}"></div>`),
    ].join('');
  }
  put('end', duration ? clock(duration) : `${clock(scale)} (live)`);
  const gaps = sum?.gaps || [];
  const gap = gaps.length ? `gap ${clock(gaps[0][0])}–${clock(gaps[0][1])}${gaps.length > 1 ? ` +${gaps.length - 1} more` : ''}` : !sum && s.gaps ? `${s.gaps} gap${s.gaps > 1 ? 's' : ''}` : sum?.complete ? 'complete' : '';
  put('time', [`${clock(recorded)}${duration ? ` of ${clock(duration)}` : ''} recorded`, gap, st ? fileLine(st) : ''].filter(Boolean).join(' · '));
  put('notes', st ? recNotes(st, sum).join(' ') : '');
  const j = jobOf(s);
  const jl = card.querySelector('[data-f="job"]');
  const jc = `sub ljob${j?.phase === 'saved' ? ' done' : j?.phase === 'error' ? ' failed' : ''}`;
  if (jl.className !== jc) jl.className = jc;
  put('job', j ? jobLine(j) : '');
  const saving = !!st?.saving || (!!j && running(j));
  const save = card.querySelector('[data-a="save"]');
  save.disabled = saving;
  const label = saving ? 'Saving…' : 'Save now';
  if (save.textContent !== label) save.textContent = label;
}

// The recorders say what they are doing about once a second, to every
// extension page: the cards follow, a few times a second at most.
let livePaint = 0;
function noteStatus(msg) {
  S.status.set(msg.sessionId, { ...msg, seen: Date.now() });
  if (S.tab !== 'now' || livePaint) return;
  livePaint = setTimeout(() => {
    livePaint = 0;
    paintLive(liveOf(S.sessions));
  }, 250);
}

function whereLine(s) {
  const t = S.tabTitles.get(s.attached.tabId);
  const where = !t ? '' : t.windowId === myWindow ? 'this window' : 'another window';
  const bg = t && !t.active ? 'background tab, kept recording' : where;
  return [s.key?.host || '', bg].filter(Boolean).join(' · ');
}

$('liveGrid').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const id = b.closest('[data-id]').dataset.id;
  const s = S.sessions.find((x) => x.id === id);
  if (!s) return;
  if (s.method === 'call' && (await calls.press(b.dataset.a, s))) return;
  if (b.dataset.a === 'tab') toSw({ op: 'focus-tab', tabId: s.attached.tabId });
  // Through the recorder in its tab, as the dock's buttons are: it stops for
  // real (before, only the store was told, and the recording went on, listed
  // nowhere), and a save takes in what it still held.
  if (b.dataset.a === 'save') {
    const r = await toSw({ op: 'rec-act', act: 'save', sessionId: id });
    toast(r?.ok || r?.jobId ? `Saving ${nameOf(s)}…` : r?.error || 'Could not save');
    refreshJobs();
  }
  if (b.dataset.a === 'stop') {
    const r = await toSw({ op: 'rec-act', act: 'stop', sessionId: id });
    toast(r?.ok ? `Stopped · ${nameOf(s)} is kept until you save or discard it` : r?.error || 'Could not stop it');
    setTimeout(refreshSessions, 400);
    setTimeout(refreshSessions, 1500);
  }
});

function paintUnf() {
  const rows = unfinishedOf(S.sessions);
  const days = Number(S.set?.store.keepDays);
  $('unfSub').textContent = `Kept after their tab closed. ${days > 0 ? `Deleted after ${days} days` : 'Kept until you delete them'} (Settings, Storage & history).`;
  keyedHtml(
    $('unfList'),
    rows.map((s, i) => {
      const pct = s.duration ? Math.min(100, (s.recorded / s.duration) * 100) : 0;
      const closed = s.closedAt || s.leftAt || s.updated;
      const site = s.key?.host || hostOf(s.link);
      const nLinks = (s.links || []).length;
      const info = s.finished
        ? `Saved · ${s.rough.length} rough part${s.rough.length > 1 ? 's' : ''} (${esc(s.rough.slice(0, 3).map((r) => `${clock(r.from)}–${clock(r.to)}`).join(', '))}${s.rough.length > 3 ? ` +${s.rough.length - 3} more` : ''}) · re-pass is optional`
        : `${esc(clock(s.recorded))}${s.duration ? ` of ${esc(clock(s.duration))}` : ''} · ${s.method === 'call' ? 'ended' : 'tab closed'} ${esc(ago(closed))}${site ? ` · ${esc(site)}` : ''}${nLinks > 1 ? ` · ${nLinks} pages found` : ''}`;
      const cont = s.finished ? 'Re-pass on…' : nLinks > 1 ? 'Continue ▾' : `Continue${s.links?.[0] ? ` on ${hostOf(s.links[0].url) || 'the page'}` : ''}`;
      const acts = s.finished
        ? `<button class="btn small acc" data-a="cont">${esc(cont)}</button><span class="grow"></span><button class="btn small" data-a="keep">Keep as is</button>`
        : `${s.method === 'call' ? '' : `<button class="btn small acc" data-a="cont"${nLinks ? '' : ' disabled title="No page was saved for it"'}>${esc(cont)}</button>`}<span class="grow"></span><button class="btn small primary" data-a="save">Save</button>${
            S.confirm === `drop:${s.id}` ? '<button class="btn small warn" data-a="drop">Discard for good?</button>' : '<button class="btn small" data-a="drop">Discard</button>'
          }`;
      const html = `<div class="urow" style="--i:${i}" data-id="${esc(s.id)}"><span class="shot${s.thumb ? '' : ' none'}" style="${shotStyle(s.thumb)}"></span>
        <div class="meta"><div class="card-name" title="${esc(nameOf(s))}">${esc(nameOf(s))}</div><div class="sub">${info}</div>${s.finished ? '' : `<div class="bar"><i style="width:${pct.toFixed(1)}%"></i></div>`}</div>
        <div class="acts">${acts}</div></div>`;
      return { id: s.id, html };
    }),
  );
}

function continueMenu(s, anchor) {
  const links = s.links || [];
  if (links.length <= 1) {
    toSw({ op: 'continue', sessionId: s.id, url: links[0]?.url || null });
    return;
  }
  const pop = openPop(
    anchor,
    `<div class="pop-h">Continue on which page? · ${links.length} found</div>` +
      links
        .map(
          (x, i) =>
            `<button class="opt" data-act="l${i}" title="${esc(x.url)}"><span class="fav">${esc((hostOf(x.url)[0] || '?').toUpperCase())}</span><span class="ot"><b>${esc(x.label)}</b><span>${esc(shortUrl(x.url))}</span></span></button>`,
        )
        .join('') +
      `<div class="pop-sep"></div><div class="paste"><input placeholder="Or paste a link" spellcheck="false"><button class="btn small acc" data-act="paste">Go</button></div>`,
    (act, p) => {
      let url = null;
      if (act === 'paste') {
        url = p.querySelector('input').value.trim();
        if (!/^https?:\/\//i.test(url)) return p.querySelector('input').focus();
      } else url = links[Number(act.slice(1))]?.url;
      closePop();
      if (url) toSw({ op: 'continue', sessionId: s.id, url });
    },
  );
  pop.querySelector('input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') pop.querySelector('[data-act="paste"]').click();
  });
}

$('unfList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const id = b.closest('[data-id]').dataset.id;
  const s = S.sessions.find((x) => x.id === id);
  if (!s) return;
  const a = b.dataset.a;
  if (a === 'cont') continueMenu(s, b);
  if (a === 'save') {
    const r = await toSw({ op: 'save', sessionId: id, finish: s.state === 'stopped' });
    toast(r?.jobId ? `Saving ${nameOf(s)}…` : r?.error || 'Could not save');
  }
  if (a === 'keep') {
    await toSw({ op: 'keep-as-is', sessionId: id });
    toast('Kept as it is · the saved file stays');
    refreshSessions();
  }
  if (a === 'drop' && armed(`drop:${id}`, b, 'Discard', 'Discard for good?')) {
    await toSw({ op: 'discard', sessionId: id });
    toast(`Discarded · ${nameOf(s)}`);
    refreshSessions();
  }
});

// ------------------------------------------------------------ history

async function refreshHistory() {
  const { history = [] } = await chrome.storage.local.get('history');
  S.history = Array.isArray(history) ? history : [];
  const ids = S.history.map((h) => h.downloadId).filter((x) => x != null && !S.exists.has(x));
  if (ids.length) {
    const found = await Promise.all(ids.map((id) => chrome.downloads.search({ id }).then((r) => r[0] || null).catch(() => null)));
    ids.forEach((id, i) => S.exists.set(id, !!found[i] && found[i].exists !== false && found[i].state !== 'interrupted'));
  }
  paintCounts();
  if (S.tab === 'hist') paintHist();
}

function histShown() {
  const q = S.query.toLowerCase();
  const weekAgo = Date.now() - 7 * 86400000;
  return S.history.filter((h) => {
    if (S.filter === 'rec' && h.direct) return false;
    if (S.filter === 'direct' && !h.direct) return false;
    if (S.filter === 'week' && h.at < weekAgo) return false;
    if (!q) return true;
    return `${h.name} ${h.title} ${h.host} ${h.path}`.toLowerCase().includes(q);
  });
}

const fileOf = (h) => String(h.path || '').split(/[\\/]/).pop();

function paintHist() {
  const items = histShown();
  const empty = items.length === 0;
  $('histEmpty').hidden = !empty;
  if (empty) {
    const off = S.set && !S.set.store.history;
    $('histEmptyT').textContent = S.history.length ? 'Nothing matches' : off ? 'History is off' : 'Nothing saved yet';
    $('histEmptyS').textContent = S.history.length ? 'Try another word or filter.' : off ? 'Turn it on in Settings, Storage & history.' : 'Every file RedDot saves is listed here.';
  }
  const DOTS = '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg>';
  const X = '<svg width="11" height="11" viewBox="0 0 14 14" stroke="currentColor" stroke-width="1.8"><path d="M3.5 3.5l7 7M10.5 3.5l-7 7"/></svg>';
  $('hgrid').innerHTML = items
    .map((h, i) => {
      const name = h.name || h.title || fileOf(h) || 'video';
      const gone = h.downloadId != null && S.exists.get(h.downloadId) === false;
      const kind = h.direct ? '<span class="pill fast kind">DIRECT</span>' : h.part ? '<span class="pill held kind">PART</span>' : '<span class="pill rec kind">RECORDED</span>';
      const len = h.recorded || h.duration;
      const canFile = h.downloadId != null && !gone;
      const where = h.folder ? 'in your folder' : '';
      return `<div class="hitem" style="--i:${i}" data-id="${esc(h.id)}" tabindex="0"><div class="shot${h.thumb ? '' : ' none'}" style="${shotStyle(h.thumb)}">${kind}${len ? `<span class="dur">${esc(clock(len))}</span>` : ''}
        <div class="hov">${canFile ? '<button data-a="open">Open</button><button data-a="show">Show in folder</button>' : ''}${h.link ? '<button data-a="page">Page</button>' : ''}<button class="x" data-a="rm" title="Remove from history">${X}</button><button class="more" data-a="more" title="More">${DOTS}</button></div></div>
        <div class="info"><div class="card-name" title="${esc(h.path || name)}">${esc(name)}</div><div class="sub">${esc([h.host, h.bytes ? bytes(h.bytes) : '', when(h.at)].filter(Boolean).join(' · '))}</div>${gone ? '<div class="sub gone">The file was moved or deleted</div>' : where ? `<div class="sub">${esc(where)}</div>` : h.partial ? '<div class="sub">Partial (had gaps)</div>' : ''}</div></div>`;
    })
    .join('');
}

async function histAct(h, act, anchor) {
  if (act === 'open') {
    try {
      await chrome.downloads.open(h.downloadId);
    } catch (e) {
      toast(`Couldn't open it: ${e?.message || e}`);
    }
  }
  if (act === 'show') chrome.downloads.show(h.downloadId);
  if (act === 'page' && h.link) openUrl(h.link);
  if (act === 'rm') {
    const { history = [] } = await chrome.storage.local.get('history');
    await chrome.storage.local.set({ history: history.filter((x) => x.id !== h.id) });
    toast('Removed from history · the file stays where it is');
  }
  if (act === 'more') {
    const gone = h.downloadId != null && S.exists.get(h.downloadId) === false;
    const canFile = h.downloadId != null && !gone;
    openPop(
      anchor,
      (canFile ? `<button class="opt" data-act="open"><span class="ot"><b>Open</b></span></button><button class="opt" data-act="show"><span class="ot"><b>Show in Downloads</b></span></button>` : '') +
        (h.link ? `<button class="opt" data-act="page"><span class="ot"><b>Reopen the page</b><span>${esc(shortUrl(h.link))}</span></span></button>` : '') +
        `<div class="pop-sep"></div><button class="opt danger" data-act="rm"><span class="ot"><b>Remove from history</b></span></button>`,
      (a) => {
        closePop();
        histAct(h, a);
      },
    );
  }
}

$('hgrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const h = S.history.find((x) => String(x.id) === b.closest('[data-id]').dataset.id);
  if (h) histAct(h, b.dataset.a, b);
});
$('hSearch').addEventListener('input', (e) => {
  S.query = e.target.value.trim();
  paintHist();
});
$('hChips').addEventListener('click', (e) => {
  const c = e.target.closest('[data-f]');
  if (!c) return;
  S.filter = c.dataset.f;
  for (const x of $$('#hChips .chip')) x.classList.toggle('on', x === c);
  paintHist();
});

// ------------------------------------------------------------ settings: generic controls

function paintControls() {
  const s = S.set;
  for (const t of $$('[data-set]')) t.classList.toggle('on', !!get(s, t.dataset.set));
  for (const g of $$('[data-seg]')) {
    const v = String(get(s, g.dataset.seg));
    for (const b of $$('button', g)) b.classList.toggle('on', b.dataset.v === v);
  }
  for (const sel of $$('[data-sel]')) sel.value = String(get(s, sel.dataset.sel));
  $('hlThick').value = s.hl.thick;
  $('hlOwn').hidden = s.hl.col !== 'own';
  $('hlOwn').value = s.hl.own || tokens.ownHighlight;
  $('ownCol').value = s.look.own || tokens.ownAccent;
  for (const b of $$('button.sw')) b.classList.toggle('on', b.dataset.p === s.look.palette);
  paintNames();
}

// ------------------------------------------------------------ settings: the file name's parts

// The same made-up video for both examples; its time is when Settings opened.
const SAMPLE = { name: 'Pasta in 30 seconds', site: 'x.com', at: Date.now(), duration: 72, width: 1080, height: 1920, who: '@kitchen', page: 'Home / X' };
const SOUND_SAMPLE = { name: 'Night Drive', artist: 'Kaleo Vance', album: 'Lanterns', site: 'music.example.com', at: SAMPLE.at, duration: 222, page: 'Night Drive · Kaleo Vance' };
const IMAGE_SAMPLE = { name: 'Beach at sunset', site: 'example.com', at: SAMPLE.at, page: 'Coastline, a photo set' };
const PART_NAME = Object.fromEntries(NAME_PARTS);
// What each list may hold, and how its parts are called there (a sound's
// Name is its Title).
const LIST = {
  named: { parts: ['name', 'site', 'date', 'time', 'length', 'quality', 'who', 'page'], keep: 'name', ext: 'mp4', sample: SAMPLE },
  unnamed: { parts: ['site', 'date', 'time', 'length', 'quality', 'who', 'page'], keep: null, ext: 'mp4', sample: { ...SAMPLE, name: '' } },
  audio: { parts: ['artist', 'name', 'album', 'site', 'date', 'time', 'length', 'page'], keep: null, ext: 'm4a', sample: SOUND_SAMPLE, sep: SOUND_SEP, label: { name: 'Title' } },
  image: { parts: ['name', 'site', 'date', 'time', 'page'], keep: 'name', ext: 'jpg', sample: IMAGE_SAMPLE },
};
const partLabel = (which, p) => LIST[which].label?.[p] || PART_NAME[p];
const ARROW = (d) => `<svg viewBox="0 0 10 10" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const partsOf = (which) => S.set.save[which];

function paintNames() {
  for (const row of $$('[data-names]')) {
    const which = row.dataset.names;
    const parts = partsOf(which);
    const L = LIST[which];
    row.querySelector('.nex').innerHTML = `Example: <b>${esc(fileBase(parts, L.sample, L.sep))}.${L.ext}</b>${L.sep ? ` · parts join with “${esc(L.sep.trim())}”` : ''}`;
    const box = row.querySelector('.npl');
    const sig = parts.join('|');
    if (box.dataset.sig === sig) continue;
    box.dataset.sig = sig;
    const from = new Map($$('.npart', box).map((n) => [n.dataset.p, n.getBoundingClientRect()]));
    const held = document.activeElement?.closest?.('.npart');
    const focus = held && box.contains(held) ? [held.dataset.p, document.activeElement.dataset.m] : null;
    box.innerHTML = parts
      .map((p, i) => {
        const t = partLabel(which, p);
        const keep = p === LIST[which].keep || parts.length === 1; // a name needs its Name, and never nothing
        return `<span class="npart" data-p="${p}"><button data-m="-1" title="Move ${t} left" aria-label="Move ${t} left"${i ? '' : ' disabled'}>${ARROW('M6.5 1.5L3 5l3.5 3.5')}</button><b>${t}</b><button data-m="1" title="Move ${t} right" aria-label="Move ${t} right"${i < parts.length - 1 ? '' : ' disabled'}>${ARROW('M3.5 1.5L7 5 3.5 8.5')}</button>${keep ? '' : `<button class="x" data-m="0" title="Remove ${t}" aria-label="Remove ${t}">${ARROW('M2 2l6 6M8 2L2 8')}</button>`}</span>`;
      })
      .join('');
    // A part that changed places slides there, so the eye can follow it.
    if (!root.classList.contains('motion-off') && !root.classList.contains('motion-reduced')) {
      for (const n of $$('.npart', box)) {
        const was = from.get(n.dataset.p);
        const is = n.getBoundingClientRect();
        if (was && (was.left !== is.left || was.top !== is.top)) n.animate([{ transform: `translate(${was.left - is.left}px, ${was.top - is.top}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' });
      }
    }
    if (focus) {
      const chip = box.querySelector(`[data-p="${focus[0]}"]`);
      (chip?.querySelector(`[data-m="${focus[1]}"]:not(:disabled)`) || chip?.querySelector('button:not(:disabled)'))?.focus();
    }
  }
}

function setParts(which, parts) {
  S.set.save[which] = cleanParts(parts, which);
  paintNames();
  setSetting(`save.${which}`, S.set.save[which]);
}

for (const row of $$('[data-names]')) {
  const which = row.dataset.names;
  row.addEventListener('click', (e) => {
    const b = e.target.closest('.npart button');
    if (!b) return;
    const p = b.closest('.npart').dataset.p;
    const parts = [...partsOf(which)];
    const i = parts.indexOf(p);
    const move = Number(b.dataset.m);
    parts.splice(i, 1);
    if (move) parts.splice(i + move, 0, p);
    setParts(which, parts);
  });
  // Every part with a tick on the ones in use; it stays open, so several can
  // be put in (or taken out) at once.
  row.querySelector('[data-add]').addEventListener('click', (e) => {
    const L = LIST[which];
    const list = () =>
      L.parts
        .filter((p) => p !== L.keep)
        .map((p) => {
          const on = partsOf(which).includes(p);
          const t = partLabel(which, p);
          return `<button class="opt tick${on ? ' on' : ''}" data-act="${p}"${on && partsOf(which).length === 1 ? ' disabled' : ''}><i></i><span class="ot"><b>${t}</b><span>${esc(fileBase([p], L.sample))}</span></span></button>`;
        })
        .join('');
    const body = () => `<div class="pop-h">Parts of the name</div>${list()}`;
    openPop(e.currentTarget, body(), (act, pop) => {
      const parts = partsOf(which);
      setParts(which, parts.includes(act) ? parts.filter((x) => x !== act) : [...parts, act]);
      pop.innerHTML = body();
    });
  });
}

document.addEventListener('click', (e) => {
  const tg = e.target.closest('[data-set]');
  if (tg) {
    const path = tg.dataset.set;
    setSetting(path, !get(S.set, path));
    return;
  }
  const sb = e.target.closest('[data-seg] button');
  if (sb) {
    const g = sb.closest('[data-seg]');
    setSetting(g.dataset.seg, g.hasAttribute('data-num') ? Number(sb.dataset.v) : sb.dataset.v);
  }
});
for (const sel of $$('[data-sel]')) {
  sel.addEventListener('change', () => setSetting(sel.dataset.sel, sel.hasAttribute('data-num') ? Number(sel.value) : sel.value));
}
$('hlThick').addEventListener('input', (e) => setSetting('hl.thick', Number(e.target.value)));
$('hlOwn').addEventListener('input', (e) => setSetting('hl.own', e.target.value));

// Palette swatches, then "Yours" (its own colour picker).
$('sws').innerHTML =
  Object.entries(tokens.palettes)
    .map(([k, [n, dark, light]]) => `<span class="swc"><button class="sw" data-p="${k}" title="${n}" style="--sw:${dark}" data-light="${light}"></button><span class="swl">${n}</span></span>`)
    .join('') + `<span class="swc"><button class="sw custom" data-p="own" title="Your colour"></button><span class="swl">Yours</span></span>`;
$('sws').addEventListener('click', (e) => {
  const b = e.target.closest('button.sw');
  if (!b) return;
  if (b.dataset.p === 'own') $('ownCol').click();
  setSetting('look.palette', b.dataset.p);
});
$('ownCol').addEventListener('input', (e) => setSetting('look', { own: e.target.value, palette: 'own' }));

// ------------------------------------------------------------ settings: Saving

async function paintFolder() {
  const s = S.set.save;
  const phone = PLAT.mobile || !canPickFolders();
  const state = s.folder && !phone ? await folderState('save') : 'none';
  $('fpathT').textContent = phone ? `Downloads › ${s.phFolder || 'RedDot'}` : s.folder || `Downloads › ${s.phFolder || 'RedDot'}`;
  $('resetFolder').hidden = phone || !s.folder;
  $('allowFolder').hidden = !(s.folder && state === 'prompt');
  $('fpathT').parentElement.classList.toggle('warn', !!s.folder && state !== 'granted' && !phone);
  $('chooseFolder').textContent = phone ? 'Name the folder' : 'Choose folder';
  $('fpathSub').textContent = phone
    ? 'Phone browsers keep downloads in Downloads; this names the folder inside it.'
    : !s.folder
      ? 'The default. Choose folder picks any folder on this computer.'
      : state === 'granted'
        ? s.ask
          ? 'Ask where to save is on, so the browser asks each time instead.'
          : 'Saved straight into this folder.'
        : state === 'prompt'
          ? 'The browser wants permission again (it asks after a restart). Until you allow it, files go to Downloads › RedDot.'
          : 'RedDot lost this folder (moved or deleted). Files go to Downloads › RedDot until you choose again.';
}

$('chooseFolder').addEventListener('click', async (e) => {
  if (PLAT.mobile || !canPickFolders()) {
    const pop = openPop(
      e.currentTarget,
      `<div class="sub pop-t">Phone browsers can't let an extension pick a folder. Files go to Downloads, into:</div><div class="paste"><input value="${esc(S.set.save.phFolder || 'RedDot')}" spellcheck="false"><button class="btn small acc" data-act="ok">Save</button></div>`,
      async (act, p) => {
        const v = p.querySelector('input').value.trim().replace(/[\\/:*?"<>|]/g, '').slice(0, 60);
        if (!v) return;
        closePop();
        await setSetting('save.phFolder', v);
        toast(`Saving to Downloads › ${v}`);
      },
    );
    pop.querySelector('input').select();
    return;
  }
  try {
    const dir = await showDirectoryPicker({ id: 'reddot-save', mode: 'readwrite', startIn: 'videos' });
    await setHandle('save', dir);
    await setSetting('save.folder', dir.name);
    toast(`Saving to ${dir.name}`);
  } catch (err) {
    if (err?.name !== 'AbortError') toast(`That folder can't be used: ${err?.message || err}`);
  }
});
$('allowFolder').addEventListener('click', async () => {
  const st = await folderState('save', { ask: true });
  toast(st === 'granted' ? 'Allowed · saving straight into your folder again' : 'Not allowed · files keep going to Downloads › RedDot');
  paintFolder();
});
$('resetFolder').addEventListener('click', async () => {
  await dropHandle('save').catch(() => {});
  await setSetting('save.folder', null);
  toast('Back to Downloads › RedDot');
});

// ------------------------------------------------------------ settings: Dock, Hover tool

$('resetPos').addEventListener('click', async () => {
  await chrome.storage.local.remove('dockGeo');
  chrome.runtime.sendMessage({ type: 'dock-reset' }).catch(() => {});
  toast('The dock goes back to its default spot');
});

async function paintKeys() {
  const cmds = await chrome.commands.getAll().catch(() => []);
  for (const k of $$('[data-key]')) {
    const c = cmds.find((x) => x.name === k.dataset.key);
    const sc = c?.shortcut || '';
    k.textContent = sc || 'Not set';
    k.classList.toggle('none', !sc);
  }
}

// ------------------------------------------------------------ settings: Storage & history

async function paintSpace() {
  // The worker's view (extras.js spaceNow): the store, files kept for Try
  // again, pieces left of no recording, the room left.
  const sp = await toSw({ op: 'space' });
  const hist = new Blob([JSON.stringify(S.history)]).size;
  const rec = sp?.usage || 0;
  const sum = rec + hist || 1;
  $('space').querySelector('.sp-rec').style.width = `${(rec / sum) * 100}%`;
  $('space').querySelector('.sp-hist').style.width = `${(hist / sum) * 100}%`;
  const unf = unfinishedOf(S.sessions).length;
  $('spaceT').textContent = `${bytes(rec)} recordings (${unf} unfinished) · ${bytes(hist)} history`;
  $('spaceHeld').textContent = heldLine(sp);
}

// Free up space, in Settings and atop the Recordings tab: never a recording
// (Clear unfinished does that), and it says what it freed.
async function freeUp(btn) {
  const was = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Freeing…';
  const res = await toSw({ op: 'free-space' });
  btn.disabled = false;
  btn.textContent = was;
  toast(freedLine(res));
  await refreshSessions();
  if (S.tab === 'set') paintSpace();
}
$('freeSpace').addEventListener('click', (e) => freeUp(e.currentTarget));
$('freeNow').addEventListener('click', (e) => freeUp(e.currentTarget));

$('clearUnf').addEventListener('click', async (e) => {
  const rows = unfinishedOf(S.sessions);
  if (!rows.length) return toast('No unfinished recordings to clear');
  if (!armed('clearUnf', e.currentTarget, 'Clear unfinished', `Delete ${rows.length}?`)) return;
  for (const s of rows) await toSw(s.finished ? { op: 'keep-as-is', sessionId: s.id } : { op: 'discard', sessionId: s.id });
  toast(`Cleared ${rows.length} unfinished recording${rows.length > 1 ? 's' : ''}`);
  await refreshSessions();
  paintSpace();
});
$('clearHist').addEventListener('click', async (e) => {
  if (!S.history.length) return toast('History is already empty');
  if (!armed('clearHist', e.currentTarget, 'Clear history', 'Clear it all?')) return;
  await chrome.storage.local.remove('history');
  toast('History cleared · your files stay where they are');
});

// ------------------------------------------------------------ settings: Appearance preview (the real sight)

const prevHost = document.createElement('div');
prevHost.style.cssText = 'position:absolute;inset:0';
$('hlPrev').append(prevHost);
const prevShadow = prevHost.attachShadow({ mode: 'open' });
prevShadow.innerHTML =
  `<style>${SIGHT_CSS}\n.hl{position:absolute;left:30px;top:40px;width:calc(100% - 60px);height:calc(100% - 64px);pointer-events:auto;cursor:pointer}</style>` +
  '<div class="hl"><span class="br tl"></span><span class="br tr"></span><span class="br bl"></span><span class="br brr"></span><span class="sweep"></span><span class="dash"></span><span class="ret"></span><span class="tag"><span class="tv"></span><span class="hlname">preview</span></span></div>';
const prevHl = prevShadow.querySelector('.hl');

function paintPreview() {
  const h = S.set.hl;
  prevHl.className = `hl on s-${h.style} a-${h.anim}${h.dash ? '' : ' nodash'}`;
  prevHl.querySelector('.tv').textContent = h.click === 'pick' ? (PLAT.touch ? 'Tap to pick ·' : 'Click to pick ·') : '';
}
function replayPreview() {
  if (!prevHl.isConnected || !$('hlPrev').offsetParent) return;
  prevHl.classList.remove('on');
  void prevHl.offsetWidth;
  setTimeout(() => prevHl.classList.add('on'), 260);
}
setInterval(replayPreview, 3200);
$('hlPrev').addEventListener('click', replayPreview);

// ------------------------------------------------------------ settings: Private windows

async function paintPrivate() {
  const ok = await chrome.extension.isAllowedIncognitoAccess().catch(() => null);
  const p = $('privPill');
  p.textContent = ok ? 'ALLOWED' : ok === false ? 'NOT ALLOWED' : 'UNKNOWN';
  p.className = `pill ${ok ? 'ready' : 'held'}`;
  $('privWarn').hidden = !!ok;
  S.private = ok;
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-act]');
  if (!a || a.closest('.pop')) return;
  if (a.dataset.act === 'keys') openUrl('chrome://extensions/shortcuts');
  if (a.dataset.act === 'details') openUrl(`chrome://extensions/?id=${chrome.runtime.id}`);
});

// ------------------------------------------------------------ settings: About (the signature card) and updates

const ABOUT = {
  maker: {
    handle: 'niccc2007',
    tail: 'Open source, GPL-3.0, no ads, no accounts, no paywalls.',
    support: {
      url: 'https://ko-fi.com/thethirdy2007',
      text: 'Free and open source, always. Nothing is locked — Any value helps especially for a student like me. You could help my daily: Public transportation, food, and school supplies/materials.',
    },
    mark: { viewBox: '0 0 24 24', strokeWidth: 1.6, paths: ['M6 18V6l12 12V6', 'M4.5 20.4c5-1.6 11-2.2 15 .2'] },
  },
  app: {
    name: 'RedDot',
    iconSvg:
      '<svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="7.2" fill="none" stroke="var(--sig-fg2)" stroke-width="1.6"/><circle cx="10" cy="10" r="3.3" fill="var(--c-rec)"/></svg>',
    description: "Records the videos and sound a page plays, from inside the page, following each one's own timeline, and saves its images. Save all of it or just a part.",
    report: { url: 'https://github.com/uukjtisa/reddot/issues/new/choose', subtitle: 'Or suggest something. On GitHub, so it needs a GitHub account' },
    source: { url: 'https://github.com/uukjtisa/reddot' },
    licence: { url: 'https://www.gnu.org/licenses/gpl-3.0.html', name: 'GNU General Public License v3.0' },
    siblings: [{ name: 'Trawl', what: 'A recommended multi-platform media downloader', url: 'https://github.com/uukjtisa/trawl', icon: 'download' }],
    credits: [
      { name: 'mediabunny 1.66.7', what: 'writes the MP4, M4A and Opus files, vendored unmodified', licence: 'MPL-2.0' },
      { name: '@mediabunny/mp3-encoder 1.66.7', what: 'makes MP3s with LAME 3.100 inside, one import path changed', licence: 'MPL-2.0 · LGPL-2' },
    ],
    version: VERSION,
  },
};

let aboutApi = null;
let checking = false;

function updPanel() {
  const U = S.update;
  if (S.updating) {
    return {
      subtitle: S.updating.text,
      after: `<div class="sig-upd"><div class="sig-upd-bar"><i style="width:${Math.round(S.updating.pct * 100)}%"></i></div><div class="sig-upd-note">Don't close this page until RedDot reloads.</div></div>`,
    };
  }
  if (checking) return { subtitle: 'Checking GitHub…', after: '<div class="sig-upd"><div class="sig-upd-bar"><i style="width:60%"></i></div></div>' };
  const auto = `<label class="updauto"><button class="tg${S.set?.upd.auto ? ' on' : ''}" data-set="upd.auto"></button>Check once a day (asks GitHub for the latest release)</label>`;
  if (U?.available && newer(U.latest, VERSION)) {
    const pc = !PLAT.mobile && canPickFolders();
    const steps = pc
      ? `Update now ${S.linked ? 'writes the new files into your RedDot folder and reloads RedDot.' : "asks once for RedDot's folder (the one you loaded unpacked), then writes the new files there and reloads RedDot."} By hand: download <b>RedDot.zip</b>, replace the files in that folder, press Reload on the extensions page.`
      : "Download <b>RedDot.zip</b> from the release, replace the files in the RedDot folder you loaded, then reload RedDot on your browser's extensions page.";
    return {
      available: U.latest,
      panel: `<div class="sig-upd-acts">${pc && U.zip ? '<button class="sig-btn sig-primary" data-upd="now">Update now</button>' : ''}<button class="sig-btn" data-upd="page">Go to release page</button></div><div class="sig-upd-note">${steps}</div>`,
      after: auto,
    };
  }
  const sub = !U ? 'Check for updates' : U.error ? `Couldn't check: ${U.error}` : U.latest ? `Up to date · checked ${ago(U.checkedAt)}` : `No release yet · checked ${ago(U.checkedAt)}`;
  return { subtitle: sub, after: auto };
}

function paintUpd() {
  if (aboutApi) aboutApi.set(updPanel());
  const avail = S.update?.available && newer(S.update.latest, VERSION);
  $('topVer').textContent = avail ? `v${VERSION} · v${S.update.latest} is out` : `v${VERSION}`;
  $('topVer').classList.toggle('upd', !!avail);
  paintGroupList();
}

async function checkNow() {
  if (checking || S.updating) return;
  checking = true;
  paintUpd();
  const r = await toSw({ op: 'update-check' });
  checking = false;
  if (r?.error) S.update = { ...(S.update || {}), error: r.error, checkedAt: Date.now() };
  else if (r) S.update = r;
  paintUpd();
  if (r && !r.error) toast(r.available ? `v${r.latest} is out` : r.latest ? "You're on the latest version" : 'No release published yet');
}

async function runUpdate() {
  if (S.updating) return;
  // Updating reloads RedDot. Videos pick up again after that; a call could not.
  if (S.sessions.some((s) => s.method === 'call' && s.attached)) return toast('A call is recording. Stop it first, then update.');
  S.updating = { text: 'Starting…', pct: 0.02 };
  paintUpd();
  try {
    const done = await updateNow(S.update, (text, pct) => {
      S.updating = { text, pct };
      paintUpd();
    });
    S.updating = { text: `Installed v${done.version} · reloading RedDot…`, pct: 1 };
    paintUpd();
  } catch (e) {
    S.updating = null;
    paintUpd();
    if (e?.name !== 'AbortError') toast(e?.message || String(e));
  }
}

function renderAbout() {
  if (!globalThis.SignatureAbout) return;
  aboutApi = globalThis.SignatureAbout.render($('about'), {
    ...ABOUT,
    theme: S.set && isLight(S.set.look) ? 'light' : 'dark',
    derive: true,
    reduced: root.classList.contains('motion-off') || root.classList.contains('motion-reduced'),
    onOpen: openUrl,
    onVersion: () => checkNow(),
  });
  const note = document.createElement('p');
  note.className = 'about-note';
  note.textContent = "Save only what you're allowed to. RedDot doesn't break DRM.";
  $('about').querySelector('.sig-wrap')?.after(note);
  paintUpd();
}

$('about').addEventListener('click', (e) => {
  const b = e.target.closest('[data-upd]');
  if (!b) return;
  if (b.dataset.upd === 'now') runUpdate();
  if (b.dataset.upd === 'page') openUrl(S.update?.page || RELEASES);
});
$('topVer').addEventListener('click', () => go('set/g-about'));

// ------------------------------------------------------------ settings: the phone's group list

function groupSub(id) {
  const s = S.set;
  if (!s) return '';
  const pal = s.look.palette === 'own' ? 'your colour' : `${tokens.palettes[s.look.palette]?.[0] || 'Sight'} palette`;
  const sizes = { source: 'Same as source', auto: 'Auto (1080p+)' };
  return {
    'g-save': `${s.save.auto ? 'Auto-save at 100%' : 'Saves when you say'} · Downloads › ${s.save.phFolder || 'RedDot'}`,
    'g-media': `Sound ${s.media.sound === 'mp3' ? 'as MP3' : 'as sent'} · images ${s.media.image === 'original' ? 'as sent' : `as ${s.media.image.toUpperCase()}`}`,
    'g-rec': `${sizes[s.rec.size] || `${s.rec.size}p`} · sound ${s.rec.sound ? 'on' : 'off'}`,
    'g-call': `${s.call.notice ? 'Shows up when a call starts' : 'Opens when you ask'} · my mic ${s.call.mic ? 'on' : 'off'}`,
    'g-dock': `${s.dock.autoOpen ? 'Opens by itself' : 'Opens on the icon'} · animations ${s.dock.motion}`,
    'g-hover': `Press and hold on a phone · ${[s.hover.hold && 'hold', s.hover.auto && 'auto-record'].filter(Boolean).join(' + ') || 'catch only'}`,
    'g-store': `${s.store.history ? 'History on' : 'History off'} · unfinished kept ${Number(s.store.keepDays) > 0 ? `${s.store.keepDays} days` : 'until deleted'}`,
    'g-look': `${{ dark: 'Dark', light: 'Light', system: 'System' }[s.look.theme]} · ${pal}`,
    'g-priv': S.private ? 'Allowed by the browser' : S.private === false ? 'Not allowed by the browser' : '',
    'g-about': `v${VERSION}${S.update?.available && newer(S.update.latest, VERSION) ? ` · v${S.update.latest} is out` : ''} · GPL-3.0`,
  }[id];
}

function paintGroupList() {
  $('sgl').innerHTML = GROUPS.map(
    ([id, n, ic]) =>
      `<button data-g="${id}"><span class="gi"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">${ic}</svg></span><span class="gt"><b>${esc(n)}</b><span class="sub${(id === 'g-priv' && S.private === false) || (id === 'g-about' && S.update?.available) ? ' warn' : ''}">${esc(groupSub(id))}</span></span><span class="chev">&#9654;</span></button>`,
  ).join('');
}
$('sgl').addEventListener('click', (e) => {
  const b = e.target.closest('[data-g]');
  if (b) go(`set/${b.dataset.g}`);
});
$('phBack').addEventListener('click', () => go('set'));

// The settings nav on a computer follows the scroll.
for (const b of $$('#snav button')) {
  b.addEventListener('click', () => {
    markNav(b.dataset.go);
    $(b.dataset.go).scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
const spy = new IntersectionObserver(
  (es) => {
    const vis = es.filter((x) => x.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (vis && !narrow()) markNav(vis.target.id);
  },
  { rootMargin: '-90px 0px -60% 0px' },
);
for (const g of $$('#setBody .group')) spy.observe(g);

function paintSettings() {
  if (!S.set) return;
  paintControls();
  paintFolder();
  calls.paintSettings();
  paintKeys();
  paintSpace();
  paintPrivate().then(paintGroupList);
  paintPreview();
  paintGroupList();
}

// ------------------------------------------------------------ the look, and live updates

function applyLook() {
  applyTheme(root, S.set);
  const wasLight = $('about').classList.contains('sig-light');
  const light = isLight(S.set.look);
  if (!aboutApi || wasLight !== light) renderAbout();
  $('about').classList.toggle('sig-reduced', root.classList.contains('motion-off') || root.classList.contains('motion-reduced'));
}

for (const b of $$('[data-tab]')) b.addEventListener('click', () => go(b.dataset.tab));
addEventListener('hashchange', route);
addEventListener('resize', () => {
  const was = narrow();
  layout();
  if (was !== narrow()) showTab();
});

// Saves running now. Asked of the worker once a second, and told by the
// saver in between. The Active tab lists them in full; the other tabs show
// the running ones in a small strip above.
async function refreshJobs() {
  const list = await toSw({ op: 'jobs' });
  if (!Array.isArray(list)) return;
  const was = S.jobs;
  S.jobs = new Map(list.map((j) => [j.jobId, j]));
  // The worker writes progress a tenth at a time: never back from what the
  // saver itself has said.
  for (const [id, j] of S.jobs) {
    const w = was.get(id);
    if (w && w.phase === j.phase && w.pct > j.pct) j.pct = w.pct;
  }
  paintJobs();
}
function noteJob(msg) {
  const was = S.jobs.get(msg.jobId);
  if (!was) return refreshJobs();
  if (ENDED.has(was.phase) && !ENDED.has(msg.phase)) return;
  S.jobs.set(msg.jobId, { ...was, ...msg });
  paintJobsSoon();
  if (ENDED.has(msg.phase)) refreshSessions();
}
// Several saves send progress together: one repaint for all of them, at
// most five a second, instead of one per message.
let jobPaint = 0;
function paintJobsSoon() {
  if (jobPaint) return;
  jobPaint = setTimeout(() => {
    jobPaint = 0;
    paintJobs();
  }, 200);
}
function paintJobs() {
  paintCounts();
  if (S.tab === 'now') paintNow();
  paintSaving();
}

function paintSaving() {
  const jobs = [...S.jobs.values()].filter(running);
  $('saving').hidden = !jobs.length || S.tab === 'now';
  if ($('saving').hidden) return;
  $('savingList').innerHTML = jobs
    .map((j) => {
      const s = S.sessions.find((x) => x.id === j.sessionId);
      const what = j.direct ? 'Direct copy' : j.kind === 'part' ? 'Part' : 'Recording';
      const pct = Number.isFinite(j.pct) ? Math.round(Math.min(100, Math.max(0, j.pct > 1 ? j.pct : j.pct * 100))) : null;
      return `<div class="sjob"><b>${esc(j.name || (s ? nameOf(s) : what))}</b><span>${esc(what)} · ${esc(j.phase)}${pct != null ? ` <span class="pct">${pct}%</span>` : ''}</span><div class="sbar"><i style="width:${pct ?? 0}%"></i></div></div>`;
    })
    .join('');
}
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg?.type) return;
  if (msg.type === 'sessions-changed' || msg.type === 'keep') refreshSessions();
  if (msg.type === 'job') noteJob(msg);
  if (msg.type === 'job-gone') refreshJobs();
  if (msg.type === 'call-status') calls.status(msg);
  if (msg.type === 'status' && msg.sessionId) noteStatus(msg);
  if (msg.type === 'mic') calls.paintSettings();
});
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.history) refreshHistory().then(() => S.tab === 'set' && paintSpace());
  if (ch.update) {
    S.update = ch.update.newValue || null;
    paintUpd();
  }
});
onSettings((s) => {
  S.set = s;
  applyLook();
  if (S.tab === 'set') paintSettings();
  if (S.tab === 'now') paintUnf();
  if (S.tab === 'hist') paintHist();
  paintUpd();
});
try {
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => S.set && applyLook());
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => S.set && applyLook());
} catch {
  /* no media queries */
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    paintKeys();
    if (S.tab === 'set') paintPrivate().then(paintGroupList);
  }
});

// Recording time moves while the page is open.
setInterval(() => {
  if (document.hidden) return;
  if (S.tab === 'now' || (S.tab === 'set' && S.group === 'g-store')) refreshSessions();
}, 1500);

async function init() {
  applyTokens(root);
  S.set = await getSettings();
  layout();
  applyLook();
  const got = await chrome.storage.local.get('update');
  S.update = got.update || null;
  S.linked = await hasFolder();
  await Promise.all([refreshSessions(), refreshHistory()]);
  route();
  // Only now: what is shown of the saves depends on the tab.
  refreshJobs();
  setInterval(refreshJobs, 1000);
  paintUpd();
  // A check older than a day refreshes when About is opened.
  if (S.tab === 'set' && S.group === 'g-about' && (!S.update || Date.now() - (S.update.checkedAt || 0) > 86400000)) checkNow();
}
init();
