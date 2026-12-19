// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// The sink: an offscreen document that turns stored recordings and fast-path
// streams into MP4 files. It makes the blob URL; the service worker hands it
// to chrome.downloads (offscreen documents have no downloads API) and tells
// the sink to revoke it once the file is written.
//
// It also holds the tiny tab captures that keep a recording tab drawing
// while it is in the background (see background/tabs.js), and records live
// calls (call.js).

import { applyTokens } from '../kit/tokens.js';
import { getSession } from '../background/store.js';
import { muxSession } from './mux.js';
import { muxCaught } from './mux-caught.js';
import { downloadHls, downloadDash, downloadFile, downloadPair } from './fastpath.js';
import { firstFrame } from './peek.js';
import { tooSmall } from '../kit/sniff.js';
import { legacyBase, outputName, partSuffix } from '../kit/names.js';
import { getSettings } from '../kit/settings.js';
import { getHandle, writeInto } from '../kit/fs-store.js';
import { CallRecorder } from './call.js';

const urls = new Set();
const controllers = new Map(); // jobId -> AbortController, while a save runs
const keeps = new Map(); // tabId -> MediaStream
const calls = new Map(); // sessionId -> CallRecorder

async function keep(tabId, streamId) {
  release(tabId);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId, maxWidth: 64, maxHeight: 64, maxFrameRate: 60 } },
    // A hidden tab only draws as often as its capture asks: at 1 frame a
    // second its video was drawn unevenly and every second came out rough.
    // 60 covers 60 fps video; 64x64 frames cost next to nothing.
  });
  keeps.set(tabId, stream);
  for (const track of stream.getTracks()) {
    track.addEventListener('ended', () => {
      if (keeps.get(tabId) !== stream) return;
      keeps.delete(tabId);
      chrome.runtime.sendMessage({ to: 'sw', op: 'keep-ended', tabId }).catch(() => {});
    });
  }
}

function release(tabId) {
  const stream = keeps.get(tabId);
  if (!stream) return;
  keeps.delete(tabId);
  for (const track of stream.getTracks()) track.stop();
}

// ---- live calls (background/calls.js asks, call.js does it)

const said = (e) => ({ ok: false, code: e?.code && typeof e.code === 'string' ? e.code : e?.name || 'error', error: String(e?.message || e) });

// app: there is no dock to hide and the worker may be asleep by the time the
// user has picked a window, so it starts by itself.
async function callOpen({ session, tabId = null, streamId = null, tab = null, size, mic, heard, app = false }) {
  const rec = new CallRecorder({
    session,
    tabId,
    onTell: (st) => chrome.runtime.sendMessage({ type: 'call-status', ...st }).catch(() => {}),
    onEnd: (end) => {
      if (!end.part) calls.delete(session.id); // a picture's own file can end while the call goes on
      chrome.runtime.sendMessage({ to: 'sw', op: 'call-ended', ...end }).catch(() => {});
    },
  });
  calls.set(session.id, rec);
  try {
    const got = await rec.open({ streamId, tab, size, mic, heard });
    if (app) rec.start();
    return { ok: true, ...got };
  } catch (e) {
    calls.delete(session.id);
    if (!app) rec.onEnd = () => {};
    rec.stop('failed');
    return said(e);
  }
}

async function callAct({ act, sessionId, on }) {
  const rec = calls.get(sessionId);
  if (!rec) return { ok: false, code: 'gone' };
  try {
    if (act === 'go') rec.start();
    if (act === 'pause') rec.pause(!!on);
    if (act === 'heard') rec.setHeard(!!on);
    if (act === 'mic') await rec.setMic(!!on);
    if (act === 'stop') await rec.stop('stopped');
    // Focus and the pictures with files of their own (content/feeds.js measures them).
    if (act === 'view') rec.view(on || {});
    if (act === 'out-add') return await rec.addOut(on || {});
    if (act === 'out-drop') return await rec.dropOut(on);
    return { ok: true };
  } catch (e) {
    return said(e);
  }
}

// Throws once the job was cancelled, so the build or copy loop stops at its
// next progress report.
function progress(job, phase, pct, extra = {}) {
  if (controllers.get(job.jobId)?.signal.aborted && phase !== 'cancelled') throw new DOMException('Cancelled', 'AbortError');
  chrome.runtime.sendMessage({ type: 'job', jobId: job.jobId, sessionId: job.sessionId || null, phase, pct, ...extra }).catch(() => {});
}

// Where a built file goes (Settings, Saving): the folder picked with Choose
// folder when there is one and the browser still allows writing to it (no
// Save as dialog asked for), else Downloads > the RedDot folder. The worker
// hears which, so the dock can say when it fell back.
// file: the name the dock showed; a recording from before names had parts
// has none, and gets one from its title.
async function handOver(job, blob, title, extra = {}, { ext = 'mp4', site = '', file = '', call = false } = {}) {
  const set = await getSettings();
  const parts = { partial: !!extra.partial, suffix: partSuffix(job.range), ext };
  const base = file || legacyBase(set.save, title, site);
  // Calls can have a folder of their own (Settings, Calls); without one they go where everything goes.
  const own = call && set.call.folder;
  const folder = own || (set.save.ask ? null : set.save.folder);
  let fellBack = false;
  if (folder) {
    try {
      const dir = await getHandle(own ? 'calls' : 'save');
      if (dir && (await dir.queryPermission({ mode: 'readwrite' })) === 'granted') {
        const name = await writeInto(dir, outputName(base, { ...parts, folder: '' }), blob);
        chrome.runtime.sendMessage({ to: 'sw', op: 'saved-direct', jobId: job.jobId, sessionId: job.sessionId || null, path: `${folder}/${name}`, bytes: blob.size, ...extra }).catch(() => {});
        return;
      }
      fellBack = true;
    } catch (e) {
      console.warn('[RedDot sink] writing to the chosen folder failed:', e);
      fellBack = true;
    }
  }
  const filename = outputName(base, { ...parts, folder: set.save.phFolder || 'RedDot' });
  const url = URL.createObjectURL(blob);
  urls.add(url);
  chrome.runtime.sendMessage({ to: 'sw', op: 'download', jobId: job.jobId, sessionId: job.sessionId || null, url, filename, bytes: blob.size, fellBackFolder: fellBack, ...extra }).catch(() => {});
}

async function save(job) {
  const session = await getSession(job.sessionId);
  if (!session) throw new Error('That recording is gone');
  progress(job, 'building', 0);
  let last = 0;
  const result = await (session.method === 'catch' ? muxCaught : muxSession)(session, {
    range: job.range || null,
    signal: controllers.get(job.jobId)?.signal,
    onProgress: (p) => {
      if (p - last >= 0.02) {
        last = p;
        progress(job, 'building', p);
      }
    },
  });
  progress(job, 'writing', 1);
  await handOver(
    job,
    result.blob,
    session.title,
    { recorded: result.recorded, partial: result.partial, finish: !!job.finish, part: !!job.range },
    { site: session.key?.host || '', file: session.file || '', call: session.method === 'call' },
  );
}

async function fastpath(job) {
  progress(job, 'downloading', 0);
  const onProgress = (p) => progress(job, 'downloading', p);
  const signal = controllers.get(job.jobId)?.signal;
  const get = { dash: downloadDash, hls: downloadHls, file: job.audioUrl ? downloadPair : downloadFile }[job.kind] || downloadHls;
  const blob = await get(job.url, onProgress, signal, { audioUrl: job.audioUrl || null, sound: !!job.sound, only: job.only || null, from: job.from || null });
  const short = tooSmall(blob.size, job.duration);
  if (short) throw new Error(short);
  progress(job, 'writing', 1);
  await handOver(job, blob, job.title, {}, { ext: job.ext || 'mp4', site: job.site || '', file: job.file || '' });
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || msg.to !== 'sink') return false;
  if (msg.op === 'ping') {
    respond({ ok: true });
    return false;
  }
  // No download manager: save by clicking a download link (caps.js).
  if (msg.op === 'anchor') {
    try {
      const a = document.createElement('a');
      a.href = msg.url;
      a.download = String(msg.filename || 'video.mp4').split('/').pop();
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => {
        if (urls.has(msg.url)) {
          URL.revokeObjectURL(msg.url);
          urls.delete(msg.url);
        }
      }, 120000);
      respond({ ok: true });
    } catch (e) {
      respond({ ok: false, error: String(e?.message || e) });
    }
    return false;
  }
  if (msg.op === 'keep') {
    keep(msg.tabId, msg.streamId).then(
      () => respond({ ok: true }),
      (e) => respond({ ok: false, error: String(e?.message || e) }),
    );
    return true;
  }
  if (msg.op === 'peek') {
    firstFrame(msg).then(respond, (e) => respond({ media: null, why: String(e?.message || e) }));
    return true;
  }
  if (msg.op === 'release') {
    release(msg.tabId);
    respond({ ok: true });
    return false;
  }
  if (msg.op === 'call-open' || msg.op === 'call-act') {
    (msg.op === 'call-open' ? callOpen : callAct)(msg).then(respond);
    return true;
  }
  if (msg.op === 'call-list') {
    respond([...calls.values()].map((c) => c.status()));
    return false;
  }
  if (msg.op === 'save' || msg.op === 'fastpath') {
    const run = msg.op === 'save' ? save : fastpath;
    const ctl = new AbortController();
    controllers.set(msg.jobId, ctl);
    run(msg)
      .catch((err) => {
        if (ctl.signal.aborted || err?.name === 'AbortError') {
          progress(msg, 'cancelled', 0);
          return;
        }
        console.error('[RedDot sink]', err);
        progress(msg, 'error', 0, { message: String(err?.message || err) });
      })
      .finally(() => controllers.delete(msg.jobId));
  } else if (msg.op === 'cancel') {
    controllers.get(msg.jobId)?.abort();
  } else if (msg.op === 'revoke' && urls.has(msg.url)) {
    URL.revokeObjectURL(msg.url);
    urls.delete(msg.url);
  }
  return false;
});

// Hosted in a tab (no offscreen documents, or no download manager): say what
// the tab is for, so nobody closes it mid-save.
if (new URLSearchParams(location.search).has('tab')) {
  applyTokens();
  document.getElementById('tabNote').hidden = false;
}
