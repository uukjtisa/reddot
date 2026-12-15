// The dock: the one control surface. It lives in an extension iframe in the
// tab's top frame, talks to the page agents with tabs.sendMessage and to the
// service worker with runtime messages, and never holds recording data.
//
// One card per playback on the page, one open at a time; the open card holds
// the controls (#body), including that video's direct copies and every save
// of it. The page is re-read every second. Cards, rows and buttons are keyed
// and updated in place, never rebuilt wholesale, so a click cannot land on a
// button that was replaced between press and release.

import { applyTokens, tokens } from '../kit/tokens.js';
import { clock, sameVideo, streamKey, titleFromUrl, safeTitle, copyExt } from '../kit/names.js';
import { classify, listed } from '../kit/shapes.js';
import { shortUrl } from '../kit/links.js';
import { platform } from '../kit/platform.js';

const tabId = Number(new URL(location.href).searchParams.get('tab'));
const SCAN_MS = 1000;
const FRAME_STALE_MS = 2500;
const STATUS_STALE_MS = 3000;
const JOB_SHOW_MS = 60000;
const SHOT_GAP_MS = 1500;
const SAME_LENGTH = 1.5;
const ENDED = new Set(['saved', 'error', 'cancelled', 'skipped']);

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};
const show = (node, on) => {
  if (node.hidden === !on) return;
  node.hidden = !on;
};

const S = {
  expanded: true,
  frames: new Map(), // frameId -> { videos, waiting, manifests, shape, frameUrl, at }
  status: new Map(), // sessionId -> { ...status, frameId, at }
  open: null, // key of the open card
  openByUser: false,
  errors: new Map(), // `${frameId}:${videoId}` -> { message, sig }
  sessions: [],
  cands: [],
  candSig: '',
  candAt: 0,
  jobs: new Map(), // jobId -> job (+ seenAt)
  jobCard: new Map(), // jobId -> card key or `u:${sessionId}` (an Unfinished row)
  sessCard: new Map(), // sessionId -> card key it was last shown on
  moved: new Map(), // jobId -> { pct, at }: when its progress last changed
  snooze: new Map(), // jobId -> time until which "stuck" is not shown
  confirmDiscard: null,
  contMenu: null, // session whose "continue" list is open
  discarding: new Set(),
  keep: { held: false, needClick: false },
  thumbs: new Map(), // `${frameId}:${videoId}` -> { sig, url, pending }
  shotAt: 0,
  tabTitles: new Map(),
  model: null,
  typed: new Map(), // name key -> the name typed for that video (kept in storage.local)
  renamed: new Map(), // sessionId -> the detected name last sent to it
};

// ------------------------------------------------------------ names
//
// One name per video, shown in its card's header and used for both the
// recording and the direct copy. Typed wins; otherwise the best detected
// name, which keeps following detection: a site's own caption, a heading or
// label near the player, a direct copy's file name when the only other
// choice is the page's title, then the page's title. Names never repeat on
// the page: a handle, the length or a number is added to tell them apart.

const TYPED_KEY = 'typedNames';
const TYPED_MAX = 300;

// What a typed name is kept under: the video's own link when it has one, else
// its source, so it survives a reload, and the recording when there is one.
function nameKey(c) {
  if (c.sessionId) return `s:${c.sessionId}`;
  const v = c.v;
  if (!v) return null;
  return `v:${v.link || (v.src && streamKey(v.src)) || `${S.frames.get(0)?.frameUrl || ''}#${v.id}`}`;
}

function typedFor(c) {
  const s = c.sessionId ? sessionById(c.sessionId) : null;
  const own = S.typed.get(nameKey(c));
  if (own) return own;
  if (s?.typed && s.name) return s.name;
  const before = c.v ? S.typed.get(nameKey({ v: c.v })) : null;
  return before || '';
}

async function loadTyped() {
  try {
    const got = (await chrome.storage.local.get(TYPED_KEY))[TYPED_KEY] || {};
    for (const [k, x] of Object.entries(got)) S.typed.set(k, x.name);
  } catch {
    /* none yet */
  }
}

let typedSave = null;
function saveTyped() {
  clearTimeout(typedSave);
  typedSave = setTimeout(writeTyped, 150);
}
async function writeTyped() {
  {
    const got = (await chrome.storage.local.get(TYPED_KEY).catch(() => ({})))[TYPED_KEY] || {};
    for (const k of Object.keys(got)) if (!S.typed.has(k)) delete got[k];
    for (const [k, name] of S.typed) got[k] = { name, at: got[k]?.name === name ? got[k].at : Date.now() };
    const keep = Object.entries(got).sort((a, b) => b[1].at - a[1].at).slice(0, TYPED_MAX);
    await chrome.storage.local.set({ [TYPED_KEY]: Object.fromEntries(keep) }).catch(() => {});
  }
}
// The page going away takes the dock with it: write what is pending first.
addEventListener('pagehide', () => {
  if (typedSave) writeTyped();
});

// The best detected name, before it is made unique.
function detectedName(c) {
  const v = c.v;
  const s = c.sessionId ? sessionById(c.sessionId) : null;
  if (v) {
    const own = v.from && v.from !== 'page' ? v.name : '';
    if (own) return own;
    for (const x of c.cands || []) {
      const t = x.ok && titleFromUrl(x.url);
      if (t) return t;
    }
    if (v.name) return v.name;
    if (v.who) return v.who;
  }
  const n = c.w?.name || (s && !s.typed ? s.name : '') || c.st?.name || '';
  if (n) return n;
  if (!v) return s?.title || 'Recording';
  if (c.frameId !== 0) return 'Embedded player';
  return v.main ? 'Main player' : `Video ${c.index}`;
}

// Detected names, made unique across the page's cards.
function nameCards(list) {
  for (const c of list) c.detected = detectedName(c);
  const groups = new Map();
  for (const c of list) {
    const k = c.detected.toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const tells = [
      (c) => (c.v?.who && !c.detected.includes(c.v.who) ? c.v.who : ''),
      (c) => (cardLength(c) === 'LIVE' ? '' : cardLength(c)),
      (c) => String(c.index),
    ];
    for (const tell of tells) {
      const names = group.map((c) => (tell(c) ? `${c.detected} · ${tell(c)}` : c.detected));
      if (new Set(names.map((n) => n.toLowerCase())).size === group.length || tell === tells[tells.length - 1]) {
        group.forEach((c, i) => (c.detected = names[i]));
        break;
      }
    }
  }
}

// ------------------------------------------------------------ messaging

const toFrame = (frameId, msg) => chrome.tabs.sendMessage(tabId, msg, { frameId }).catch(() => {});
const toTab = (msg) => chrome.tabs.sendMessage(tabId, msg).catch(() => {});
const toSw = (msg) => chrome.runtime.sendMessage({ to: 'sw', ...msg });

const videoSig = (v) => (v ? `${v.width}x${v.height}|${v.duration}|${v.srcKind}|${v.ready}` : '');

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || !msg.type) return;
  const fromTab = sender.tab?.id === tabId;
  switch (msg.type) {
    case 'videos':
      if (!fromTab) return;
      S.frames.set(sender.frameId, { ...msg, at: Date.now() });
      refreshCandidates();
      fetchThumbs(sender.frameId, msg.videos || []);
      break;
    case 'status':
      if (!fromTab || !msg.sessionId) return;
      S.status.set(msg.sessionId, { ...msg, frameId: sender.frameId, at: Date.now() });
      if (msg.state !== 'stopped') S.errors.delete(`${sender.frameId}:${msg.videoId}`);
      break;
    case 'rec-error': {
      if (!fromTab) return;
      const v = (S.frames.get(sender.frameId)?.videos || []).find((x) => x.id === msg.videoId);
      S.errors.set(`${sender.frameId}:${msg.videoId}`, { message: msg.message, sig: videoSig(v) });
      break;
    }
    case 'job':
      noteJob(msg);
      break;
    case 'sessions-changed':
      if (msg.gone) S.discarding.add(msg.gone);
      refreshSessions();
      break;
    case 'keep':
      if (msg.tabId === tabId) refreshKeep();
      return;
    default:
      return;
  }
  render();
});

function jobIsMine(job) {
  if (S.jobs.has(job.jobId) || S.jobCard.has(job.jobId)) return true;
  if (job.tabId === tabId) return true;
  return !!job.sessionId && (S.sessCard.has(job.sessionId) || S.sessions.some((s) => s.id === job.sessionId));
}

function noteJob(job) {
  if (!jobIsMine(job)) return;
  const was = S.jobs.get(job.jobId);
  if (was && ENDED.has(was.phase) && job.phase && !ENDED.has(job.phase)) return;
  const next = { ...was, ...job, seenAt: Date.now() };
  S.jobs.set(job.jobId, next);
  const m = S.moved.get(job.jobId);
  if (!m || m.pct !== next.pct || m.phase !== next.phase) S.moved.set(job.jobId, { pct: next.pct, phase: next.phase, at: Date.now() });
  if (ENDED.has(job.phase) && was?.phase !== job.phase) refreshSessions();
}

const activeJob = (j) => !!j && !ENDED.has(j.phase);

async function pollJobs() {
  if (![...S.jobs.values()].some(activeJob)) return;
  try {
    for (const j of (await toSw({ op: 'jobs' })) || []) noteJob(j);
  } catch {
    /* worker restarting */
  }
}

async function refreshSessions() {
  try {
    S.sessions = (await toSw({ op: 'list' })) || [];
  } catch {
    S.sessions = [];
  }
  for (const id of S.discarding) if (!S.sessions.some((s) => s.id === id)) S.discarding.delete(id);
  for (const s of S.sessions) {
    const other = s.attached && s.attached.tabId !== tabId ? s.attached.tabId : null;
    if (other != null && !S.tabTitles.has(other)) {
      S.tabTitles.set(other, '');
      chrome.tabs.get(other).then((t) => S.tabTitles.set(other, t.title || ''), () => {});
    }
  }
  render();
}

async function refreshKeep() {
  try {
    S.keep = (await toSw({ op: 'keep-state', tabId })) || S.keep;
  } catch {
    /* worker restarting */
  }
  render();
}

async function refreshCandidates() {
  const extra = [];
  for (const [frameId, f] of S.frames) {
    for (const u of f.manifests || []) extra.push({ url: u, kind: /\.mpd/i.test(u) ? 'dash' : 'hls', frameId });
    for (const v of f.videos || []) if (v.src) extra.push({ url: v.src, kind: 'file', frameId });
  }
  const sig = JSON.stringify(extra.map((e) => streamKey(e.url)).sort());
  if (sig === S.candSig && Date.now() - S.candAt < 15000) return;
  S.candSig = sig;
  S.candAt = Date.now();
  try {
    S.cands = (await toSw({ op: 'candidates', tabId, extra })) || [];
  } catch {
    S.cands = [];
  }
  render();
}

function scan() {
  toTab({ type: 'scan' });
}

// ------------------------------------------------------------ thumbnails

// From the page when its pixels can be read (or a poster), else a crop of a
// screenshot of the tab while the video is on screen.
async function fetchThumbs(frameId, vids) {
  const want = vids.filter((v) => {
    const t = S.thumbs.get(`${frameId}:${v.id}`);
    return v.thumb && v.thumb.kind !== 'none' && (!t || (t.sig !== v.thumb.sig && !t.pending));
  });
  if (want.length) {
    for (const v of want) S.thumbs.set(`${frameId}:${v.id}`, { ...S.thumbs.get(`${frameId}:${v.id}`), sig: v.thumb.sig, pending: true });
    const got = await chrome.tabs.sendMessage(tabId, { type: 'thumbs', ids: want.map((v) => v.id) }, { frameId }).catch(() => null);
    for (const v of want) {
      const key = `${frameId}:${v.id}`;
      S.thumbs.set(key, { sig: v.thumb.sig, url: got?.[v.id] || S.thumbs.get(key)?.url || null, pending: false });
    }
    render();
  }
  if (frameId !== 0 || document.visibilityState !== 'visible') return;
  const shot = vids.find((v) => v.thumb?.kind === 'none' && v.width > 0 && v.vis >= 0.6 && !S.thumbs.get(`0:${v.id}`));
  if (shot && Date.now() - S.shotAt > SHOT_GAP_MS) shotThumb(shot);
}

async function shotThumb(v) {
  S.shotAt = Date.now();
  const key = `0:${v.id}`;
  S.thumbs.set(key, { sig: 'shot', url: null, pending: true });
  try {
    const tab = await chrome.tabs.get(tabId);
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 });
    const bmp = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const d = v.dpr || 1;
    const sx = Math.max(0, v.rect.x * d);
    const sy = Math.max(0, v.rect.y * d);
    const sw = Math.min(bmp.width - sx, v.rect.w * d);
    const sh = Math.min(bmp.height - sy, v.rect.h * d);
    if (sw < 8 || sh < 8) throw new Error('off screen');
    const { w, h } = tokens.thumb.capture;
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    const s = Math.min(w / sw, h / sh);
    ctx.fillStyle = tokens.color.black;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, sx, sy, sw, sh, (w - sw * s) / 2, (h - sh * s) / 2, sw * s, sh * s);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
    S.thumbs.set(key, { sig: 'shot', url: URL.createObjectURL(blob), pending: false });
  } catch {
    S.thumbs.set(key, { sig: 'shot', url: null, pending: false });
  }
  render();
}

// ------------------------------------------------------------ model

function videos() {
  const out = [];
  for (const [frameId, f] of S.frames) for (const v of f.videos || []) out.push({ ...v, frameId });
  return out;
}

function liveStatus(sessionId) {
  const st = S.status.get(sessionId);
  return st && st.state !== 'stopped' && Date.now() - st.at < STATUS_STALE_MS ? st : null;
}

const sessionById = (id) => S.sessions.find((s) => s.id === id) || null;

function buildModel() {
  const all = videos();
  const shape = classify(all, S.frames.get(0)?.frameUrl || '');
  const { cards, more } = listed(all, shape);
  const list = cards.map((v) => ({ key: `v:${v.frameId}:${v.id}`, v, frameId: v.frameId, sessionId: v.sessionId || null }));
  const shown = new Set(list.map((c) => c.sessionId).filter(Boolean));
  for (const [frameId, f] of S.frames) {
    for (const w of f.waiting || []) {
      if (shown.has(w.sessionId) || S.discarding.has(w.sessionId)) continue;
      shown.add(w.sessionId);
      list.push({ key: `s:${w.sessionId}`, w, frameId, sessionId: w.sessionId });
    }
  }
  list.forEach((c, i) => {
    c.index = i + 1;
    c.st = c.sessionId ? liveStatus(c.sessionId) : null;
    if (c.sessionId) S.sessCard.set(c.sessionId, c.key);
    c.cands = [];
  });
  assignCandidates(list);
  nameCards(list);
  followNames(list);
  return { list, shape, more, total: all.length };
}

// Which playback a direct copy belongs to: a plain file by its address; a
// stream by the frame that requested it and its length; failing both, the
// only stream player in that frame, else the page's main player.
function assignCandidates(list) {
  const vids = list.filter((c) => c.v);
  if (!vids.length) return;
  const main = vids.find((c) => c.v.main) || [...vids].sort((a, b) => b.v.area - a.v.area)[0];
  for (const cand of S.cands) {
    if (!cand.ok && cand.why !== 'encrypted' && cand.why !== 'live') continue;
    let target = null;
    if (cand.kind === 'file') target = vids.find((c) => c.v.src && streamKey(c.v.src) === cand.key);
    if (!target) {
      const streams = vids.filter((c) => c.v.srcKind === 'stream' && (cand.frameId == null || c.frameId === cand.frameId));
      target =
        (cand.duration && streams.find((c) => c.v.duration && Math.abs(c.v.duration - cand.duration) <= SAME_LENGTH)) ||
        (streams.length === 1 ? streams[0] : null);
    }
    (target || main).cands.push(cand);
  }
  for (const c of vids) c.cands.sort((a, b) => Number(b.ok) - Number(a.ok) || (b.height || 0) - (a.height || 0) || a.key.localeCompare(b.key));
}

const usable = (c) => !!c.st || !!c.w || (!!c.v && c.v.width > 0 && !c.v.drm);
const onScreen = (c) => !!c.v && c.v.vis >= 0.5;

// One card open at a time. A card the user opened stays open while it
// exists. Otherwise the dock picks: a recording, else the playing, biggest
// video; it moves on when its pick never loaded, and on reel pages it
// follows the clip on screen.
function pickOpen(m) {
  const has = (k) => m.list.some((c) => c.key === k);
  if (S.openByUser && (S.open === null || has(S.open))) return;
  S.openByUser = false;
  const cur = m.list.find((c) => c.key === S.open);
  if (m.shape === 'reel') {
    if (cur && onScreen(cur) && usable(cur)) return;
    const vis = m.list.filter((c) => onScreen(c) && usable(c)).sort((a, b) => b.v.vis * b.v.area - a.v.vis * a.v.area)[0];
    if (vis) {
      S.open = vis.key;
      return;
    }
  }
  if (cur && usable(cur)) return;
  const score = (c) => (c.st ? 4e12 : 0) + (usable(c) ? 2e12 : 0) + (c.v && !c.v.paused ? 1e12 : 0) + (c.v ? c.v.area * Math.max(0.05, c.v.vis) : 0);
  const best = [...m.list].sort((a, b) => score(b) - score(a))[0];
  S.open = best ? best.key : null;
}

const openCard = () => S.model?.list.find((c) => c.key === S.open) || null;

function matchingSession(v) {
  if (!v) return null;
  return S.sessions.find((s) => !s.attached && !S.discarding.has(s.id) && sameVideo(s.key, v.key)) || null;
}

function cardSummary(c) {
  if (c.st?.summary) return c.st.summary;
  const s = c.sessionId ? sessionById(c.sessionId) : null;
  return s ? { recorded: s.recorded, duration: s.duration, gaps: [], covered: [], stalls: [], scale: s.duration || s.recorded, partialOnly: true } : null;
}

function cardName(c) {
  return typedFor(c) || c.detected || detectedName(c);
}

// A recording that nobody named follows the detected name as it improves
// (a caption that loads after the video, say); a typed one never changes.
function followNames(list) {
  for (const c of list) {
    if (!c.sessionId || typedFor(c)) continue;
    const s = sessionById(c.sessionId);
    if (!s || s.typed || s.name === c.detected || S.renamed.get(c.sessionId) === c.detected) continue;
    S.renamed.set(c.sessionId, c.detected);
    toSw({ op: 'rename', sessionId: c.sessionId, name: c.detected, typed: false }).catch(() => {});
  }
}

const renameTimers = new Map();
function setTyped(c, name) {
  const key = nameKey(c);
  const clean = name.replace(/\s+/g, ' ').trim();
  const typed = clean && clean !== c.detected ? clean : '';
  if (typed) S.typed.set(key, typed);
  else S.typed.delete(key);
  // A name typed before recording started follows the video into it.
  if (c.sessionId && c.v) S.typed.delete(nameKey({ v: c.v }));
  saveTyped();
  if (c.sessionId) {
    const sid = c.sessionId;
    S.renamed.delete(sid);
    clearTimeout(renameTimers.get(sid));
    renameTimers.set(sid, setTimeout(() => toSw({ op: 'rename', sessionId: sid, name: typed || c.detected, typed: !!typed }).catch(() => {}), 300));
  }
}

// The pills on a card header: its state, then DIRECT when a copy exists.
function cardPills(c) {
  const sum = cardSummary(c);
  const pills = [];
  if (c.st && !c.st.reason) pills.push(['rec', 'REC']);
  else if (c.st && sum?.complete) pills.push(['done', 'COMPLETE']);
  else if (c.st) pills.push(['pause', 'PAUSED']);
  else if (c.w) pills.push(['pause', 'WAITING']);
  else if (c.v?.drm) pills.push(['', 'DRM']);
  else if (c.v && !c.v.width) pills.push(['', 'LOADING']);
  else pills.push(['ready', 'READY']);
  if (c.cands.some((x) => x.ok)) pills.push(['fast', 'DIRECT']);
  return pills;
}

function cardSub(c) {
  const v = c.v;
  const sum = cardSummary(c);
  if (!v) return sum ? `not on the page now · ${clock(sum.recorded)} recorded` : 'not on the page now';
  if (v.drm) return 'cannot be recorded';
  if (!v.width) return 'turns ready by itself';
  const size = `${v.width}x${v.height}`;
  if (sum?.duration) return `${size} · ${Math.min(100, Math.floor((sum.recorded / sum.duration) * 100))}% recorded`;
  if (sum?.recorded) return `${size} · ${clock(sum.recorded)} recorded`;
  return v.live ? `${size} · live` : size;
}

function cardLength(c) {
  const sum = cardSummary(c);
  if (c.v?.live) return 'LIVE';
  const d = sum?.duration ?? c.v?.duration;
  return d ? clock(d) : '';
}

// ------------------------------------------------------------ jobs

function jobsFor(c) {
  const keys = new Set(c.cands.map((x) => x.key));
  const out = [];
  for (const j of S.jobs.values()) {
    if (j.phase === 'skipped') continue;
    const mine =
      S.jobCard.get(j.jobId) === c.key ||
      (j.sessionId && (j.sessionId === c.sessionId || S.sessCard.get(j.sessionId) === c.key)) ||
      (j.candKey && keys.has(j.candKey));
    if (!mine) continue;
    if (!activeJob(j) && Date.now() - (j.seenAt || 0) > JOB_SHOW_MS) continue;
    out.push(j);
  }
  return out.sort((a, b) => Number(activeJob(b)) - Number(activeJob(a)) || (a.started || 0) - (b.started || 0));
}

function skippedFor(c) {
  return [...S.jobs.values()].find((j) => j.phase === 'skipped' && j.sessionId && (j.sessionId === c.sessionId || S.sessCard.get(j.sessionId) === c.key)) || null;
}

function stuck(j) {
  if (!activeJob(j) || j.phase === 'writing') return false;
  if ((S.snooze.get(j.jobId) || 0) > Date.now()) return false;
  const m = S.moved.get(j.jobId);
  return !!m && Date.now() - m.at > tokens.stuckMs;
}

function jobText(j) {
  if (!j) return '';
  const pct = j.pct != null ? ` ${Math.round(j.pct * 100)}%` : '';
  const name = (j.path || '').split(/[\\/]/).pop();
  return {
    start: 'Starting…',
    building: `Building the MP4…${pct}`,
    downloading: `Downloading…${pct}`,
    writing: 'Writing the file…',
    saved: `Saved${j.partial ? ' (partial)' : ''}: ${name}`,
    cancelled: 'Cancelled',
    error: `Failed: ${j.message || 'unknown error'}`,
  }[j.phase] || '';
}

const mb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

// ------------------------------------------------------------ cards

const cardEls = new Map(); // key -> elements

function makeCard(key) {
  const e = { key };
  e.root = el('div', { className: 'card' });
  e.head = el('button', { className: 'card-head' });
  e.img = el('img', { className: 'thumb', alt: '' });
  e.ph = el('span', { className: 'thumb' });
  e.dur = el('span', { className: 'dur' });
  e.name = el('span', { className: 'card-name' });
  e.pills = el('span', { className: 'card-meta' });
  e.sub = el('span', { className: 'sub' });
  e.chev = el('span', { className: 'chev', textContent: '▶' });
  e.mini = el('div', { className: 'mini' });
  e.head.append(el('span', { className: 'thumbwrap' }, e.img, e.ph, e.dur), el('span', { className: 'card-text' }, e.name, e.pills), e.chev);
  e.root.append(e.head, e.mini);
  e.head.onclick = () => {
    S.open = S.open === key ? null : key;
    S.openByUser = true;
    render();
  };
  e.head.onmouseenter = () => {
    if (e.model?.v) toFrame(e.model.frameId, { type: 'highlight', videoId: e.model.v.id });
  };
  e.head.onmouseleave = () => {
    if (e.model?.v) toFrame(e.model.frameId, { type: 'highlight', videoId: null });
  };
  return e;
}

function updateCard(e, c) {
  e.model = c;
  e.root.classList.toggle('open', S.open === c.key);
  e.root.classList.toggle('rec', !!c.st && !c.st.reason);
  const name = cardName(c);
  // A name that changes by itself (detection found a better one, or ↺) is
  // pointed out; one being typed is not.
  if (e.name.textContent && e.name.textContent !== name && document.activeElement !== $('name')) {
    e.name.classList.remove('flash');
    void e.name.offsetWidth;
    e.name.classList.add('flash');
  }
  setText(e.name, name);
  e.head.title = name;
  const pills = cardPills(c);
  const sig = JSON.stringify(pills);
  if (e.pills.dataset.sig !== sig) {
    e.pills.dataset.sig = sig;
    e.pills.replaceChildren(...pills.map(([cls, text]) => el('span', { className: `pill ${cls}`, textContent: text })), e.sub);
  }
  setText(e.sub, cardSub(c));
  const len = cardLength(c);
  setText(e.dur, len);
  show(e.dur, !!len);
  const thumb = c.v ? S.thumbs.get(`${c.frameId}:${c.v.id}`)?.url : sessionById(c.sessionId)?.thumb;
  if (thumb && e.img.getAttribute('src') !== thumb) e.img.src = thumb;
  show(e.img, !!thumb);
  show(e.ph, !thumb);
  const sum = cardSummary(c);
  show(e.mini, !!sum && !sum.partialOnly);
  if (sum && !sum.partialOnly) {
    const scale = sum.scale || 1;
    const msig = JSON.stringify([scale, sum.covered]);
    if (e.mini.dataset.sig !== msig) {
      e.mini.dataset.sig = msig;
      e.mini.replaceChildren(...sum.covered.map(([s, x]) => el('i', { style: `left:${(s / scale) * 100}%;width:${((x - s) / scale) * 100}%` })));
    }
  }
}

function parkBody() {
  const body = $('body');
  if (body.parentNode !== $('scroll')) $('scroll').insertBefore(body, $('others'));
  body.hidden = true;
}

function renderCards(m) {
  const box = $('cards');
  const keys = new Set(m.list.map((c) => c.key));
  for (const [k, e] of cardEls) {
    if (keys.has(k)) continue;
    if (e.root.contains($('body'))) parkBody();
    e.root.remove();
    cardEls.delete(k);
  }
  let prev = null;
  for (const c of m.list) {
    let e = cardEls.get(c.key);
    if (!e) {
      e = makeCard(c.key);
      cardEls.set(c.key, e);
    }
    const slot = prev ? prev.root.nextSibling : box.firstChild;
    if (slot !== e.root) box.insertBefore(e.root, slot);
    updateCard(e, c);
    prev = e;
  }
  const open = cardEls.get(S.open);
  if (open) {
    if ($('body').parentNode !== open.root) open.root.append($('body'));
    $('body').hidden = false;
  } else {
    parkBody();
  }

  const n = m.list.length;
  setText($('listTitle'), m.shape === 'feed' ? `Playing on screen · ${n}` : `Playbacks on this page · ${n}`);
  show($('more'), !!m.more);
  setText($('more'), m.more ? `+${m.more} more on this page: scroll to them to see them here.` : '');
  show($('empty'), n === 0);
  if (!n) setText($('empty'), S.frames.size ? 'No video found on this page yet. Start playing it; it appears here by itself.' : 'Looking for videos…');
  const all = eligibleForAll(m);
  show($('recordAll'), all.length >= 2);
  if (all.length >= 2) setText($('recordAll'), `record all playing (${all.length})`);
  const recording = m.list.filter((c) => c.st).length;
  show($('count'), recording > 0);
  setText($('count'), `${recording} recording${recording === 1 ? '' : 's'}`);
}

function eligibleForAll(m) {
  return m.list.filter((c) => c.v && !c.st && !c.v.paused && c.v.vis >= 0.3 && c.v.width > 0 && !c.v.drm && !c.v.live);
}

// ------------------------------------------------------------ open card body

const REASONS = {
  buffering: 'Paused: buffering',
  seeking: 'Paused: seeking',
  paused: 'Paused: video paused',
  hidden: 'Paused: tab hidden',
  other: 'Paused: a different clip is playing (ad?)',
  ended: 'Video ended',
  left: 'Paused: page left',
};

function renderStatus(c) {
  const rec = c.st;
  const v = c.v;
  const sum = cardSummary(c);
  const dot = $('dot');
  let text;
  let sub = '';
  let cls = 'dot';
  if (rec) {
    if (sum?.complete) {
      text = 'Complete: every second recorded';
      cls = 'dot done';
    } else if (rec.reason) {
      text = REASONS[rec.reason] || 'Paused';
      cls = 'dot pause';
    } else {
      text = rec.rate !== 1 ? `REC at ${rec.rate}x, following the timeline` : 'REC, following the timeline';
      cls = 'dot rec';
    }
    const notes = [];
    if (rec.resumed && rec.summary?.recorded > 0) notes.push('Continuing your earlier recording.');
    if (rec.audio === 'off') notes.push('No audio track: recording video only.');
    if (rec.skippedRatio > 0.1 && rec.rate > 1) notes.push('Frames are dropping at this speed; a lower speed gives a cleaner copy.');
    sub = notes.join(' ');
  } else if (c.w && !v) {
    text = 'Waiting for this clip to come back';
    sub = 'It records on by itself when the clip plays here again. Save keeps what is recorded so far.';
    cls = 'dot pause';
  } else if (v?.drm) {
    text = 'DRM-protected video';
    sub = 'Chrome only lets extensions see black frames for this one, so it cannot be recorded.';
  } else if (v && !v.width) {
    text = 'Loading…';
    sub = 'This turns Ready by itself once the video shows a picture.';
    cls = 'dot hollow';
  } else {
    text = 'Ready';
  }
  if (dot.className !== cls) dot.className = cls;
  setText($('statusText'), text);
  setText($('statusSub'), sub);
  show($('statusSub'), !!sub);
}

function renderCoverage(c) {
  const sum = cardSummary(c);
  show($('coverage'), !!sum);
  if (!sum) return;
  const scale = sum.scale || 1;
  const bar = $('bar');
  show(bar, !sum.partialOnly);
  show($('scale'), !sum.partialOnly);
  const sig = JSON.stringify([scale, sum.covered, sum.stalls]);
  if (bar.dataset.sig !== sig) {
    bar.dataset.sig = sig;
    const parts = [];
    for (const [s, e] of sum.covered) {
      parts.push(el('div', { className: 'seg-covered', style: `left:${(s / scale) * 100}%;width:${((e - s) / scale) * 100}%` }));
    }
    for (const t of sum.stalls) parts.push(el('div', { className: 'seg-stall', style: `left:${(t / scale) * 100}%` }));
    bar.replaceChildren(...parts);
  }
  setText($('scaleEnd'), sum.duration ? clock(sum.duration) : `${clock(scale)} (live)`);
  const gaps = sum.gaps;
  setText(
    $('covText'),
    sum.duration
      ? `${clock(sum.recorded)} of ${clock(sum.duration)} recorded${gaps.length ? ` · ${gaps.length} gap${gaps.length > 1 ? 's' : ''}` : sum.partialOnly ? '' : ' · complete'}`
      : `${clock(sum.recorded)} recorded`,
  );
  const gsig = JSON.stringify([c.key, gaps]);
  const list = $('gaps');
  if (list.dataset.sig !== gsig) {
    list.dataset.sig = gsig;
    const rows = gaps.slice(0, 4).map(([s, e]) => {
      const go = el('button', { className: 'btn small', textContent: 'go fill' });
      go.onclick = () => toFrame(c.frameId, { type: 'seek', sessionId: c.sessionId, t: s });
      return el('li', {}, el('span', { className: 'when', textContent: `gap ${clock(s)} - ${clock(e)}` }), go);
    });
    if (gaps.length > 4) rows.push(el('li', {}, el('span', { className: 'when', textContent: `+${gaps.length - 4} more` })));
    list.replaceChildren(...rows);
  }
}

function renderName(c) {
  const box = $('name');
  const typed = typedFor(c);
  // Never overwrite what is being typed.
  if (document.activeElement !== box) {
    const want = typed || c.detected || '';
    if (box.value !== want) box.value = want;
  }
  box.placeholder = c.detected || 'Name';
  show($('nameUndo'), !!typed);
  show($('nameDetected'), !!typed);
  setText($('nameDetected'), `detected: ${c.detected || 'nothing yet'}`);
}

function renderControls(c) {
  renderName(c);
  const rec = c.st;
  for (const b of $('speed').querySelectorAll('button')) {
    b.disabled = !rec;
    b.classList.toggle('on', Number(b.dataset.rate) === (rec ? rec.rate : 1));
  }
  const cont = !rec && !c.w ? matchingSession(c.v) : null;
  $('size').disabled = !!rec || !!cont || !!c.w;
  const src = $('size').querySelector('option[value="source"]');
  setText(src, c.v?.width ? `Same as source (${c.v.width}x${c.v.height})` : 'Same as source');
  let note = 'MP4';
  if (rec?.out) note = `${rec.out.w}x${rec.out.h} · ${rec.codec?.startsWith('avc') ? 'H.264' : rec.codec || ''} · MP4`;
  else if (cont) note = 'Continuing keeps the earlier recording’s size · MP4';
  setText($('sizeNote'), note);
}

function renderActions(c) {
  const rec = c.st;
  const v = c.v;
  const box = $('actions');
  const cont = !rec && !c.w ? matchingSession(v) : null;
  const saving = !!rec?.saving || jobsFor(c).some((j) => activeJob(j) && !j.direct);
  const live = rec || c.w;
  const sig = JSON.stringify([c.key, !!live, saving, !!v, v?.width > 0, v?.drm, cont?.id, cont ? Math.floor(cont.recorded) : 0]);
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    if (live) {
      const save = el('button', { className: 'btn primary', textContent: saving ? 'Saving…' : 'Save now', disabled: saving });
      save.onclick = () => toFrame(c.frameId, { type: 'save', sessionId: c.sessionId });
      const stop = el('button', { className: 'btn', textContent: 'Stop' });
      stop.onclick = () => toFrame(c.frameId, { type: 'stop', sessionId: c.sessionId });
      box.replaceChildren(save, stop);
    } else {
      const label = cont ? `Continue recording (${clock(cont.recorded)} done)` : 'Record';
      const go = el('button', { className: 'btn rec', textContent: label, disabled: !v || !v.width || v.drm });
      go.onclick = () => {
        S.recordPresses = (S.recordPresses || 0) + 1; // the e2e tells a missed click from a lost message
        S.errors.delete(`${c.frameId}:${v.id}`);
        S.open = c.key;
        S.openByUser = true;
        toFrame(c.frameId, { type: 'record', videoId: v.id, size: $('size').value, name: cardName(c) });
      };
      box.replaceChildren(go);
    }
  }
  const row = $('continueRow');
  if (cont) {
    show(row, true);
    if (row.dataset.id !== `${c.key}|${cont.id}`) {
      row.dataset.id = `${c.key}|${cont.id}`;
      const over = el('button', { className: 'link', textContent: 'start over instead' });
      over.onclick = () => toFrame(c.frameId, { type: 'record', videoId: v.id, size: $('size').value, fresh: true, name: cardName(c) });
      row.replaceChildren('An unfinished recording of this video exists. ', over);
    }
  } else {
    show(row, false);
    row.dataset.id = '';
  }
}

function renderNotes(c) {
  const keep = $('keepNote');
  show(keep, !!c.st && (S.keep.needClick || S.keep.unsupported));
  if (!keep.hidden)
    setText(
      keep,
      S.keep.unsupported
        ? 'This browser pauses a tab in the background, so keep this tab in front while it records.'
        : 'Switching tabs would pause this recording. Click the RedDot icon once (or press Alt+Shift+R) to keep it recording in the background.',
    );
  const skipped = skippedFor(c);
  const auto = $('autoNote');
  show(auto, !!skipped);
  if (skipped && auto.dataset.id !== skipped.jobId) {
    auto.dataset.id = skipped.jobId;
    auto.replaceChildren('Not saved automatically: ', el('b', { textContent: 'a direct copy of this video is already saving it.' }), ' Save now if you want the recording too.');
  }
  const err = c.v ? S.errors.get(`${c.frameId}:${c.v.id}`) : null;
  if (err && err.sig !== videoSig(c.v)) S.errors.delete(`${c.frameId}:${c.v.id}`);
  const shown = err && err.sig === videoSig(c.v) ? err.message : '';
  show($('error'), !!shown);
  setText($('error'), shown);
}

// ---- direct copy box

const candLabel = (x, c) => {
  const len = x.duration || (x.kind === 'file' ? c.v?.duration : null);
  return [x.kind === 'file' ? 'Video file' : x.label || x.kind.toUpperCase(), len ? clock(len) : ''].filter(Boolean).join(' · ');
};
const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};
const runningCopy = (key) => [...S.jobs.values()].find((j) => j.candKey === key && activeJob(j)) || null;

async function startCopy(c, cand) {
  // The page playing it is the Referer the video's host expects.
  const referrer = S.frames.get(cand.frameId ?? c.frameId)?.frameUrl || S.frames.get(0)?.frameUrl || '';
  const res = await toSw({ op: 'fastpath', candidate: cand, title: cardName(c), tabId, duration: cand.duration || c.v?.duration || null, referrer });
  if (!res?.jobId) return;
  S.jobCard.set(res.jobId, c.key);
  if (!S.jobs.has(res.jobId)) S.jobs.set(res.jobId, { jobId: res.jobId, candKey: cand.key, direct: true, phase: 'start', started: Date.now(), seenAt: Date.now() });
  S.moved.set(res.jobId, { pct: 0, phase: 'start', at: Date.now() });
  render();
}

function renderDirect(c) {
  const ok = c.cands.filter((x) => x.ok);
  const blocked = c.cands.filter((x) => !x.ok);
  const box = $('dc');
  show(box, ok.length > 0 || blocked.length > 0);
  if (box.hidden) return;
  // The file a copy is saved as: the card's name (the name box).
  show($('dcSaveAs'), ok.length > 0);
  if (ok.length) setText($('dcSaveAs').querySelector('b'), `${safeTitle(cardName(c))}.${copyExt(ok[0])}`);
  const go = $('dcGo');
  const rows = $('dcRows');
  if (!ok.length) {
    setText($('dcTitle'), blocked.some((x) => x.why === 'encrypted') ? 'Encrypted stream' : 'Live stream');
    setText($('dcSub'), blocked.some((x) => x.why === 'encrypted') ? 'The stream is encrypted, so recording is the only way.' : 'This is a live stream: recording only.');
    show(go, false);
    show($('dcBusy'), false);
    show(rows, false);
    return;
  }
  if (ok.length === 1) {
    const x = ok[0];
    setText($('dcTitle'), candLabel(x, c));
    const busy = !!runningCopy(x.key);
    show(go, !busy);
    show($('dcBusy'), busy);
    go.onclick = () => startCopy(c, x);
    show(rows, false);
    setText($('dcSub'), `Copies the stream the page already loads, without playing it. Faster than recording, and the quality is the source's. ${hostOf(x.url)}`);
    return;
  }
  setText($('dcTitle'), `${ok.length} copies found for this video`);
  show(go, false);
  show($('dcBusy'), false);
  show(rows, true);
  setText($('dcSub'), 'Best first. Each can be copied on its own; one already copying shows its progress instead of restarting.');
  keyedChildren(
    rows,
    ok.map((x, i) => ({ key: x.key, x, best: i === 0 })),
    () => {
      const btn = el('button', { className: 'btn small', textContent: 'Download' });
      const node = el('div', { className: 'src' }, el('span', { className: 'src-t' }), el('span', { className: 'tag' }), el('span', { className: 'pct' }), btn);
      btn.onclick = () => startCopy(node.model.c, node.model.x);
      return node;
    },
    (node, r) => {
      node.model = { c, x: r.x };
      const t = node.querySelector('.src-t');
      const label = candLabel(r.x, c);
      const sig = `${label}|${r.x.url}`;
      if (t.dataset.sig !== sig) {
        t.dataset.sig = sig;
        t.replaceChildren(el('b', { textContent: label }), el('span', { className: 'sub', textContent: ` · ${hostOf(r.x.url)}` }));
      }
      setText(node.querySelector('.tag'), r.best ? 'best' : '');
      const job = runningCopy(r.x.key);
      setText(node.querySelector('.pct'), job ? `${Math.round((job.pct || 0) * 100)}% copying` : '');
      show(node.querySelector('button'), !job);
    },
  );
}

// ---- save rows

function makeJobRow() {
  const node = el('div', { className: 'job' });
  node.top = el('div', { className: 'job-top' });
  node.what = el('span', { className: 'job-what' });
  node.pct = el('span', { className: 'pct' });
  node.cancel = el('button', { className: 'btn small', textContent: 'Cancel' });
  node.link = el('button', { className: 'link' });
  node.top.append(node.what, node.pct, node.cancel, node.link);
  node.bar = el('div', { className: 'jbar' }, el('i'));
  node.warn = el('div', { className: 'warn' });
  node.wait = el('button', { className: 'btn small ghost', textContent: 'Keep waiting' });
  node.cancel2 = el('button', { className: 'btn small', textContent: 'Cancel' });
  node.stuckRow = el('div', { className: 'actions' }, node.cancel2, node.wait);
  node.note = el('div', { className: 'sub' });
  node.append(node.top, node.bar, node.warn, node.stuckRow, node.note);
  const cancel = () => toSw({ op: 'cancel-job', jobId: node.job.jobId }).then(() => pollJobs());
  node.cancel.onclick = cancel;
  node.cancel2.onclick = cancel;
  node.wait.onclick = () => {
    S.snooze.set(node.job.jobId, Date.now() + tokens.stuckMs * 3);
    render();
  };
  node.link.onclick = () => node.action?.();
  return node;
}

function updateJobRow(node, j, c) {
  node.job = j;
  const what = j.direct ? 'Direct copy' : 'Recording';
  const label = j.direct && c.cands.filter((x) => x.ok).length > 1 && j.label ? ` · ${j.label}` : '';
  const isStuck = stuck(j);
  const active = activeJob(j);
  // Writing has its own share (the browser's bytes written), when it reports one.
  const share = j.phase === 'writing' ? j.wpct : j.phase === 'building' || j.phase === 'downloading' ? j.pct : null;
  const pct = share != null ? `${Math.round(share * 100)}%` : active ? '…' : '';
  let phase = {
    start: 'starting',
    building: 'building the MP4',
    downloading: j.fellBack ? 'the browser was refused; fetching it through the extension' : 'downloading',
    writing: 'writing the file',
  }[j.phase] || '';
  if (isStuck) phase = `not moving for ${Math.round((Date.now() - S.moved.get(j.jobId).at) / 1000)} s`;
  node.className = `job${isStuck ? ' stuck' : ''}${j.phase === 'saved' ? ' done' : ''}${j.phase === 'error' ? ' failed' : ''}`;
  let html;
  if (j.phase === 'saved') html = [el('b', { textContent: '✓ Saved' }), ` · ${(j.path || '').split(/[\\/]/).pop()}${j.bytes ? ` · ${mb(j.bytes)}` : ''}`];
  else if (j.phase === 'cancelled') html = [el('b', { textContent: what }), j.by === 'browser' ? ' · cancelled in the browser' : ' · cancelled'];
  else if (j.phase === 'error') html = [el('b', { textContent: what }), ` · failed: ${j.message || 'unknown error'}`];
  else html = [el('b', { textContent: what }), `${label} · ${phase}`];
  const sig = JSON.stringify([j.phase, phase, label, j.path, j.bytes, j.message, j.by]);
  if (node.what.dataset.sig !== sig) {
    node.what.dataset.sig = sig;
    node.what.replaceChildren(...html);
  }
  setText(node.pct, pct);
  show(node.cancel, active && !isStuck);
  show(node.bar, active);
  node.bar.classList.toggle('busy', active && share == null);
  node.bar.firstChild.style.width = `${Math.max(2, Math.round((share || 0) * 100))}%`;
  show(node.warn, isStuck);
  show(node.stuckRow, isStuck);
  if (isStuck) {
    setText(
      node.warn,
      j.direct
        ? 'This direct copy may be faulty: the site may be refusing it. Cancel it and record the video instead.'
        : 'Building has stalled. Cancel and save again; nothing recorded is lost.',
    );
  }
  // After the end: one follow-up action per outcome.
  let link = '';
  node.action = null;
  if (j.phase === 'saved' && j.downloadId != null) {
    link = 'show';
    node.action = () => chrome.downloads.show(j.downloadId);
  } else if ((j.phase === 'cancelled' || j.phase === 'error') && !j.direct && c.sessionId) {
    link = 'save again';
    node.action = () => toFrame(c.frameId, { type: 'save', sessionId: c.sessionId });
  } else if ((j.phase === 'cancelled' || j.phase === 'error') && j.direct) {
    const cand = c.cands.find((x) => x.key === j.candKey);
    if (cand) {
      link = 'copy again';
      node.action = () => startCopy(c, cand);
    }
  }
  setText(node.link, link);
  show(node.link, !!link);
  const note = j.phase === 'cancelled' && !j.direct ? 'Nothing was lost: the recording is still here.' : '';
  setText(node.note, note);
  show(node.note, !!note);
}

function renderJobs(c) {
  keyedChildren($('jobs'), jobsFor(c).map((j) => ({ key: j.jobId, j })), makeJobRow, (node, r) => updateJobRow(node, r.j, c));
}

function renderBody() {
  const c = openCard();
  if (!c) return;
  renderStatus(c);
  renderCoverage(c);
  renderControls(c);
  renderActions(c);
  renderNotes(c);
  renderDirect(c);
  renderJobs(c);
}

// ------------------------------------------------------------ other blocks

// Keyed children: rows are made once per key and updated in place.
function keyedChildren(parent, rows, make, update) {
  const keep = new Set(rows.map((r) => r.key));
  for (const node of [...parent.children]) if (!keep.has(node.dataset.key)) node.remove();
  let prev = null;
  for (const r of rows) {
    let node = [...parent.children].find((x) => x.dataset.key === r.key);
    if (!node) {
      node = make(r);
      node.dataset.key = r.key;
    }
    const slot = prev ? prev.nextSibling : parent.firstChild;
    if (slot !== node) parent.insertBefore(node, slot);
    update(node, r);
    prev = node;
  }
}

const amountOf = (s) => (s.duration ? `${clock(s.recorded)} of ${clock(s.duration)}` : clock(s.recorded));

function renderOthers() {
  const rows = S.sessions.filter((s) => s.attached && s.attached.tabId !== tabId && s.state === 'recording' && !S.discarding.has(s.id)).map((s) => ({ key: s.id, s }));
  show($('others'), rows.length > 0);
  keyedChildren(
    $('othersList'),
    rows,
    () => {
      const go = el('button', { className: 'btn small', textContent: 'go' });
      const li = el('li', {}, el('span', { className: 'pill rec', textContent: 'REC' }), el('div', { className: 'meta' }, el('div', { className: 'name' }), el('div', { className: 'sub' })), go);
      go.onclick = () => toSw({ op: 'focus-tab', tabId: li.tabId });
      return li;
    },
    (li, { s }) => {
      li.tabId = s.attached.tabId;
      const name = s.name || s.title || 'video';
      setText(li.querySelector('.name'), name);
      li.querySelector('.name').title = name;
      const where = S.tabTitles.get(s.attached.tabId);
      setText(li.querySelector('.sub'), [amountOf(s), where && where !== name ? where : ''].filter(Boolean).join(' · '));
    },
  );
}

function renderUnfinished() {
  const onPage = new Set((S.model?.list || []).map((c) => c.sessionId).filter(Boolean));
  const rows = S.sessions
    .filter((s) => !s.attached && !S.discarding.has(s.id) && !onPage.has(s.id) && (s.unsaved || s.state === 'stopped'))
    .map((s) => ({ key: s.id, s }));
  show($('unfinished'), rows.length > 0);
  keyedChildren(
    $('unfinishedList'),
    rows,
    (r) => {
      const id = r.s.id;
      const save = el('button', { className: 'btn small', textContent: 'Save' });
      save.onclick = async () => {
        const s = sessionById(id);
        const res = await toSw({ op: 'save', sessionId: id, finish: s?.state === 'stopped' });
        if (res?.jobId) {
          S.jobCard.set(res.jobId, `u:${id}`);
          S.jobs.set(res.jobId, { jobId: res.jobId, sessionId: id, phase: 'start', started: Date.now(), seenAt: Date.now() });
          render();
        }
      };
      const drop = el('button', { className: 'btn small drop', textContent: 'Discard' });
      drop.onclick = () => {
        if (S.confirmDiscard !== id) {
          S.confirmDiscard = id;
          setTimeout(() => {
            if (S.confirmDiscard === id) {
              S.confirmDiscard = null;
              render();
            }
          }, 3000);
          render();
          return;
        }
        S.confirmDiscard = null;
        S.discarding.add(id);
        render();
        toSw({ op: 'discard', sessionId: id }).catch(() => {});
      };
      // One saved link opens at once; several open a list to pick from
      // (kit/links.js keeps at most one of each kind per recording).
      const cont = el('button', { className: 'link cont' });
      cont.onclick = () => {
        const links = sessionById(id)?.links || [];
        if (links.length <= 1) {
          S.contMenu = null;
          toSw({ op: 'continue', sessionId: id });
        } else {
          S.contMenu = S.contMenu === id ? null : id;
        }
        render();
      };
      const menu = el('div', { className: 'cmenu' }, el('div', { className: 'sub cmenu-t' }), el('div', { className: 'cmenu-l' }));
      const img = el('img', { className: 'thumb', alt: '' });
      return el('li', {}, img, el('div', { className: 'meta' }, el('div', { className: 'name' }), el('div', { className: 'sub info' }), cont), save, drop, menu);
    },
    (li, { s }) => {
      const name = s.name || s.title || 'video';
      setText(li.querySelector('.name'), name);
      li.querySelector('.name').title = name;
      const img = li.querySelector('img');
      if (s.thumb && img.getAttribute('src') !== s.thumb) img.src = s.thumb;
      show(img, !!s.thumb);
      const left = s.leftAt != null && s.state === 'recording' ? `left off at ${clock(s.leftAt)}` : '';
      const why = s.closedAt ? 'tab closed' : '';
      const j = [...S.jobs.values()].filter((x) => x.sessionId === s.id && (activeJob(x) || Date.now() - (x.seenAt || 0) < JOB_SHOW_MS)).pop();
      const info = j ? jobText(j) : [amountOf(s), why, left, s.key?.host || ''].filter(Boolean).join(' · ');
      setText(li.querySelector('.info'), info);
      const links = s.links || [];
      const cont = li.querySelector('.cont');
      show(cont, links.length > 0);
      setText(cont, links.length > 1 ? 'continue where you left off ▾' : 'continue where you left off');
      const menu = li.querySelector('.cmenu');
      const open = S.contMenu === s.id && links.length > 1;
      show(menu, open);
      if (open) {
        setText(menu.querySelector('.cmenu-t'), s.leftAt != null ? `reopen at ${clock(s.leftAt)} from` : 'reopen from');
        keyedChildren(
          menu.querySelector('.cmenu-l'),
          links.map((x) => ({ key: x.kind, x })),
          () => {
            const b = el('button', { className: 'mi' }, el('b', {}), el('span', { className: 'sub ell' }));
            b.onclick = () => {
              S.contMenu = null;
              toSw({ op: 'continue', sessionId: s.id, url: b.url });
              render();
            };
            return b;
          },
          (b, { x }) => {
            b.url = x.url;
            b.title = x.url;
            setText(b.querySelector('b'), x.label);
            setText(b.querySelector('span'), shortUrl(x.url));
          },
        );
      }
      setText(li.querySelector('.drop'), S.confirmDiscard === s.id ? 'Sure?' : 'Discard');
    },
  );
}

function renderTab() {
  const recs = (S.model?.list || []).filter((c) => c.st);
  const rolling = recs.filter((c) => !c.st.reason);
  const dot = $('tabDot');
  dot.className = 'dot';
  if (rolling.length) {
    dot.classList.add('rec');
    setText($('tabState'), rolling.length > 1 ? `REC ${rolling.length}` : 'REC');
  } else if (recs.length) {
    dot.classList.add('pause');
    setText($('tabState'), 'PAUSE');
  } else {
    setText($('tabState'), 'IDLE');
  }
  const one = recs.length === 1 ? recs[0].st.summary : null;
  setText($('tabPct'), one?.duration ? `${Math.floor((one.recorded / one.duration) * 100)}%` : one ? clock(one.recorded) : '');
}

function render() {
  S.model = buildModel();
  globalThis.__reddotDock = S; // read by the e2e tests
  pickOpen(S.model);
  $('panel').hidden = !S.expanded;
  $('tab').hidden = S.expanded;
  if (S.expanded) {
    renderCards(S.model);
    renderBody();
    renderOthers();
    renderUnfinished();
  } else {
    renderTab();
  }
  reportSize();
}

// ------------------------------------------------------------ size + wiring

let lastSize = '';
function reportSize() {
  // Widths come from the design, not the current layout: while retracted the
  // frame is tab-sized, so the root cannot tell how wide the panel wants to be.
  // The height is the panel's natural height (header + all content + footer);
  // the host caps it at the window and the content then scrolls.
  const w = (S.expanded ? tokens.dock.width : tokens.dock.tabWidth) + 8;
  const h = S.expanded ? $('head').offsetHeight + $('scroll').scrollHeight + $('foot').offsetHeight + 2 + 8 : $('root').offsetHeight + 2;
  const sig = `${w}x${h}`;
  if (sig === lastSize) return;
  lastSize = sig;
  parent.postMessage({ reddot: 'size', w, h }, '*');
}

function prune() {
  const now = Date.now();
  for (const [id, f] of S.frames) if (now - f.at > FRAME_STALE_MS) S.frames.delete(id);
  for (const [id, st] of S.status) if (now - st.at > STATUS_STALE_MS * 4) S.status.delete(id);
}

function wire() {
  $('retract').onclick = () => {
    S.expanded = false;
    render();
  };
  $('tab').onclick = () => {
    S.expanded = true;
    render();
  };
  $('close').onclick = () => parent.postMessage({ reddot: 'close' }, '*');
  const openCard = () => S.model?.list.find((c) => c.key === S.open) || null;
  $('name').oninput = () => {
    const c = openCard();
    if (!c) return;
    setTyped(c, $('name').value);
    render();
  };
  // Emptied and left: back to the detected name.
  $('name').onblur = () => {
    const c = openCard();
    if (c && !$('name').value.trim()) setTyped(c, '');
    render();
  };
  $('name').onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') $('name').blur();
  };
  $('nameUndo').onclick = () => {
    const c = openCard();
    if (!c) return;
    setTyped(c, '');
    $('name').value = c.detected || '';
    render();
  };
  // Reload, then the worker reopens a fresh dock here (as ✕ and the icon would).
  $('reload').onclick = () => toSw({ op: 'reload', tabId }).catch(() => chrome.runtime.reload());
  for (const b of $('speed').querySelectorAll('button')) {
    b.onclick = () => {
      const c = openCard();
      if (c?.st) toFrame(c.frameId, { type: 'speed', sessionId: c.sessionId, rate: Number(b.dataset.rate) });
    };
  }
  $('recordAll').onclick = () => {
    for (const c of eligibleForAll(S.model)) toFrame(c.frameId, { type: 'record', videoId: c.v.id, size: $('size').value, name: cardName(c) });
  };
  new ResizeObserver(reportSize).observe($('root'));
  new ResizeObserver(reportSize).observe($('cards'));
  const now = () => {
    scan();
    refreshSessions();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') now();
  });
  window.addEventListener('focus', now);
}

async function init() {
  applyTokens();
  loadTyped().then(render);
  // The footer says which kind of device the dock tailored itself to.
  $('version').textContent = `v${chrome.runtime.getManifest().version}${platform().mobile ? ' · phone' : ''}`;
  wire();
  render();
  reportSize();
  requestAnimationFrame(() => requestAnimationFrame(() => parent.postMessage({ reddot: 'ready' }, '*')));
  // The top frame already has the agent (it made this dock); other frames
  // join as they get it, and the scan after that picks up their videos.
  scan();
  toSw({ op: 'inject', tabId }).then(scan, () => {});
  refreshSessions();
  refreshKeep();
  try {
    for (const j of (await toSw({ op: 'jobs' })) || []) noteJob(j);
  } catch {
    /* worker starting */
  }
  setInterval(() => {
    prune();
    scan();
    pollJobs();
    render();
  }, SCAN_MS);
  setInterval(() => {
    refreshSessions();
    refreshKeep();
  }, 2000);
}

init();
