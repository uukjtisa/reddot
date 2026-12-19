// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// The worker's round-B duties, kept out of service-worker.js:
//   - the hub page (open or focus it, from the dock, the icon's menu, options)
//   - shortcut keys: grab the video under the pointer, hover mode
//   - a daily job: unfinished recordings past their days, the update check
//   - "open by itself when a page plays a video" (a tiny watcher script)

import * as store from './store.js';
import { attached, broadcast, sessionValue } from './state.js';
import { getSettings, onSettings } from '../kit/settings.js';
import { checkUpdate } from './updates.js';
import { callMenus } from './calls.js';

const HUB = 'hub/hub.html';
const DAY = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------- hub

// hash: "now" | "now/app" | "unf" | "hist" | "set" | "set/g-about" ...
export async function openHub(hash = '') {
  const url = chrome.runtime.getURL(HUB) + (hash ? `#${hash}` : '');
  const [open] = await chrome.tabs.query({ url: `${chrome.runtime.getURL(HUB)}*` }).catch(() => []);
  if (open?.id != null) {
    await chrome.tabs.update(open.id, { active: true, url }).catch(() => {});
    if (open.windowId != null) await chrome.windows.update(open.windowId, { focused: true }).catch(() => {});
    return { ok: true, tabId: open.id };
  }
  const tab = await chrome.tabs.create({ url }).catch(() => null);
  return { ok: !!tab, tabId: tab?.id ?? null };
}

function menus() {
  if (!chrome.contextMenus?.create) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'reddot-hub', title: 'Open RedDot hub', contexts: ['action'] }, () => void chrome.runtime.lastError);
    chrome.contextMenus.create({ id: 'reddot-hover', title: 'Hover mode on this page', contexts: ['action'] }, () => void chrome.runtime.lastError);
    callMenus();
  });
}

// ---------------------------------------------------------------- hover mode + grab

const HOVER = (tabId) => `hover:${tabId}`;

export async function hoverState(tabId) {
  return !!(await sessionValue(HOVER(tabId), false));
}

// Hover mode is per tab: on in one tab, off in the others.
export async function setHover(tabId, on, { inject, openDock }) {
  if (tabId == null) return { on: false };
  await chrome.storage.session.set({ [HOVER(tabId)]: !!on });
  if (on) {
    await inject(tabId);
    await openDock(tabId);
  }
  chrome.tabs.sendMessage(tabId, { type: 'hover-mode', on: !!on }).catch(() => {});
  broadcast({ type: 'hover-mode', tabId, on: !!on });
  return { on: !!on };
}

async function onCommand(command, tab, deps) {
  const tabId = tab?.id;
  if (tabId == null) return;
  if (command === 'hover-mode') {
    await setHover(tabId, !(await hoverState(tabId)), deps);
  } else if (command === 'grab') {
    await deps.inject(tabId);
    await deps.openDock(tabId);
    chrome.tabs.sendMessage(tabId, { type: 'grab' }).catch(() => {});
  }
}

// ---------------------------------------------------------------- daily job

// Unfinished recordings (and finished ones kept for a re-pass) older than
// Settings, Storage & history, "Delete unfinished recordings after".
export async function cleanup() {
  const set = await getSettings();
  const days = Number(set.store.keepDays);
  if (!(days > 0)) return 0;
  const cutoff = Date.now() - days * DAY;
  let n = 0;
  for (const s of await store.listSessions()) {
    if (attached.has(s.id) || s.state === 'recording') continue;
    if ((s.updated || 0) < cutoff) {
      await store.deleteSession(s.id);
      n += 1;
    }
  }
  if (n) broadcast({ type: 'sessions-changed' });
  return n;
}

async function daily() {
  await cleanup().catch((e) => console.warn('[RedDot] cleanup', e));
  const set = await getSettings();
  if (set.upd.auto) await checkUpdate().catch(() => {});
}

// ---------------------------------------------------------------- auto-open

const WATCH = 'reddot-watch';

async function syncWatcher(set) {
  if (!chrome.scripting?.registerContentScripts) return;
  const have = await chrome.scripting.getRegisteredContentScripts({ ids: [WATCH] }).catch(() => []);
  const want = !!set.dock.autoOpen;
  if (want && !have.length) {
    await chrome.scripting
      .registerContentScripts([{ id: WATCH, js: ['content/watch.js'], matches: ['http://*/*', 'https://*/*'], runAt: 'document_idle', allFrames: false }])
      .catch((e) => console.warn('[RedDot] watcher', e));
  } else if (!want && have.length) {
    await chrome.scripting.unregisterContentScripts({ ids: [WATCH] }).catch(() => {});
  }
}

// A page the watcher saw play a video: open the dock there, once per page.
export async function autoOpen(tabId, url, { inject, openDock }) {
  if (tabId == null) return { ok: false };
  const key = `auto:${tabId}`;
  if ((await sessionValue(key)) === url) return { ok: false };
  await chrome.storage.session.set({ [key]: url });
  if (!(await inject(tabId))) return { ok: false };
  await openDock(tabId);
  return { ok: true };
}

// ---------------------------------------------------------------- wiring

export function installExtras(deps) {
  chrome.runtime.onInstalled.addListener(() => {
    menus();
    chrome.alarms?.create('reddot-daily', { periodInMinutes: 24 * 60, delayInMinutes: 1 });
  });
  chrome.runtime.onStartup?.addListener(() => {
    menus();
    chrome.alarms?.create('reddot-daily', { periodInMinutes: 24 * 60, delayInMinutes: 1 });
  });
  chrome.alarms?.onAlarm.addListener((a) => {
    if (a.name === 'reddot-daily') daily();
  });
  chrome.contextMenus?.onClicked?.addListener(async (info, tab) => {
    if (info.menuItemId === 'reddot-hub') openHub();
    if (info.menuItemId === 'reddot-hover' && tab?.id != null) setHover(tab.id, !(await hoverState(tab.id)), deps);
  });
  chrome.commands?.onCommand?.addListener((command, tab) => onCommand(command, tab, deps));
  chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove([HOVER(tabId), `auto:${tabId}`]).catch(() => {}));
  getSettings().then(syncWatcher);
  onSettings(syncWatcher);
}
