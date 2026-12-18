// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// The page agent. One copy runs in every frame of a tab once the extension
// is activated there (or once a page with a recording in progress comes
// back). It reports every video to the dock each second, runs one recorder
// per recorded video, keeps the coverage strip on each, and in the top frame
// hosts the dock.
//
// "Remember" lives here too: the agent keeps a list of recordings it is meant
// to be on (wants). Whenever one of them has no element, it looks for a video
// that is the same clip and reattaches. That covers a replaced <video>, an ad
// or another reel swapped into the same element, a reload and a redirect back.

import { Recorder, RecError } from './recorder.js';
import { Strip } from './strip.js';
import { DockHost } from './dock-host.js';
import { Sight } from './sight.js';
import { HoverTool } from './hover.js';
import { idOf, allVideos, findVideo, describeAll, keyOf, linkOf, nameOf, thumbNow, thumbsFor, fingerprint, forgetNames } from './describe.js';
import { sameVideo, hamming } from '../kit/names.js';
import { requestKind } from '../kit/media-id.js';
import { getSettings, onSettings, withDefaults } from '../kit/settings.js';

const IS_TOP = window === window.top;
// A different clip must stay in the element this long before the recording
// lets go of it (a source switch blinks through "no duration" first).
const OTHER_GRACE_MS = 1000;
// A reel swiped away before this much was recorded was a misclick; drop it.
const MIN_REEL_SECONDS = 1;
// Picture hashes this far apart (of 64 bits) are different clips.
const FP_DIFFERENT = 24;

// An extension reload orphans the previous agent: it keeps running in the
// page with no extension behind it, and its dock, strips and outline stay
// drawn. The new agent tells it to retire (an event on the shared DOM; the
// two cannot see each other's variables), then clears whatever is left,
// which covers agents too old to listen.
const REPLACED = 'reddot-agent-replaced';
document.dispatchEvent(new CustomEvent(REPLACED));
for (const tag of ['reddot-dock', 'reddot-guides', 'reddot-strip', 'reddot-outline']) document.querySelectorAll(tag).forEach((n) => n.remove());

// False once this copy of the agent belongs to an extension that was
// reloaded or removed; it then retires instead of throwing every second.
const alive = () => !!globalThis.chrome?.runtime?.id;
let retired = false;

// Stop everything this agent runs. The recordings themselves are safe: their
// data is already stored, and the new agent picks them up where they are.
function retire() {
  if (retired) return;
  retired = true;
  clearInterval(ticker);
  for (const h of recs.values()) {
    h.rec.orphaned = true;
    h.rec.shutdown('orphaned');
    h.strip?.destroy();
  }
  recs.clear();
  sight.destroy();
  hover.destroy();
  offSettings?.();
  dock?.destroy();
  dock = null;
}
document.addEventListener(REPLACED, retire);

const recs = new Map(); // sessionId -> { rec, v, strip, otherSince }
const starting = new Set(); // videos a recorder is being started on
let wants = []; // [{ sessionId, key, name, link, fp }]
let watching = []; // [{ sessionId, key, fp, seek }] offered after a navigation
let dock = null;
let settings = withDefaults(null);
const sight = new Sight({ onPick: (v) => send({ type: 'picked', videoId: idOf(v), frameUrl: location.href }) });
const hover = new HoverTool({
  sight,
  idOf,
  nameOf,
  settings,
  send: (msg) => send({ ...msg, frameUrl: location.href }),
  record: (v) => {
    if (!recOf(v)) startRecording(v, { size: settings.rec.size || 'source' });
  },
});
let offSettings = null;
getSettings().then((s) => {
  settings = s;
  sight.apply(s);
  hover.apply(s);
});
offSettings = onSettings((s) => {
  settings = s;
  sight.apply(s);
  hover.apply(s);
});
// Hover mode is per tab and kept by the worker: a frame loaded later (or a
// reload) picks it up.
try {
  chrome.runtime.sendMessage({ to: 'sw', op: 'hover-state' }).then((r) => hover.setMode(!!r?.on), () => {});
} catch {
  /* orphaned */
}

const recOf = (v) => [...recs.values()].find((h) => h.v === v && !h.rec.closed) || null;
const sessionOf = (v) => recOf(v)?.rec.session?.id || null;
const send = (msg) => {
  try {
    chrome.runtime.sendMessage(msg).catch(() => {});
  } catch {
    /* extension reloaded: this agent is an orphan */
  }
};

// ------------------------------------------------------------ reporting

function report() {
  const manifests = performance
    .getEntriesByType('resource')
    .map((e) => ({ url: e.name, kind: requestKind(e.name), at: Math.round(performance.timeOrigin + e.startTime) }))
    .filter((e) => e.kind)
    .slice(-60);
  const { videos, shape } = describeAll(sessionOf);
  const waiting = wants
    .filter((w) => !recs.has(w.sessionId))
    .map((w) => ({ sessionId: w.sessionId, name: w.name, key: w.key, link: w.link }));
  send({ type: 'videos', frameUrl: location.href, top: IS_TOP, shape, videos, waiting, manifests });
}

function sendStatus(rec, status) {
  const h = rec.session ? recs.get(rec.session.id) : null;
  h?.strip?.update(status.summary);
  send({ type: 'status', frameUrl: location.href, videoId: idOf(rec.v), ...status });
}

// ------------------------------------------------------------ wants

function upsertWant(w) {
  const i = wants.findIndex((x) => x.sessionId === w.sessionId);
  if (i >= 0) wants[i] = { ...wants[i], ...w };
  else wants.push(w);
}

function dropWant(sessionId) {
  wants = wants.filter((w) => w.sessionId !== sessionId);
  watching = watching.filter((w) => w.sessionId !== sessionId);
}

// ------------------------------------------------------------ recorders

async function startRecording(v, opts = {}) {
  const held = recOf(v);
  if (held) {
    if (!opts.sessionId || held.rec.session?.id === opts.sessionId) return;
    held.rec.shutdown('replaced');
  }
  if (starting.has(v)) return;
  starting.add(v);
  const rec = new Recorder(v, {
    keyOf,
    fingerprint,
    linkOf,
    onStatus: (st) => sendStatus(rec, st),
    onEnd: (reason) => onRecEnd(rec, reason),
  });
  try {
    // An embedded player's own address is a bare player; continuing should
    // open the page around it (the worker fills that in from the tab).
    await rec.start({ ...opts, name: opts.name || nameOf(v), link: linkOf(v) || (IS_TOP ? location.href : ''), thumb: thumbNow(v) });
    const id = rec.session.id;
    recs.set(id, { rec, v, strip: new Strip(v), otherSince: 0 });
    upsertWant({ sessionId: id, key: rec.session.key, name: rec.session.name || rec.session.title, link: rec.session.link, fp: rec.fps });
    if (opts.seek != null && Math.abs(v.currentTime - opts.seek) > 2) {
      v.currentTime = opts.seek;
      v.play().catch(() => {});
    }
    report();
    return rec;
  } catch (e) {
    try {
      rec.port?.disconnect();
    } catch {
      /* gone */
    }
    const code = e instanceof RecError ? e.code : 'error';
    if (code === 'discarded' && opts.sessionId) {
      dropWant(opts.sessionId);
      return null;
    }
    send({ type: 'rec-error', code, message: String(e?.message || e), videoId: idOf(v) });
    return null;
  } finally {
    starting.delete(v);
  }
}

function onRecEnd(rec, reason) {
  const id = rec.session?.id;
  if (!id || reason === 'orphaned') return;
  const h = recs.get(id);
  if (h?.rec === rec) {
    h.strip?.destroy();
    recs.delete(id);
  }
  if (reason === 'stopped' || reason === 'finished' || reason === 'discarded' || reason === 'error') dropWant(id);
  // Swiped past a reel right after pressing Record: nothing worth keeping.
  if (reason === 'other' && rec.session.key?.reel) {
    const sum = rec.summary();
    if (sum && sum.recorded < MIN_REEL_SECONDS && !rec.savedRecorded) {
      dropWant(id);
      send({ to: 'sw', op: 'discard', sessionId: id });
    }
  }
  report();
}

// Does the clip in this element look like the remembered one? Only reels
// carry hashes, and only a clear mismatch rejects (no nearby hash = accept).
function fpMatches(v, fp) {
  if (!fp || v.readyState < 2) return true;
  const sec = Math.floor(v.currentTime);
  const near = [sec - 2, sec - 1, sec, sec + 1, sec + 2].map((s) => fp[s]).filter(Boolean);
  if (!near.length) return true;
  const now = fingerprint(v);
  if (!now) return true;
  return near.some((h) => hamming(h, now) <= FP_DIFFERENT);
}

// Every second: let go of elements that left the page or now show another
// clip, and reattach remembered recordings whose clip is (back) on the page.
function tick() {
  if (!alive()) {
    retire();
    return;
  }
  let detached = false;
  for (const h of recs.values()) {
    const rec = h.rec;
    if (rec.closed) continue;
    if (!h.v.isConnected) {
      rec.shutdown('element-gone');
      continue;
    }
    // A reel lets go of an element that now shows another clip, so that clip
    // can be recorded too. An ordinary video stays attached and paused (an
    // inline ad): it resumes on the very frame the video comes back, where
    // reattaching would lose about a second.
    // The grace covers the moment mid-swap when the element has no length
    // yet; once the new clip's length is known it is plainly another clip.
    if (rec.pauseReason() === 'other' && rec.session?.key?.reel) {
      h.otherSince ||= Date.now();
      if (Number.isFinite(h.v.duration) || Date.now() - h.otherSince > OTHER_GRACE_MS) {
        rec.shutdown('other');
        detached = true;
      }
    } else {
      h.otherSince = 0;
    }
  }
  if (detached) report();
  const pending = [
    ...wants.filter((w) => !recs.has(w.sessionId)).map((w) => ({ ...w, from: 'want' })),
    ...watching.filter((w) => !recs.has(w.sessionId) && !wants.some((x) => x.sessionId === w.sessionId)).map((w) => ({ ...w, from: 'watch' })),
  ];
  if (!pending.length) return;
  const free = allVideos().filter((v) => v.readyState >= 1 && v.videoWidth && !recOf(v) && !starting.has(v));
  for (const t of pending) {
    const v = free.find((x) => sameVideo(keyOf(x, { reel: !!t.key?.reel }), t.key) && fpMatches(x, t.fp));
    if (!v) continue;
    free.splice(free.indexOf(v), 1);
    if (t.from === 'watch') watching = watching.filter((w) => w.sessionId !== t.sessionId);
    startRecording(v, { sessionId: t.sessionId, seek: t.seek }).then((rec) => {
      if (rec && t.from === 'watch') send({ to: 'sw', op: 'open-dock' });
    });
  }
}
const ticker = setInterval(tick, 1000);

// A single-page site changes its address without loading a page (YouTube's
// home after a video, a swipe to the next reel): names and links are worked
// out afresh and reported at once, never carried over.
let lastHref = location.href;
const navCheck = setInterval(() => {
  if (retired) {
    clearInterval(navCheck);
    return;
  }
  if (location.href === lastHref) return;
  lastHref = location.href;
  forgetNames();
  report();
}, 400);
// A clip swapped into an element is acted on at once, not at the next tick:
// a reel lets go of the old clip and a returning clip is picked back up
// before more of it plays unrecorded.
let quickAt = 0;
for (const type of ['loadedmetadata', 'playing']) {
  document.addEventListener(
    type,
    (e) => {
      if (retired || !(e.target instanceof HTMLVideoElement) || Date.now() - quickAt < 150) return;
      quickAt = Date.now();
      tick();
    },
    true,
  );
}

// ------------------------------------------------------------ dock

function toggleDock(tabId, forceOpen = false) {
  if (!IS_TOP) return;
  if (dock && dock.open) {
    // Still opening (not painted yet): a repeated click must not close it.
    if (!forceOpen && dock.ready) dock.destroy();
    return;
  }
  dock = new DockHost(tabId);
  hover.dockOpen = true;
  dock.onClose = () => {
    dock = null;
    hover.dockOpen = false;
    sight.hide(true);
  };
}

const bySession = (id) => recs.get(id)?.rec || null;

function reveal(v) {
  const r = v.getBoundingClientRect();
  const box = IS_TOP && dock ? dock.rect() : null;
  let dy = 0;
  if (box) {
    const dockAtTop = box.top + box.height / 2 < innerHeight / 2;
    const freeTop = dockAtTop ? box.bottom + 8 : 8;
    const freeBottom = dockAtTop ? innerHeight - 8 : box.top - 8;
    if (r.top < freeTop || r.bottom > freeBottom) dy = r.top - freeTop;
  } else if (r.top < 0 || r.bottom > innerHeight) {
    dy = r.top - (innerHeight - r.height) / 2;
  }
  if (Math.abs(dy) > 2) window.scrollBy({ top: dy, behavior: 'smooth' });
  setTimeout(() => sight.show(v, { name: nameOf(v), ms: 2600 }), Math.abs(dy) > 2 ? 280 : 0);
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || !msg.type) return false;
  switch (msg.type) {
    case 'toggle-dock':
      toggleDock(msg.tabId);
      break;
    case 'open-dock':
      toggleDock(msg.tabId, true);
      break;
    case 'scan':
      report();
      for (const h of recs.values()) if (!h.rec.closed) h.rec.emitStatus();
      break;
    case 'record': {
      const v = findVideo(msg.videoId);
      if (v) startRecording(v, { fresh: !!msg.fresh, size: msg.size || 'source', sessionId: msg.sessionId || null, name: msg.name || '' });
      break;
    }
    case 'stop': {
      const rec = bySession(msg.sessionId);
      dropWant(msg.sessionId);
      if (rec) rec.stop();
      else send({ to: 'sw', op: 'stop', sessionId: msg.sessionId });
      report();
      break;
    }
    case 'save': {
      const rec = bySession(msg.sessionId);
      const range = msg.range || null;
      // A complete recording saved by hand is finished like the auto-save
      // (a part from Trim never finishes it).
      if (rec) rec.save({ finish: !range && !!rec.summary()?.complete, range });
      else send({ to: 'sw', op: 'save', sessionId: msg.sessionId, range });
      break;
    }
    // Trim is open in the dock: auto-save at 100% waits for it.
    case 'trim-mode': {
      const rec = bySession(msg.sessionId);
      if (rec) {
        rec.holdAuto = !!msg.on;
        rec.emitStatus();
      }
      break;
    }
    // Trim's handles: show that moment in the page's own player.
    case 'peek': {
      const rec = bySession(msg.sessionId);
      if (rec) rec.peek(Number(msg.t) || 0);
      else {
        const v = msg.videoId != null ? findVideo(msg.videoId) : null;
        if (v) v.currentTime = Math.max(0, Number(msg.t) || 0);
      }
      break;
    }
    // Re-pass the rough parts (optional). A finished recording comes back
    // onto its video first.
    case 'repass': {
      const rec = bySession(msg.sessionId);
      if (rec) {
        rec.repass();
        break;
      }
      const v = msg.videoId != null ? findVideo(msg.videoId) : null;
      if (v) startRecording(v, { sessionId: msg.sessionId, repass: true }).then((r) => r?.repass());
      break;
    }
    case 'speed':
      bySession(msg.sessionId)?.setRate(Number(msg.rate) || 1);
      break;
    case 'seek':
      bySession(msg.sessionId)?.seek(Number(msg.t) || 0);
      break;
    case 'highlight': {
      const v = msg.videoId != null ? findVideo(msg.videoId) : null;
      if (v) sight.show(v, { name: msg.name || nameOf(v), ms: msg.ms || 4000 });
      else sight.hide();
      break;
    }
    // Phone: an entry held in the dock. Bring its video into view, clear of
    // the dock, and show the sight on it.
    case 'reveal': {
      const v = msg.videoId != null ? findVideo(msg.videoId) : null;
      if (!v) {
        respond({ ok: false });
        return false;
      }
      reveal(v);
      respond({ ok: true });
      return false;
    }
    case 'hover-mode':
      hover.setMode(!!msg.on);
      break;
    case 'grab':
      hover.grab();
      break;
    case 'release-caught': {
      const v = msg.videoId != null ? findVideo(msg.videoId) : null;
      if (v) hover.release(v);
      else if (msg.all) hover.clear();
      break;
    }
    case 'dock-state':
      hover.dockOpen = !!msg.open;
      break;
    case 'thumbs':
      respond(thumbsFor(msg.ids || []));
      return false;
    // Trim's "Set to now": the live time of the video the card stands for,
    // read when pressed (a status can be a moment old, or from an element
    // the site has since swapped out).
    case 'now': {
      const v = (msg.videoId != null && findVideo(msg.videoId)) || bySession(msg.sessionId)?.v || null;
      respond({ t: v && Number.isFinite(v.currentTime) ? v.currentTime : null });
      return false;
    }
    case 'resume-watch':
      for (const s of msg.sessions || []) {
        const sessionId = s.sessionId || s.id;
        if (wants.some((w) => w.sessionId === sessionId)) continue;
        const entry = { sessionId, key: s.key, fp: s.fp || null, seek: s.seek ?? null };
        watching = [...watching.filter((w) => w.sessionId !== sessionId), entry];
      }
      tick();
      break;
    case 'forget':
      dropWant(msg.sessionId);
      break;
    default:
      break;
  }
  return false;
});
