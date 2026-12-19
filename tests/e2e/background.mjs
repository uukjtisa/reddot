// Background-tab recording, end to end, without Playwright: Playwright keeps
// every page "visible", which hides exactly what this tests. Chrome is
// driven over raw DevTools instead (the service worker's target only; the
// page under test has nothing attached to it).
//
// A copy of the extension gets a pinned key (so its id is known) and that id
// is passed as --allowlisted-extension-id, which stands in for the icon click
// tab capture otherwise needs.
//
// Then the same for a caught video, whose tab gets no capture and is really
// hidden: Max must still bring in all of it.
//
// Checks: a recording keeps growing while its tab is in the background, the
// tab stays "visible" to the page, it is muted while in the background and
// unmuted when the user comes back.
// Run: node tests/e2e/background.mjs (HEADED=1 to watch it)

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';

const EXT = fileURLToPath(new URL('../../extension/', import.meta.url));
const CHROME = process.env.REDDOT_CHROME || join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pinnedCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'reddot-bg-ext-'));
  cpSync(EXT, dir, { recursive: true });
  const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const id = [...createHash('sha256').update(der).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  const m = join(dir, 'manifest.json');
  const j = JSON.parse(readFileSync(m, 'utf8'));
  j.key = der.toString('base64');
  writeFileSync(m, JSON.stringify(j, null, 2));
  return { dir, id };
}

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let n = 0;
  const wait = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) {
      wait.get(m.id)(m);
      wait.delete(m.id);
    }
  };
  const ready = new Promise((r) => (ws.onopen = r));
  return {
    close: () => ws.close(),
    async eval(expr) {
      await ready;
      const id = ++n;
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, awaitPromise: true, returnByValue: true } }));
      const m = await new Promise((r) => wait.set(id, r));
      if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text);
      return m.result?.result?.value;
    },
  };
}

async function until(fn, { timeout = 15000, every = 250, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e.message;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}

const { dir: extDir, id } = pinnedCopy();
const profile = mkdtempSync(join(tmpdir(), 'reddot-bg-prof-'));
const { server, port } = await serve();
const DPORT = 9300 + Math.floor(Math.random() * 600);
const proc = spawn(
  CHROME,
  [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${DPORT}`,
    '--no-first-run',
    ...(process.env.HEADED ? [] : ['--headless=new', '--mute-audio']),
    '--no-default-browser-check',
    `--disable-extensions-except=${extDir}`,
    `--load-extension=${extDir}`,
    ...(process.env.REDDOT_GPU ? [] : ['--disable-gpu']), // see run.mjs
    `--allowlisted-extension-id=${id}`,
    '--autoplay-policy=no-user-gesture-required',
    '--window-size=1200,800',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

let sw = null;
let code = 1;
try {
  const targets = () => fetch(`http://127.0.0.1:${DPORT}/json/list`).then((r) => r.json());
  const swT = await until(async () => (await targets()).find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${id}/`)), { timeout: 30000, what: 'service worker' });
  sw = cdp(swT.webSocketDebuggerUrl);
  // Attached right as the worker starts, evaluation can land before the
  // extension APIs are bound (chrome holds only loadTimes/csi): wait for them.
  await until(() => sw.eval('!!globalThis.chrome?.tabs?.query'), { timeout: 15000, what: 'extension APIs in the worker' });
  const page = `http://127.0.0.1:${port}/play.html?src=sync30.mp4`;
  const tab = await sw.eval(`chrome.tabs.query({}).then((ts) => chrome.tabs.create({ windowId: ts[0].windowId, url: '${page}', active: true })).then((t) => t.id)`);
  await until(() => sw.eval(`chrome.scripting.executeScript({ target: { tabId: ${tab} }, func: () => document.querySelector('video')?.readyState >= 2 }).then((r) => r[0].result)`), { what: 'video loaded' });

  await sw.eval(`globalThis.__reddot.toggleDock(${tab})`);
  const held = await sw.eval(`globalThis.__reddot.ensureKeepAlive(${tab})`);
  if (!held) throw new Error('the background capture was not granted');
  const videoId = await sw.eval(`new Promise((resolve) => {
    const f = (m) => { if (m?.type === 'videos' && m.videos?.length) { chrome.runtime.onMessage.removeListener(f); resolve(m.videos[0].id); } };
    chrome.runtime.onMessage.addListener(f);
    chrome.tabs.sendMessage(${tab}, { type: 'scan' }).catch(() => {});
  })`);
  await sw.eval(`chrome.tabs.sendMessage(${tab}, { type: 'record', videoId: ${JSON.stringify(videoId)}, size: '720' }).then(() => 1, () => 1)`);
  await sw.eval(`chrome.scripting.executeScript({ target: { tabId: ${tab} }, func: () => document.querySelector('video').play().then(() => 1) }).then(() => 1)`);
  const recorded = () => sw.eval(`globalThis.__reddot.summaries().then((s) => (s.find((x) => x.attached) || {}).recorded || 0)`);
  await until(async () => (await recorded()) > 1, { timeout: 20000, what: 'recording under way' });

  const other = await sw.eval(`chrome.tabs.get(${tab}).then((t) => chrome.tabs.create({ windowId: t.windowId, url: 'http://127.0.0.1:${port}/ad.html', active: true })).then((t) => t.id)`);
  // Make sure the switch happened (a freshly created tab does not always take
  // focus at once), so the measurement is of a background tab.
  await until(
    () => sw.eval(`chrome.tabs.update(${other}, { active: true }).then(() => chrome.tabs.get(${tab})).then((t) => !t.active)`),
    { what: 'the recording tab in the background' },
  );
  await sleep(1500);
  const before = await recorded();
  const look = () => sw.eval(`Promise.all([
    chrome.scripting.executeScript({ target: { tabId: ${tab} }, func: () => ({ vis: document.visibilityState, t: document.querySelector('video').currentTime, paused: document.querySelector('video').paused }) }).then((r) => r[0].result),
    chrome.tabs.get(${tab}),
  ]).then(([p, t]) => ({ ...p, active: t.active, muted: t.mutedInfo.muted }))`);
  const away = await look();
  await sleep(6000);
  const after = await recorded();
  const away2 = await look();
  await sw.eval(`chrome.tabs.update(${tab}, { active: true }).then(() => 1)`);
  await sleep(1500);
  const back = await look();

  const tab2 = await sw.eval(`chrome.tabs.create({ windowId: (await chrome.tabs.get(${tab})).windowId, url: 'http://127.0.0.1:${port}/player.html?set=mp4', active: true }).then((t) => t.id)`.replace(/^/, '(async () => ').replace(/$/, ')()'));
  await until(() => sw.eval(`chrome.scripting.executeScript({ target: { tabId: ${tab2} }, func: () => document.querySelector('video')?.readyState >= 2 }).then((r) => r[0].result)`), { what: 'the second video loaded' });
  await sw.eval(`globalThis.__reddot.toggleDock(${tab2})`);
  const video2 = await sw.eval(`new Promise((resolve) => {
    const f = (m, s) => { if (s.tab?.id === ${tab2} && m?.type === 'videos' && m.videos?.length) { chrome.runtime.onMessage.removeListener(f); resolve(m.videos[0].id); } };
    chrome.runtime.onMessage.addListener(f);
    const ask = () => chrome.tabs.sendMessage(${tab2}, { type: 'scan' }).catch(() => setTimeout(ask, 300));
    ask();
  })`);
  await sw.eval(`chrome.tabs.sendMessage(${tab2}, { type: 'record', videoId: ${JSON.stringify(video2)}, size: 'source' }).then(() => 1, () => 1)`);
  const caught = () => sw.eval(`globalThis.__reddot.store.listSessions().then((l) => { const s = l.find((x) => x.method === 'catch'); return s ? { id: s.id, recorded: s.runs?.[0]?.last || 0 } : null; })`);
  const one = await until(caught, { what: 'catching' });
  await sw.eval(`chrome.tabs.update(${other}, { active: true }).then(() => 1)`);
  await sleep(1500);
  const vis2 = await sw.eval(`chrome.scripting.executeScript({ target: { tabId: ${tab2} }, func: () => document.visibilityState }).then((r) => r[0].result)`);
  await sw.eval(`chrome.tabs.sendMessage(${tab2}, { type: 'speed', sessionId: '${one.id}', rate: 'max' }).then(() => 1, () => 1)`);
  const t0 = Date.now();
  const saved = await until(() => sw.eval(`Promise.resolve(globalThis.__reddot.listJobs()).then((l) => [...l].find((j) => j.sessionId === '${one.id}' && j.phase === 'saved') ? 1 : 0)`), { timeout: 45000, what: 'the caught video to finish in a hidden tab' }).catch((e) => e.message);
  const caughtIn = ((Date.now() - t0) / 1000).toFixed(1);

  const grew = after - before;
  const fails = [];
  if (away.active) fails.push('the recording tab should be in the background');
  if (away.vis !== 'visible' || away2.vis !== 'visible') fails.push(`the page saw itself hidden (${away.vis}, ${away2.vis})`);
  if (grew < 4) fails.push(`recorded only ${grew.toFixed(2)} s in 6 s of background`);
  if (!away2.muted) fails.push('the background recording tab should be muted');
  if (back.muted) fails.push('the tab should be unmuted when the user comes back');
  if (vis2 !== 'hidden') fails.push(`the caught tab should really be hidden (${vis2})`);
  if (saved !== 1) fails.push(String(saved));
  console.log(JSON.stringify({ caughtIn, vis2, videoId, grew: Number(grew.toFixed(2)), away: away2, back, otherTab: other }));
  if (fails.length) {
    console.log(`FAIL background: ${fails.join('; ')}`);
  } else {
    console.log('PASS background');
    code = 0;
  }
} catch (e) {
  console.log(`FAIL background: ${e.message}`);
} finally {
  sw?.close();
  proc.kill();
  server.close();
  await sleep(1000);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  rmSync(extDir, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(code);
