// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Network rules (declarativeNetRequest session rules) that get the extension
// past two walls a site can put up:
//
// - Reading the picture. A page that plays a video from another site without
//   CORS gets a "tainted" element: its pixels cannot be read, so it cannot be
//   recorded. A rule adds the CORS answer the video host left out, for that
//   frame's requests in that tab only; the agent then reloads the video in
//   CORS mode at the same spot.
// - Hotlink checks. Many video hosts refuse a download that does not come
//   from their own page. A rule sends the page's address as the Referer on
//   the extension's own requests to that host while a direct copy runs.
//
// Rules are session rules: gone when the browser closes, removed sooner when
// the tab closes or the copy ends.

import { caps } from './caps.js';

const KEY = 'netRules'; // { [ruleId]: { tabId, kind, host } }
let chain = Promise.resolve();
const locked = (fn) => (chain = chain.then(fn, fn));

async function table() {
  return (await chrome.storage.session.get(KEY))[KEY] || {};
}

async function addRule(meta, rule) {
  if (!caps.dnr) return null;
  return locked(async () => {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    const known = await table();
    const same = Object.entries(known).find(([, m]) => m.tabId === meta.tabId && m.kind === meta.kind && m.host === meta.host && m.value === meta.value);
    if (same && rules.some((r) => r.id === Number(same[0]))) return Number(same[0]);
    const id = rules.reduce((n, r) => Math.max(n, r.id), 0) + 1;
    await chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ id, priority: 1, ...rule }] });
    known[id] = meta;
    await chrome.storage.session.set({ [KEY]: known });
    return id;
  });
}

export async function dropRules(ids) {
  const list = (ids || []).filter((id) => Number.isInteger(id));
  if (!list.length || !caps.dnr) return;
  return locked(async () => {
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: list }).catch(() => {});
    const known = await table();
    for (const id of list) delete known[id];
    await chrome.storage.session.set({ [KEY]: known });
  });
}

export async function dropTabRules(tabId) {
  const known = await table();
  await dropRules(Object.entries(known).filter(([, m]) => m.tabId === tabId).map(([id]) => Number(id)));
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

// CORS for the media one frame (origin) of one tab requests. Scoped to that
// frame's own requests so other frames' answers are left alone.
export async function allowReading(tabId, origin) {
  const host = hostOf(origin);
  if (!host || tabId == null || tabId < 0) return null;
  return addRule(
    { tabId, kind: 'cors', host, value: origin },
    {
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'Access-Control-Allow-Origin', operation: 'set', value: origin },
          { header: 'Access-Control-Allow-Credentials', operation: 'set', value: 'true' },
          { header: 'Access-Control-Expose-Headers', operation: 'set', value: 'Content-Length, Content-Range, Accept-Ranges' },
        ],
      },
      condition: { tabIds: [tabId], initiatorDomains: [host], resourceTypes: ['media'] },
    },
  );
}

// The page's address as Referer on the extension's own requests (downloads,
// the sink's fetches) to the video's host. kind keeps a probe's rule apart
// from a running copy's, so ending one never takes it from the other.
export async function sendReferrer(url, referrer, kind = 'referer') {
  const host = hostOf(url);
  if (!host || !/^https?:/.test(referrer || '')) return null;
  // Referer only: the page's own video element sends no Origin on a GET,
  // and an unexpected one can get a request refused.
  const headers = [{ header: 'Referer', operation: 'set', value: referrer }];
  return addRule(
    { tabId: chrome.tabs.TAB_ID_NONE, kind, host, value: referrer },
    {
      action: { type: 'modifyHeaders', requestHeaders: headers },
      condition: { requestDomains: [host], tabIds: [chrome.tabs.TAB_ID_NONE] },
    },
  );
}
