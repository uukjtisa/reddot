// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Direct copies ("Download instantly"): the manifests (.m3u8 / .mpd) a tab
// requests are noted per tab (with the frame that asked), then probed on
// request. Streams that are encrypted or live cannot be copied; plain files
// can.
//
// One stream is one entry. Players re-request their manifest with fresh
// tokens in the query, and each of those used to become a new candidate, so
// the list kept reshuffling under the user. A stream is keyed by its address
// without the query; the newest address is kept (older tokens expire), and a
// probe result is reused for a minute.

import { parseM3u8, qualityLabel } from '../kit/m3u8.js';
import { parseMpd } from '../kit/mpd.js';
import { streamKey } from '../kit/names.js';

const MANIFEST_URL = /\.(m3u8|mpd)(\?|#|$)/i;
const MANIFEST_TYPE = /mpegurl|dash\+xml/i;


const fpKey = (tabId) => `fp:${tabId}`;
const PROBE_TTL_MS = 60000;
const probes = new Map(); // stream key -> { at, result }


let noting = Promise.resolve();
function noteManifest(tabId, frameId, url, kind) {
  if (tabId < 0) return;
  noting = noting.then(async () => {
    const key = fpKey(tabId);
    const cur = (await chrome.storage.session.get(key))[key] || [];
    const sk = streamKey(url);
    const have = cur.find((c) => c.key === sk);
    if (have) {
      if (have.url === url) return;
      have.url = url;
      have.frameId = frameId;
    } else {
      cur.push({ key: sk, url, kind, frameId, at: Date.now() });
    }
    await chrome.storage.session.set({ [key]: cur.slice(-30) });
  });
}

chrome.webRequest?.onHeadersReceived?.addListener(
  (d) => {
    const type = d.responseHeaders?.find((h) => h.name.toLowerCase() === 'content-type')?.value || '';
    if (MANIFEST_URL.test(d.url) || MANIFEST_TYPE.test(type)) {
      const kind = /\.mpd(\?|#|$)/i.test(d.url) || /dash/i.test(type) ? 'dash' : 'hls';
      noteManifest(d.tabId, d.frameId, d.url, kind);
    }
  },
  { urls: ['<all_urls>'], types: ['xmlhttprequest', 'media', 'other'] },
  ['responseHeaders'],
);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading' && info.url) chrome.storage.session.remove(fpKey(tabId));
});
export const forgetTab = (tabId) => chrome.storage.session.remove(fpKey(tabId));

async function fetchText(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return { text: (await res.text()).slice(0, 4_000_000), url: res.url || url };
}

async function probe(url, hint) {
  try {
    if (hint === 'file') return { url, kind: 'file', ok: true, label: 'Video file' };
    const { text, url: finalUrl } = await fetchText(url);
    const head = text.trimStart();
    if (head.startsWith('#EXTM3U')) {
      const pl = parseM3u8(text, finalUrl);
      let media = pl;
      let height = 0;
      if (pl.master) {
        const best = pl.variants[0];
        if (!best) return { url, kind: 'hls', ok: false, why: 'empty' };
        height = best.height;
        media = parseM3u8((await fetchText(best.url)).text, best.url) || pl;
      }
      if (pl.encrypted || media.encrypted) return { url, kind: 'hls', ok: false, why: 'encrypted' };
      if (media.live) return { url, kind: 'hls', ok: false, why: 'live' };
      return { url, kind: 'hls', ok: true, master: pl.master, height, label: `HLS ${qualityLabel(height)}`.trim(), duration: media.duration || null };
    }
    if (head.startsWith('<') && /<(\w+:)?MPD[\s>]/.test(head)) {
      const mpd = parseMpd(text, finalUrl);
      if (!mpd || !mpd.video) return { url, kind: 'dash', ok: false, why: 'empty' };
      if (mpd.encrypted) return { url, kind: 'dash', ok: false, why: 'encrypted' };
      if (mpd.live) return { url, kind: 'dash', ok: false, why: 'live' };
      if (mpd.video.unsupported) return { url, kind: 'dash', ok: false, why: 'layout' };
      const height = mpd.video.height;
      return { url, kind: 'dash', ok: true, height, label: `DASH ${qualityLabel(height)}`.trim(), duration: mpd.duration || null };
    }
    return { url, kind: 'unknown', ok: false, why: 'not a manifest' };
  } catch (e) {
    return { url, kind: hint || 'unknown', ok: false, why: String(e?.message || e) };
  }
}

async function probeCached(c) {
  const hit = probes.get(c.key);
  if (hit && Date.now() - hit.at < PROBE_TTL_MS && hit.result.url === c.url) return hit.result;
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return { ...hit.result, url: c.url };
  const result = await probe(c.url, c.kind);
  probes.set(c.key, { at: Date.now(), result });
  return result;
}

// extra: what the page agents saw themselves ({ url, kind, frameId }), for
// manifests requested before the worker was listening and for plain files.
export async function candidates(tabId, extra = []) {
  await noting;
  const seen = (await chrome.storage.session.get(fpKey(tabId)))[fpKey(tabId)] || [];
  const byKey = new Map();
  for (const c of [...extra.map((e) => ({ ...e, key: streamKey(e.url) })), ...seen]) {
    const had = byKey.get(c.key);
    byKey.set(c.key, had ? { ...had, ...c, frameId: had.frameId ?? c.frameId } : c);
  }
  const list = [...byKey.values()].slice(-12);
  const probed = await Promise.all(list.map(async (c) => ({ ...(await probeCached(c)), key: c.key, frameId: c.frameId ?? null })));
  // Best first: usable, then taller, then a master playlist over one rendition.
  return probed.sort((a, b) => Number(b.ok) - Number(a.ok) || (b.height || 0) - (a.height || 0) || (b.master ? 1 : 0) - (a.master ? 1 : 0) || a.key.localeCompare(b.key));
}

