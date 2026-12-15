// The sink: an offscreen document that turns stored recordings and fast-path
// streams into MP4 files. It makes the blob URL; the service worker hands it
// to chrome.downloads (offscreen documents have no downloads API) and tells
// the sink to revoke it once the file is written.
//
// It also holds the tiny tab captures that keep a recording tab drawing
// while it is in the background (see background/tabs.js).

import { applyTokens } from '../kit/tokens.js';
import { getSession } from '../background/store.js';
import { muxSession } from './mux.js';
import { downloadHls, downloadDash, downloadFile } from './fastpath.js';
import { outputName } from '../kit/names.js';

const urls = new Set();
const controllers = new Map(); // jobId -> AbortController, while a save runs
const keeps = new Map(); // tabId -> MediaStream

async function keep(tabId, streamId) {
  release(tabId);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId, maxWidth: 64, maxHeight: 64, maxFrameRate: 1 } },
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

// Throws once the job was cancelled, so the build or copy loop stops at its
// next progress report.
function progress(job, phase, pct, extra = {}) {
  if (controllers.get(job.jobId)?.signal.aborted && phase !== 'cancelled') throw new DOMException('Cancelled', 'AbortError');
  chrome.runtime.sendMessage({ type: 'job', jobId: job.jobId, sessionId: job.sessionId || null, phase, pct, ...extra }).catch(() => {});
}

function handOver(job, blob, filename, extra = {}) {
  const url = URL.createObjectURL(blob);
  urls.add(url);
  chrome.runtime.sendMessage({ to: 'sw', op: 'download', jobId: job.jobId, sessionId: job.sessionId || null, url, filename, bytes: blob.size, ...extra }).catch(() => {});
}

async function save(job) {
  const session = await getSession(job.sessionId);
  if (!session) throw new Error('That recording is gone');
  progress(job, 'building', 0);
  let last = 0;
  const result = await muxSession(session, {
    signal: controllers.get(job.jobId)?.signal,
    onProgress: (p) => {
      if (p - last >= 0.02) {
        last = p;
        progress(job, 'building', p);
      }
    },
  });
  progress(job, 'writing', 1);
  handOver(job, result.blob, outputName(session.title, { partial: result.partial }), {
    recorded: result.recorded,
    partial: result.partial,
    finish: !!job.finish,
  });
}

async function fastpath(job) {
  progress(job, 'downloading', 0);
  const onProgress = (p) => progress(job, 'downloading', p);
  const signal = controllers.get(job.jobId)?.signal;
  const get = { dash: downloadDash, hls: downloadHls, file: downloadFile }[job.kind] || downloadHls;
  const blob = await get(job.url, onProgress, signal);
  progress(job, 'writing', 1);
  handOver(job, blob, job.filename || outputName(job.title));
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
  if (msg.op === 'release') {
    release(msg.tabId);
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
