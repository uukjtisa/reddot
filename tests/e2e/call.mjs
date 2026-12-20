// Live calls, end to end: a real two-person call (WebRTC, both ends in one
// page) recorded whole from its tab, through the dock the way a person does.
//
//   node tests/e2e/call.mjs                (all)
//   node tests/e2e/call.mjs record app     (some)
//
// Two things the main suite's browser can't do. Its --mute-audio also
// silences what a tab capture hears, so here the sound goes to the browser's
// own null output instead, which nobody hears and a capture does. And
// Chrome hands a tab over only after a click on the extension's icon, which
// nothing can press from here: --allowlisted-extension-id stands in for it
// (the manifest's key pins the id), except in "click", which is about what
// happens without it.

import { chromium } from 'playwright-core';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';
import { analyze, probe } from './analyze.mjs';
import { sleep, until, dockOf, press, pressLoc, text, waitText, openCardNamed } from './drive.mjs';

const EXT = fileURLToPath(new URL('../../extension/', import.meta.url));
const CHROME = process.env.REDDOT_CHROME || join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe');
const VOICES = [440, 1000];
const SECONDS = Number(process.env.REDDOT_SYNC_SECONDS) || 20; // how long "sync" records

const ID = [...createHash('sha256').update(Buffer.from(JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8')).key, 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

// edit: changes made to a copy of the extension, as { path: [from, to] }.
async function setup({ allowed = true, autoplay = true, args = [], edit = {} } = {}) {
  const { server, port } = await serve();
  const id = ID;
  const edits = Object.entries(edit);
  const dir = edits.length ? mkdtempSync(join(tmpdir(), 'reddot-call-ext-')) : EXT.replace(/[\\/]$/, '');
  if (edits.length) cpSync(EXT, dir, { recursive: true });
  for (const [file, [from, to]] of edits) {
    const was = readFileSync(join(dir, file), 'utf8');
    if (!was.includes(from)) throw new Error(`${file} no longer says ${from}`);
    writeFileSync(join(dir, file), was.replace(from, to));
  }
  const prof = mkdtempSync(join(tmpdir(), 'reddot-call-prof-'));
  const ctx = await chromium.launchPersistentContext(prof, {
    executablePath: CHROME,
    headless: true,
    acceptDownloads: true,
    viewport: { width: 1400, height: 900 },
    ignoreDefaultArgs: ['--mute-audio'],
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, ...(process.env.REDDOT_GPU ? [] : ['--disable-gpu']), ...(autoplay ? ['--autoplay-policy=no-user-gesture-required'] : []), '--disable-audio-output', '--use-fake-device-for-media-stream', ...(allowed ? [`--allowlisted-extension-id=${id}`] : []), ...args],
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 20000 }));
  const logs = [];
  ctx.on('console', (m) => (/RedDot/i.test(m.text()) || m.type() === 'error') && logs.push(`[${m.type()}] ${m.text()}`));
  await until(() => sw.evaluate(() => !!globalThis.__reddot), { what: 'the worker' });
  // The watcher is registered as the worker starts; a page opened before that has none.
  await until(() => sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).filter((x) => x.id.startsWith('reddot-call')).length === 2), { what: 'the call watcher registered' });
  return {
    ctx, sw, logs, id,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await ctx.close().catch(() => {});
      server.close();
      for (const d of edits.length ? [prof, dir] : [prof]) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    },
  };
}

function expect(cond, message, facts) {
  if (!cond) throw new Error(`${message}\n  ${JSON.stringify(facts)}`);
}

const openCall = async (env, query = '') => {
  const page = await env.ctx.newPage();
  await page.goto(`${env.base}/call.html${query}`);
  await until(() => page.evaluate(() => window.ready), { what: 'the call under way' });
  return page;
};
const tabOf = (env, page) => env.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
const recording = (env) => env.sw.evaluate(async () => (await globalThis.__reddot.summaries()).find((s) => s.method === 'call' && s.attached) || null);
const act = (env, sessionId, what, on) => env.sw.evaluate((m) => chrome.runtime.sendMessage({ to: 'sink', op: 'call-act', ...m }), { sessionId, act: what, on });
const badge = (env) => env.sw.evaluate(() => chrome.action.getBadgeText({}));
const setCall = (env, patch) => env.sw.evaluate(async (p) => {
  const { settings = {} } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...settings, call: { ...settings.call, ...p } } });
}, patch);
const infoOf = (env, tabId) => env.sw.evaluate((t) => globalThis.__reddot.callInfo(t), tabId);
const tabBadge = (env, tabId) => env.sw.evaluate((t) => chrome.action.getBadgeText({ tabId: t }), tabId);
const dockBox = (page) => page.evaluate(() => { const r = document.querySelector('reddot-dock')?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null; });

// What a frame of the file shows, as 16 x 9 cells: g the shared screen,
// r and b the people, k dark (the page, bars), w white, ? anything else.
function cells(file, t) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'scale=16:9:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
  const out = [];
  for (let i = 0; i + 2 < raw.length; i += 3) {
    const [r, g, b] = [raw[i], raw[i + 1], raw[i + 2]];
    out.push(Math.max(r, g, b) < 60 ? 'k' : Math.min(r, g, b) > 200 ? 'w' : g > r + 40 && g > b + 40 ? 'g' : r > g + 40 && r > b + 40 ? 'r' : b > r + 40 ? 'b' : '?');
  }
  return out;
}
const share = (c, k = 'g') => Math.round((100 * c.filter((x) => x === k).length) / c.length) / 100;

// Every file saved since then, once there are n of them.
const savedAll = (env, since, n) => until(
  () => env.sw.evaluate(async ({ s, n }) => {
    const hits = (await chrome.downloads.search({ orderBy: ['-startTime'] })).filter((i) => i.state === 'complete' && new Date(i.startTime).getTime() >= s - 1000);
    return hits.length >= n ? hits.map((h) => ({ file: h.filename, bytes: h.bytesReceived })) : null;
  }, { s: since, n }),
  { timeout: 90000, what: `${n} saved files` },
);

// A picture of the call picked on the page, as a person does: the pointer
// over it lights it up, a click picks it.
async function pickOn(page, sel) {
  await until(() => page.evaluate(() => document.documentElement.style.cursor === 'crosshair'), { what: 'picking on the page' });
  const at = await page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
  await page.mouse.move(at.x - 30, at.y - 20);
  await sleep(150);
  await page.mouse.move(at.x, at.y);
  await sleep(300);
  await page.mouse.click(at.x, at.y);
  await until(() => page.evaluate(() => document.documentElement.style.cursor !== 'crosshair'), { what: 'picked' });
}

const agreeNow = (env) => env.sw.evaluate(async () => {
  const { settings = {} } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...settings, call: { ...settings.call, agreed: Date.now() } } });
});

async function saved(env, since) {
  const d = await until(
    () => env.sw.evaluate(async (s) => {
      const hit = (await chrome.downloads.search({ orderBy: ['-startTime'] })).find((i) => i.state === 'complete' && new Date(i.startTime).getTime() >= s - 1000);
      return hit ? { file: hit.filename, bytes: hit.bytesReceived } : null;
    }, since),
    { timeout: 60000, what: 'the saved call' },
  );
  if (process.env.REDDOT_KEEP) copyFileSync(d.file, join(process.env.REDDOT_KEEP, `call-${Date.now()}.mp4`));
  return d;
}

// How loud each voice is between two seconds of the file, in dB.
function voices(file, from, to) {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(from), '-t', String(to - from), '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const x = new Float32Array(raw.buffer, raw.byteOffset, raw.length >> 2);
  const level = (hz) => {
    const w = (2 * Math.PI * hz) / 16000;
    let re = 0, im = 0;
    for (let i = 0; i < x.length; i++) {
      re += x[i] * Math.cos(w * i);
      im += x[i] * Math.sin(w * i);
    }
    return Math.round(20 * Math.log10((2 * Math.hypot(re, im)) / x.length + 1e-9));
  };
  return Object.fromEntries([...VOICES, 3300].map((hz) => [hz, level(hz)]));
}
const heard = (v) => VOICES.every((hz) => v[hz] > -35) && v[3300] < -60;

async function syncOf(env) {
  await agreeNow(env);
  const page = await openCall(env, '?kind=sync');
  const at = await tabOf(env, page);
  const r = await env.sw.evaluate((tabId) => globalThis.__reddot.startCall({ tabId }), at);
  expect(r.ok, 'it records', r);
  await sleep(SECONDS * 1000);
  const t0 = Date.now();
  await act(env, r.sessionId, 'stop');
  const d = await saved(env, t0);
  const a = analyze(d.file);
  // The clip is 30 s long; past that, its own loop leaves an uneven second.
  expect(a.flashes >= SECONDS * 0.9 && a.badSpacing <= Math.floor(SECONDS / 30) * 2, 'every second in its place', a);
  expect(a.syncMedian != null && Math.abs(a.syncMedian) <= 0.08, 'sound and picture together', a);
  return a;
}

async function micOf(env) {
  await agreeNow(env);
  const page = await openCall(env);
  const at = await tabOf(env, page);
  const dock = await dockOf(page);
  await press(dock, '#pill');
  const asking = env.ctx.waitForEvent('page', { timeout: 15000 });
  await press(dock, '#callMic');
  const says = (await asking).url().split('/').pop();
  await waitText(dock, '#callMicT', /^On\./);
  await page.bringToFront();
  await press(dock, '#callGo');
  const s = await until(() => recording(env), { what: 'the call recording' });
  const peak = { on: 0, off: 0 };
  const watch = async (k, ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
      const st = (await env.sw.evaluate((t) => globalThis.__reddot.callInfo(t), at)).live;
      peak[k] = Math.max(peak[k], st?.my || 0);
    }
  };
  await watch('on', 4000);
  await act(env, s.id, 'mic', false);
  await sleep(600);
  await watch('off', 2500);
  const t0 = Date.now();
  await act(env, s.id, 'stop');
  const d = await saved(env, t0);
  const p = probe(d.file);
  expect(peak.on > 0.3 && peak.off === 0, 'the meter moves with my mic, and stops with it', { peak });
  expect(p.duration > 6 && heard(voices(d.file, 1, 3)), 'the others are still there', p);
  return { says, peak, duration: p.duration };
}

const scenarios = {
  // A call begins: the pill comes by itself and says so. I agree comes
  // first, once. Then the whole tab goes into one file with everyone's
  // sound, through a tab switch, with the paused part left out.
  async record(env) {
    const page = await openCall(env);
    const dock = await dockOf(page);
    await waitText(dock, '#pill', /Call found/);
    const at = await tabOf(env, page);
    await press(dock, '#pill');
    await waitText(dock, '#callStatus', /Ready/);
    expect((await text(dock, '#callTitle')) === 'Call on 127.0.0.1', 'a title that only says "Video call" names nothing', { got: await text(dock, '#callTitle') });
    expect(await dock.evaluate(() => document.getElementById('callGo').disabled), 'Record call waits for I agree', {});
    await press(dock, '#callAsk .agree');
    await until(() => dock.evaluate(() => !document.getElementById('callGo').disabled), { what: 'Record call to open up' });
    await sleep(500);
    await press(dock, '#callGo');
    const s = await until(() => recording(env), { what: 'the call recording' });
    // It never just vanishes: it shrinks to the pill.
    await sleep(1500);
    const pill = await dockBox(page);
    expect(pill && pill.w > 0 && pill.w < 300, 'the dock stays, as the pill', { pill });
    await waitText(dock, '#pill', /REC/);
    expect((await badge(env)) === 'REC', 'the icon says REC', { badge: await badge(env) });
    await sleep(5000);
    const other = await env.ctx.newPage();
    await other.goto(`${env.base}/ad.html`);
    await sleep(4000);
    await act(env, s.id, 'pause', true);
    const held = await env.sw.evaluate((t) => globalThis.__reddot.callInfo(t), at);
    await sleep(3000);
    const still = await env.sw.evaluate((t) => globalThis.__reddot.callInfo(t), at);
    expect(still.live.state === 'paused' && Math.abs(still.live.recorded - held.live.recorded) < 0.2, 'paused stays put', { held: held.live, still: still.live });
    await act(env, s.id, 'pause', false);
    await sleep(3000);
    const last = (await env.sw.evaluate((t) => globalThis.__reddot.callInfo(t), at)).live;
    const t0 = Date.now();
    await act(env, s.id, 'stop');
    const d = await saved(env, t0);
    const p = probe(d.file);
    const v = p.streams.find((x) => x.type === 'video');
    const facts = { ...p, bytes: d.bytes, last: last.recorded, lost: last.lost, near: voices(d.file, 1, 4), away: voices(d.file, 6, 8.5), after: voices(d.file, last.recorded - 2.5, last.recorded - 0.5) };
    expect(v?.codec === 'h264' && v.width === 1400 && v.height === 900 && p.streams.some((x) => x.type === 'audio'), 'one MP4 of the whole tab with sound', facts);
    expect(Math.abs(p.duration - last.recorded) < 1, 'as long as the recorded time, the pause left out', facts);
    expect(heard(facts.near) && heard(facts.away) && heard(facts.after), 'both people heard, before the switch, in the background and after the pause', facts);
    expect((await badge(env)) === '', 'REC is gone', {});
    return facts;
  },

  // Sound against picture, on the flash-and-beep clip filling the page, and
  // stored in stretches of 6 s instead of 10 minutes, so the file has joins.
  async sync(env) {
    await env.close();
    const e = await setup({ edit: { 'sink/call-clock.js': ['RUN_MAX = 600', 'RUN_MAX = 6'] } });
    try {
      return await syncOf(e);
    } finally {
      await e.close();
    }
  },

  // My mic, switched on while it records: the one window that asks the
  // browser, then the voice is in the file beside the others.
  async mic(old) {
    await old.close();
    // The test browser says yes to the question by itself, as a person would.
    const env = await setup({ args: ['--auto-accept-camera-and-microphone-capture'] });
    try {
      return await micOf(env);
    } finally {
      await env.close();
    }
  },

  // The browser as it comes, without the switch that lets every page sound.
  async autoplay(env) {
    await env.close();
    const e = await setup({ autoplay: false });
    try {
      await agreeNow(e);
      const page = await openCall(e);
      await page.mouse.click(600, 800);
      const r = await e.sw.evaluate((tabId) => globalThis.__reddot.startCall({ tabId }), await tabOf(e, page));
      expect(r.ok, 'it records', r);
      await sleep(4000);
      const t0 = Date.now();
      await act(e, r.sessionId, 'stop');
      const d = await saved(e, t0);
      const v = voices(d.file, 1, 3);
      expect(heard(v), 'sound without any click on a page of RedDot', v);
      return { ...v, duration: probe(d.file).duration };
    } finally {
      await e.close();
    }
  },

  // RedDot dies under a running call: what it had is in Unfinished, whole,
  // with nothing to "continue", and saves.
  async crash(env) {
    await agreeNow(env);
    const page = await openCall(env);
    const r = await env.sw.evaluate((tabId) => globalThis.__reddot.startCall({ tabId }), await tabOf(env, page));
    await sleep(7000);
    await env.sw.evaluate(() => chrome.offscreen.closeDocument());
    const hub = await env.ctx.newPage();
    await hub.goto(`chrome-extension://${env.id}/hub/hub.html#unf`);
    const row = hub.locator('#unfList > *', { hasText: '127.0.0.1' }).first();
    await row.waitFor({ timeout: 30000 }).catch(async () => {
      throw new Error(`not listed: ${await hub.locator('body').innerText()}`);
    });
    const says = (await row.innerText()).replace(/\n+/g, ' / ');
    expect(!/Continue|tab closed/i.test(says), 'a call is over: nothing to continue', { says });
    expect((await badge(env)) === '', 'no REC left on the icon', { badge: await badge(env) });
    const t0 = Date.now();
    await env.sw.evaluate((id) => globalThis.__reddot.startSave(id, {}), r.sessionId);
    const p = probe((await saved(env, t0)).file);
    expect(p.duration > 4, 'what was stored is whole', p);
    return { says, duration: p.duration };
  },

  // A slide that stands still sends no new pictures. Its time still counts.
  async still(env) {
    await agreeNow(env);
    const page = await openCall(env, '?kind=sync');
    const at = await tabOf(env, page);
    const r = await env.sw.evaluate((tabId) => globalThis.__reddot.startCall({ tabId }), at);
    await sleep(3000);
    await page.evaluate(() => document.querySelector('video').pause());
    await sleep(7000);
    const { recorded } = (await env.sw.evaluate((t) => globalThis.__reddot.callInfo(t), at)).live;
    const t0 = Date.now();
    await act(env, r.sessionId, 'stop');
    const p = probe((await saved(env, t0)).file);
    expect(Math.abs(p.duration - recorded) < 1 && recorded > 9, 'as long as the call', { ...p, recorded });
    return { recorded, ...p };
  },

  // A video of the page is being recorded when the call starts: one tab gives
  // one capture, so they share it and hand it back.
  async beside(env) {
    await agreeNow(env);
    const page = await openCall(env);
    const at = await tabOf(env, page);
    const held = () => env.sw.evaluate((t) => globalThis.__reddot.keepState(t), at);
    const got = await env.sw.evaluate((t) => globalThis.__reddot.ensureKeepAlive(t), at);
    expect(got, 'the keep-alive capture', { got });
    const r = await env.sw.evaluate((tabId) => globalThis.__reddot.startCall({ tabId }), at);
    expect(r.ok, 'the call takes over the capture', r);
    await sleep(2500);
    expect((await held()).held, 'the tab counts as held by the call', await held());
    // Muted for me only: RedDot stops playing the call back, the file keeps it.
    await env.sw.evaluate((t) => chrome.tabs.update(t, { muted: true }), at);
    const mine = await until(async () => {
      const st = (await env.sw.evaluate((t) => globalThis.__reddot.callInfo(t), at)).live;
      return st.heard === false && st;
    }, { what: 'the mute button reaching the recorder' });
    expect(mine.call > 0.3, 'the call is still recorded while muted', mine);
    const t0 = Date.now();
    await act(env, r.sessionId, 'stop');
    const d = await saved(env, t0);
    expect(heard(voices(d.file, 0.5, 2)), 'recorded', {});
    return { again: await env.sw.evaluate((t) => globalThis.__reddot.ensureKeepAlive(t), at), duration: probe(d.file).duration };
  },

  // The call's window is closed: what was recorded saves by itself.
  async closed(env) {
    await agreeNow(env);
    const page = await openCall(env, '?title=Physics%20review%20%7C%20Zoom&kind=canvas');
    const r = await env.sw.evaluate((tabId) => globalThis.__reddot.startCall({ tabId }), await tabOf(env, page));
    expect(r.ok, 'it records', r);
    await sleep(4000);
    const t0 = Date.now();
    await page.close();
    const d = await saved(env, t0);
    // The file can finish before its job is marked saved (a write behind, under load).
    const readJobs = () => env.sw.evaluate(async () => Object.values((await chrome.storage.session.get('jobs')).jobs || {}).map((j) => ({ kind: j.kind, phase: j.phase, filename: j.filename, title: j.title })));
    const jobs = await until(async () => { const all = await readJobs(); return all.some((j) => j.phase === 'saved' && j.filename) && all; }, { timeout: 15000, what: 'the job marked saved' }).catch(readJobs);
    const name = jobs.find((j) => j.phase === 'saved')?.filename;
    const p = probe(d.file);
    expect(p.duration > 3 && heard(voices(d.file, 1, 3)), 'whole, with both voices', p);
    expect(/Physics review/.test(name), 'named from the tab\'s own title', { name, jobs });
    return { duration: p.duration, name };
  },

  // A call in an app: the browser's own box picks a window (answered by the
  // test browser here, with a picture of its own).
  async app(env) {
    await env.close();
    const e = await setup({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=display-media-type=window'] });
    try {
      const hub = await e.ctx.newPage();
      await hub.goto(`chrome-extension://${e.id}/hub/hub.html#now/app`);
      await pressLoc(hub.mainFrame(), hub.locator('#appAsk .agree'), 'I agree');
      const s = await until(() => recording(e), { timeout: 20000, what: 'the window recording' }).catch(async (err) => {
        throw new Error(`${err.message}; the hub says: ${await hub.locator('#appSay').textContent()}; logs: ${e.logs.join(' | ')}`);
      });
      await hub.locator('.lcard.call').waitFor();
      const card = await hub.locator('.lcard.call').innerText();
      await sleep(4000);
      const t0 = Date.now();
      await pressLoc(hub.mainFrame(), hub.locator('.lcard.call [data-a="done"]'), 'Stop and save');
      const d = await saved(e, t0);
      const p = probe(d.file);
      expect(p.duration > 3 && p.streams.some((x) => x.type === 'video'), 'the window saved', p);
      return { card: card.replace(/\n+/g, ' / '), ...p, app: s.app };
    } finally {
      await e.close();
    }
  },

  // "Keep RedDot out of the video": the dock says where it goes, then hides;
  // the icon says REC.
  async hide(env) {
    await agreeNow(env);
    await setCall(env, { hide: true });
    const page = await openCall(env);
    const dock = await dockOf(page);
    await press(dock, '#pill');
    await waitText(dock, '#callNote', /hides while it records/);
    await press(dock, '#callGo');
    await waitText(dock, '#toast', /steps out of the video/, 8000);
    const s = await until(() => recording(env), { what: 'the call recording' });
    await until(() => page.evaluate(() => !document.querySelector('reddot-dock')), { what: 'the dock out of the picture' });
    expect((await badge(env)) === 'REC', 'the icon says REC', { badge: await badge(env) });
    await sleep(3000);
    const t0 = Date.now();
    await act(env, s.id, 'stop');
    const d = await saved(env, t0);
    const p = probe(d.file);
    expect(p.duration > 2, 'it is saved', p);
    return { duration: p.duration };
  },

  // A class: Focus on the teacher's screen, picked on the page; a person
  // given a file of their own; the screen share ends and the call's file goes
  // back to the whole call by itself, while the person's file goes on.
  async focus(env) {
    await agreeNow(env);
    await setCall(env, { follow: false });
    const page = await openCall(env, '?kind=feeds');
    const tab = await tabOf(env, page);
    const dock = await dockOf(page);
    await press(dock, '#pill');
    await waitText(dock, '#callViewT', /Everything the tab shows/);
    await press(dock, '#callGo');
    const s = await until(() => recording(env), { what: 'the call recording' });
    const now = async () => (await infoOf(env, tab)).live?.recorded ?? 0;
    await sleep(3500);
    await press(dock, '#pill');
    await press(dock, '#callView [data-v="focus"]');
    const tFocus = await now();
    await pickOn(page, '#share');
    await until(async () => (await infoOf(env, tab)).live?.focus, { what: 'the recording focused' });
    await waitText(dock, '#pTime', /⌖/, 5000); // the pill says it is focused
    await sleep(4000);
    await press(dock, '#pill');
    await press(dock, '#callAdd');
    await pickOn(page, '#p1');
    await until(async () => (await infoOf(env, tab)).live?.files?.length === 1, { what: 'a file of their own' });
    const tAdd = await now();
    await waitText(dock, '#callFiles', /Person 1/);
    await sleep(3500);
    const tGone = await now();
    await page.evaluate(() => window.unshare());
    await waitText(dock, '#callViewT', /gone, so it’s back on the whole call/, 10000);
    expect(!(await infoOf(env, tab)).live?.focus, 'not focused any more', {});
    await sleep(3000);
    const t0 = Date.now();
    await act(env, s.id, 'stop');
    const files = await savedAll(env, t0, 2);
    // The test browser saves under made-up names: the call's file is the tab's size.
    const width = (f) => probe(f.file).streams.find((x) => x.type === 'video')?.width;
    const main = files.find((f) => width(f) === 1400);
    const own = files.find((f) => f !== main);
    expect(own && main, 'the call and the person, each a file', { files: files.map((f) => ({ ...f, width: width(f) })) });
    const m = probe(main.file);
    const o = probe(own.file);
    const at = { wide: share(cells(main.file, 2)), focused: share(cells(main.file, tFocus + 4)), after: share(cells(main.file, tGone + 3)), person: share(cells(own.file, 2), 'r'), personAfterShare: share(cells(own.file, tGone - tAdd + 2), 'r') };
    expect(at.wide < 0.62 && at.focused > 0.66 && at.after < 0.05, 'whole call, then the screen filling it, then the whole call again once the screen is gone', at);
    expect(at.person > 0.5 && at.personAfterShare > 0.5, 'the person’s own file is that person, all along', at);
    expect(o.duration > 5 && Math.abs(o.duration - (m.duration - tAdd)) < 1.5, 'the person’s file runs from when they were added', { own: o.duration, call: m.duration, tAdd });
    expect(heard(voices(own.file, 1, 3)), 'the person’s file has the call’s sound', { voices: voices(own.file, 1, 3) });
    const v = o.streams.find((x) => x.type === 'video');
    return { ...at, own: `${v?.width}x${v?.height}`, ownDuration: o.duration, callDuration: m.duration };
  },

  // Follow a shared screen (on by default): a picture the call makes far
  // bigger than the rest is zoomed to, and let go of when it shrinks back.
  async follow(env) {
    await agreeNow(env);
    const page = await openCall(env, '?kind=feeds&small=1');
    const tab = await tabOf(env, page);
    const dock = await dockOf(page);
    await press(dock, '#pill');
    await waitText(dock, '#callViewT', /Zooms in on a shared screen by itself/);
    await press(dock, '#callGo');
    const s = await until(() => recording(env), { what: 'the call recording' });
    const now = async () => (await infoOf(env, tab)).live?.recorded ?? 0;
    await sleep(3000);
    const tGrow = await now();
    await page.evaluate(() => window.grow());
    await until(async () => (await infoOf(env, tab)).live?.focus, { what: 'it zoomed in by itself' });
    await waitText(dock, '#callViewT', /On a shared screen now/);
    await sleep(3500);
    const tShrink = await now();
    await page.evaluate(() => window.shrink());
    await until(async () => !(await infoOf(env, tab)).live?.focus, { what: 'it zoomed back out' });
    await sleep(3000);
    const t0 = Date.now();
    await act(env, s.id, 'stop');
    const d = await saved(env, t0);
    const at = { before: share(cells(d.file, 1.5)), grown: share(cells(d.file, tGrow + 4)), after: share(cells(d.file, tShrink + 2.5)) };
    expect(at.before < 0.2 && at.grown > 0.6 && at.after < 0.2, 'zoomed in on the shared screen only while it stood out', at);
    return at;
  },

  // Messenger's way, recorded: in a window with no toolbar the dock stays,
  // as the pill (there is no icon there to bring it back). The hub's Stop
  // and save ends a call in a tab, and its card says so at once.
  async bare(env) {
    await agreeNow(env);
    const opened = env.ctx.waitForEvent('page');
    await env.sw.evaluate((url) => chrome.windows.create({ url, type: 'popup', width: 900, height: 760 }), `${env.base}/call.html?kind=canvas`);
    const win = await opened;
    const dock = await dockOf(win);
    await press(dock, '#pill');
    await waitText(dock, '#callNote', /stays here as the small pill/);
    await press(dock, '#callGo');
    const s = await until(() => recording(env), { what: 'the call recording' });
    await sleep(2500);
    const size = () => win.evaluate(() => { const r = document.querySelector('reddot-dock')?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null; });
    const pill = await size();
    expect(pill && pill.w > 0 && pill.w < 300, 'the dock stays, as the pill', { pill });
    await waitText(dock, '#pill', /REC/);
    const hub = await env.ctx.newPage();
    await hub.goto(`chrome-extension://${env.id}/hub/hub.html#now`);
    const card = hub.locator(`.lcard.call[data-id="${s.id}"]`);
    await card.waitFor();
    await sleep(2000);
    const t0 = Date.now();
    await pressLoc(hub.mainFrame(), card.locator('[data-a="done"]'), 'Stop and save');
    const said = await card.locator('[data-f="time"]').textContent({ timeout: 1500 }).catch(() => 'gone');
    expect(/stopping|gone/.test(said), 'the card says it is stopping at once', { said });
    const d = await saved(env, t0);
    const p = probe(d.file);
    expect(p.duration > 3, 'the call is saved from the hub', p);
    await until(async () => !(await recording(env)), { what: 'nothing left recording' });
    return { pill, said, duration: p.duration };
  },

  // No click on the icon yet: the browser refuses the tab, the card says
  // which click it wants, and that click is taken as "record it".
  async click(env) {
    await env.close();
    const e = await setup({ allowed: false });
    try {
      await agreeNow(e);
      const page = await openCall(e);
      const dock = await dockOf(page);
      await press(dock, '#pill');
      await press(dock, '#callGo');
      await waitText(dock, '#callStatus', /One more click/);
      const says = await text(dock, '#callWhere');
      expect(/in the toolbar/.test(says), 'a tab says where its icon is', { says });
      expect(await dock.evaluate(() => !document.getElementById('callStep').hidden && document.getElementById('callGo').hidden), 'the step box takes Record call’s place', {});
      const tab = await tabOf(e, page);
      expect((await tabBadge(e, tab)) === 'GO', 'the icon says GO in that tab', { badge: await tabBadge(e, tab) });
      await press(dock, '#callCancel');
      await waitText(dock, '#callStatus', /Ready/);
      expect((await tabBadge(e, tab)) === '' && (await dock.evaluate(() => document.getElementById('callStep').hidden)), 'Cancel takes the step and the GO away', { badge: await tabBadge(e, tab) });
      // Messenger's way: a window of its own, with no toolbar.
      const opened = e.ctx.waitForEvent('page');
      await e.sw.evaluate((url) => chrome.windows.create({ url, type: 'popup', width: 900, height: 760 }), `${e.base}/call.html?kind=canvas`);
      const win = await opened;
      const there = await dockOf(win);
      await press(there, '#pill');
      await press(there, '#callGo');
      await waitText(there, '#callStatus', /One more click/);
      const popup = await text(there, '#callWhere');
      expect(/^Right-click this window, then pick Record this call/.test(popup), 'a window without a toolbar says what else to do', { popup });
      return { says, popup };
    } finally {
      await e.close();
    }
  },

  // Locked music (v1.4): the card says so with a reminder, and Continue
  // anyway records the sound the tab plays, in the sink, as an M4A.
  async tabsound(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/sound.html?lock=1&src=/media/sound/song.m4a`);
    const locked = await until(() => page.evaluate(() => window.locked), { what: 'the lock on' });
    expect(locked === true, 'Clear Key locks the player', { locked });
    await page.evaluate(() => player.play());
    await page.bringToFront();
    await env.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); return globalThis.__reddot.toggleDock(t.id); });
    const dock = await dockOf(page);
    await openCardNamed(dock, 'Night Drive');
    await waitText(dock, '#statusText', /Locked/, 20000);
    expect(await dock.evaluate(() => !document.getElementById('lockNote').hidden), 'the reminder shows', {});
    const since = Date.now();
    await pressLoc(dock, dock.locator('#actions .btn', { hasText: 'Continue anyway' }), 'Continue anyway');
    await waitText(dock, '#actions', /Save now/, 20000);
    await sleep(8000);
    await pressLoc(dock, dock.locator('#actions .btn', { hasText: 'Save now' }), 'Save now');
    const song = await until(
      async () => (await savedAll(env, since, 1)).map((f) => ({ ...f, p: probe(f.file) })).find((f) => f.p.streams.some((x) => x.type === 'audio')) || null,
      { timeout: 60000, what: 'the sound saved' },
    );
    const audio = song.p.streams.filter((x) => x.type === 'audio');
    expect(audio.length === 1 && audio[0].codec === 'aac' && !song.p.streams.some((x) => x.type === 'video' && x.codec === 'h264'), 'only the sound, AAC', song.p);
    expect(song.p.duration > 5 && song.p.duration < 14, 'what played while it recorded', song.p);
    await pressLoc(dock, dock.locator('#actions .btn', { hasText: 'Stop' }), 'Stop');
    await waitText(dock, '#actions', /Continue anyway/, 20000);
    return { duration: song.p.duration };
  },
};

const want = process.argv.slice(2);
const names = Object.keys(scenarios).filter((n) => !want.length || want.includes(n));
let failed = 0;
for (const n of names) {
  const env = await setup();
  const t = Date.now();
  try {
    const facts = await scenarios[n](env);
    console.log(`PASS ${n} (${((Date.now() - t) / 1000).toFixed(1)}s) ${JSON.stringify(facts)}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL ${n}: ${e.message}`);
    for (const l of env.logs.slice(-12)) console.log('   ', l);
  } finally {
    await env.close();
  }
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
