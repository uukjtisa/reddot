// End-to-end suite: real Chromium with the unpacked extension loaded,
// driving real video playback, then checking the saved MP4 with ffmpeg.
//
//   node scripts/make-test-media.mjs      (once)
//   node tests/e2e/run.mjs                (all scenarios)
//   node tests/e2e/run.mjs timeline speed (some)
//   set HEADED=1 to watch it
//   set REDDOT_GPU=1 to draw with the graphics card
//
// It draws in software by default: on a PC with a virtual display (remote
// desktop), the browser itself drops about a frame a second with the graphics
// card, with no extension loaded at all, and the frame checks fail for it.
//
// Uses Playwright's Chromium build: branded Chrome 137+ ignores
// --load-extension, so it cannot be driven this way.

import { chromium } from 'playwright-core';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './server.mjs';
import { analyze, beeps, flashes, probe, tagsOf } from './analyze.mjs';
import { sleep, until, dockOf, activate, frames2, settle, press, pressLoc, openCardNamed, sessionsOf, pressUntil, text, waitText, startRecording, vid, playTo } from './drive.mjs';

// REDDOT_EXT: another copy of the extension, for an A/B against a release.
const EXT = (process.env.REDDOT_EXT || fileURLToPath(new URL('../../extension/', import.meta.url))).replace(/[\\/]$/, '');
const CHROME = process.env.REDDOT_CHROME || join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe');
const SYNC_LIMIT = 0.06;

// ------------------------------------------------------------ harness

async function setup() {
  const { server, port } = await serve();
  // Another origin: no CORS, and a hotlink check that wants this page's address.
  const other = await serve(0, { cors: false, referer: `http://127.0.0.1:${port}/` });
  const userDataDir = mkdtempSync(join(tmpdir(), 'reddot-e2e-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: CHROME,
    headless: !process.env.HEADED,
    acceptDownloads: true,
    viewport: { width: 1400, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, ...(process.env.REDDOT_GPU ? [] : ['--disable-gpu']), '--autoplay-policy=no-user-gesture-required'],
  });
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 20000 }));
  const logs = [];
  ctx.on('console', (m) => {
    if (/RedDot/i.test(m.text()) || m.type() === 'error') logs.push(`[${m.type()}] ${m.text()}`);
  });
  return {
    ctx,
    sw,
    logs,
    base: `http://127.0.0.1:${port}`,
    alt: `http://localhost:${port}`,
    other: `http://127.0.0.1:${other.port}`,
    async close() {
      await ctx.close().catch(() => {});
      server.close();
      other.server.close();
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}


async function newDownload(env, since, timeout = 60000) {
  return until(
    () =>
      env.sw.evaluate(async (s) => {
        const items = await chrome.downloads.search({ orderBy: ['-startTime'] });
        const hit = items.find((i) => i.state === 'complete' && new Date(i.startTime).getTime() >= s - 1000);
        return hit ? { file: hit.filename, bytes: hit.bytesReceived } : null;
      }, since),
    { timeout, what: 'a finished download' },
  ).then((d) => {
    if (process.env.REDDOT_KEEP) copyFileSync(d.file, join(process.env.REDDOT_KEEP, basename(d.file)));
    return d;
  });
}

// The file name the extension asked the browser for, for the latest save.
// (This harness names downloads by random ids, so the file's own name can't tell.)
const askedName = (env) =>
  env.sw.evaluate(async () => {
    const jobs = Object.values((await chrome.storage.session.get('jobs')).jobs || {});
    const last = jobs.filter((j) => j.phase === 'saved' && j.filename).sort((a, b) => b.at - a.at)[0];
    return last ? last.filename.split('/').pop() : null;
  });

async function openPlayer(env, path) {
  const page = await env.ctx.newPage();
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.goto(`${env.base}${path}`);
  await until(() => vid(page, () => document.querySelector('video')?.readyState >= 2), { what: 'video data' });
  return page;
}

function expect(cond, message, facts) {
  if (!cond) throw new Error(`${message}\n  ${JSON.stringify(facts)}`);
}

// A direct copy holds every frame and sample of the source. It is no longer
// the same bytes: the page's link and preview are written into it (Settings,
// Tags and cover in video files), which lays the boxes out anew.
function expectWhole(file, name, message) {
  const src = probe(fileURLToPath(new URL(`./media/${name}`, import.meta.url)));
  const got = probe(file);
  const kept = got.streams.filter((x) => x.type === 'video' || x.type === 'audio');
  const ok = kept.length === src.streams.length && src.streams.every((x, i) => kept[i].type === x.type && kept[i].codec === x.codec && kept[i].frames === x.frames) && Math.abs(got.duration - src.duration) < 0.05;
  expect(ok, message, { src, got });
}

// Every file name the extension asks the browser for from now on (the
// harness names the saved files by random ids, so the files can't tell).
// Each save's type is kept too: Chrome names a download by its type, so an
// MP3 typed video/mp4 asked to be "x.mp3" arrives as "x.mp4". The test
// browser names every download by a GUID instead, which hides that; so every
// name asked for is checked against its type here.
const watchNames = (env) =>
  env.sw.evaluate(() => {
    if (globalThis.__asked) return;
    globalThis.__asked = [];
    const real = chrome.downloads.download.bind(chrome.downloads);
    chrome.downloads.download = (o, ...rest) => {
      const type = fetch(o.url).then((r) => { r.body?.cancel(); return (r.headers.get('content-type') || '').split(';')[0].trim(); }, (e) => `unread: ${e.message}`);
      globalThis.__asked.push({ name: o.filename || '', type });
      return real(o, ...rest);
    };
  });
const FITS = { mp4: ['video/mp4'], m4v: ['video/mp4'], mov: ['video/quicktime'], webm: ['video/webm'], m4a: ['audio/mp4', 'audio/x-m4a'], mp3: ['audio/mpeg'], aac: ['audio/aac'], opus: ['audio/ogg', 'audio/opus'], ogg: ['audio/ogg'], weba: ['audio/webm'], jpg: ['image/jpeg'], png: ['image/png'], webp: ['image/webp'], avif: ['image/avif'], gif: ['image/gif'], svg: ['image/svg+xml'] };
async function askedNames(env) {
  const asked = await env.sw.evaluate(async () => Promise.all(globalThis.__asked.splice(0).map(async (x) => ({ name: x.name, type: await x.type }))));
  const wrong = asked.filter((x) => !(FITS[x.name.split('.').pop().toLowerCase()] || [x.type]).includes(x.type));
  expect(!wrong.length, 'every file is typed for its ending (else Chrome renames it)', { wrong });
  return asked.map((x) => x.name);
}

// What a saved file is, from its first bytes.
function kindOf(file) {
  const b = readFileSync(file).subarray(0, 64);
  const at = (i, t) => b.subarray(i, i + t.length).toString('latin1') === t;
  if (at(0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
  if (b[0] === 0x89 && at(1, 'PNG')) return 'png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  if (at(4, 'ftyp')) return 'mp4';
  if (at(0, 'OggS')) return 'ogg';
  if (/<svg|<\?xml|<!--/.test(b.toString('latin1'))) return 'svg';
  return '?';
}

// The finished downloads since `since`, oldest first, once there are n.
async function downloadsSince(env, since, n, timeout = 60000) {
  const got = await until(
    () =>
      env.sw.evaluate(
        async ([s, k]) => {
          const items = (await chrome.downloads.search({ orderBy: ['startTime'] })).filter((i) => i.state === 'complete' && new Date(i.startTime).getTime() >= s - 1000);
          return items.length >= k && items.map((i) => ({ file: i.filename, bytes: i.bytesReceived }));
        },
        [since, n],
      ),
    { timeout, what: `${n} finished downloads` },
  );
  return got.map((d) => ({ ...d, kind: kindOf(d.file) }));
}

// The first finished download of this kind since `since`.
const downloadOf = (env, since, kind, timeout = 60000) =>
  until(
    async () => {
      const all = await env.sw.evaluate(async (s) => (await chrome.downloads.search({ orderBy: ['startTime'] })).filter((i) => i.state === 'complete' && new Date(i.startTime).getTime() >= s - 1000).map((i) => ({ file: i.filename, bytes: i.bytesReceived })), since);
      return all.map((d) => ({ ...d, kind: kindOf(d.file) })).find((d) => d.kind === kind) || null;
    },
    { timeout, what: `a saved ${kind}` },
  );

const centerOf = (page, sel) => page.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }, sel);
const pad2 = (n) => String(n).padStart(2, '0');
const today = (d = new Date()) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const MEDIA = (p) => fileURLToPath(new URL(`./media/${p}`, import.meta.url));

// One setting changed for the rest of the run of this browser.
const setSetting = (env, group, key, value) =>
  env.sw.evaluate(
    async ([g, k, v]) => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, [g]: { ...(settings[g] || {}), [k]: v } } });
    },
    [group, key, value],
  );

function checkFile(a, { duration, tol = 0.6, audio = true, lossy = false, codec = 'h264' }) {
  const v = a.streams.find((s) => s.type === 'video');
  expect(v && v.codec === codec, `video stream should be ${codec}`, a);
  if (audio) expect(a.streams.some((s) => s.type === 'audio'), 'audio stream missing', a);
  expect(Math.abs(a.duration - duration) <= tol, `duration ${a.duration.toFixed(2)}s, expected ~${duration}s`, a);
  if (lossy) {
    expect(a.flashes >= Math.round(duration) * 0.5, `only ${a.flashes} flashes survived`, a);
    expect(a.badOrder === 0, `timeline out of order: ${a.badOrder} flash gaps not whole seconds`, a);
  } else {
    expect(Math.abs(a.flashes - Math.round(duration)) <= 1, `flash count ${a.flashes}, expected ~${Math.round(duration)}`, a);
    expect(a.badSpacing === 0, `timeline out of order: ${a.badSpacing} flash gaps off 1.0s (min ${a.spacingMin}, max ${a.spacingMax})`, a);
  }
  if (audio) expect(a.syncMedian != null && Math.abs(a.syncMedian) <= SYNC_LIMIT, `A/V sync off: median ${a.syncMedian}`, a);
}

// ------------------------------------------------------------ scenarios

async function startCatching(dock) {
  await press(dock, '#actions .btn.rec');
  await waitText(dock, '#statusText', /Catching|Complete/, 20000);
}
// The dock grows when Max is pressed, so the press is checked, not assumed.
const pressMax = (dock) => pressUntil(dock, '#speed [data-rate="max"]', () => dock.evaluate(() => /Auto pace|Complete/.test(document.getElementById('statusText').textContent) || document.querySelector('#speed [data-rate="max"]').classList.contains('on')), 'Max');

const scenarios = {
  // Skip ahead, rewind into the hole, save early: one file in video order,
  // no repeats, the unfilled tail cut.
  // His report: the icon clicked again and again because the dock was slow,
  // then a white sheet around the dock. Every click must count once: clicks
  // while it opens are ignored, one dock only, nothing opaque around it.
  async rapidopen(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    await page.bringToFront();
    const t0 = Date.now();
    await env.sw.evaluate(async (n) => {
      globalThis.__clicks = n;
      const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      for (let i = 0; i < (globalThis.__clicks || 6); i++) globalThis.__reddot.clickIcon(t);
    }, Number(process.env.REDDOT_CLICKS || 6));
    const dock = await dockOf(page);
    await waitText(dock, '#statusText', /Ready/);
    const openMs = Date.now() - t0;
    await sleep(1500);
    const docks = await page.evaluate(() => document.querySelectorAll('reddot-dock').length);
    expect(docks === 1, 'one dock after six quick clicks', { docks });
    const box = await page.evaluate(() => {
      const r = document.querySelector('reddot-dock').getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    });
    // The 8px margin the panel leaves for its shadow must show the page (#111), not a sheet.
    const shot = await page.screenshot({ clip: { x: Math.round(box.x), y: Math.round(box.y + box.h - 4), width: 4, height: 3 } });
    const px = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64;
      await img.decode();
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return Array.from(g.getImageData(1, 1, 1, 1).data.slice(0, 3));
    }, shot.toString('base64'));
    expect(Math.max(...px) < 80, 'no opaque sheet around the dock', { px, box });
    // One more click after it opened closes it.
    await env.sw.evaluate(async () => {
      const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await globalThis.__reddot.clickIcon(t);
    });
    await until(() => page.evaluate(() => !document.querySelector('reddot-dock')), { what: 'closed by the next click' });
    return { openMs, docks, px };
  },

  // His report: frame spikes, worst on a phone. The page's CPU is slowed 4x
  // (a phone-class device) and the same kind of clip is recorded at the old
  // default (upscaled to 1080p) and at source size; the file's frame pacing
  // is measured. Source size must hold its frames.
  async smooth(env) {
    const rate = Number(process.env.REDDOT_THROTTLE || 4);
    const one = async (clip, size) => {
      const page = await openPlayer(env, `/play.html?src=${clip}`);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate });
      const dock = await activate(env, page);
      await waitText(dock, '#statusText', /Ready/);
      await dock.evaluate((s) => { const el = document.getElementById('size'); el.value = s; el.dispatchEvent(new Event('change')); }, size);
      await startRecording(dock);
      await vid(page, () => document.querySelector('video').play());
      await playTo(page, 11);
      await vid(page, () => document.querySelector('video').pause());
      await sleep(1200);
      const st = await dock.evaluate(() => {
        const c = (globalThis.__reddotDock?.model?.list || []).find((x) => x.st);
        return c ? { presented: c.st.presented, skipped: c.st.skipped, backlog: c.st.backlog } : null;
      });
      const since = Date.now();
      await press(dock, '#actions .btn.primary');
      await waitText(dock, '#jobs', /Saved/, 90000);
      const { file } = await newDownload(env, since);
      const a = analyze(file);
      const v = a.streams.find((s) => s.type === 'video');
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await page.close();
      return { st, size: `${v.width}x${v.height}`, frames: v.frames, perSec: Math.round((v.frames / a.duration) * 10) / 10, hitches: a.hitches, worstGap: a.worstGap, badOrder: a.badOrder };
    };
    const old = await one('sync20.mp4', 'auto');
    const src = await one('sync25.mp4', 'source');
    expect(src.size === '1280x720', 'source size keeps the video size', src);
    expect(src.perSec >= 27, 'source size keeps nearly every frame on a slow CPU', { old, src });
    return { rate, upscaled: old, source: src };
  },

  // TikTok-shaped page (served at tiktok.com through a route): the caption
  // and the handle name a clip, a clip with only a handle is named by it,
  // and no two cards share a name.
  async names(env) {
    const page = await env.ctx.newPage();
    const item = (src, desc, who) =>
      `<div data-e2e="recommend-list-item-container" style="height:170px"><video muted loop autoplay playsinline src="/media/${src}" style="height:140px"></video>` +
      (desc ? `<div data-e2e="video-desc">${desc}</div>` : '') + (who ? `<a data-e2e="video-author-uniqueid">${who}</a>` : '') + '</div>';
    const html = `<!doctype html><title>For You | TikTok</title><body style="margin:0;background:#111;color:#ddd">` +
      item('sync20.mp4', 'cooking pasta in 30 seconds #food #fyp', 'ana_cooks') + item('sync25.mp4', '', 'bo.films') + item('sync30.mp4', '', '') + '</body>';
    await page.route('https://www.tiktok.com/**', async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.startsWith('/media/')) return route.fulfill({ response: await page.request.fetch(`${env.base}${u.pathname}`, { headers: route.request().headers() }) });
      return route.fulfill({ body: html, contentType: 'text/html' });
    });
    await page.goto('https://www.tiktok.com/foryou');
    await until(() => vid(page, () => [...document.querySelectorAll('video')].filter((v) => !v.paused && v.readyState >= 2).length === 3), { what: 'three clips playing' });
    const dock = await activate(env, page);
    const names = await until(async () => {
      const n = await dock.locator('#cards .card-name').allTextContents();
      return n.length === 3 && n.some((x) => x.startsWith('@ana_cooks')) && n;
    }, { what: 'three named cards', timeout: 20000 });
    expect(names.includes('@ana_cooks · cooking pasta in 30 seconds'), 'caption and handle name the clip', { names });
    expect(names.some((x) => x.startsWith('@bo.films')), 'a handle names a clip without a caption', { names });
    expect(new Set(names).size === 3, 'no two cards share a name', { names });
    expect(!names.some((x) => /playback settings/i.test(x)), 'no player chrome as a name', { names });
    await page.close();
    return { names };
  },

  // The name box: typed once, it names the card, survives a reload, and
  // names both the recording's file and the direct copy's. ↺ goes back.
  async namebox(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    let dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    const detected = await until(() => dock.locator('#name').inputValue().then((v) => v || null), { what: 'the detected name in the box' });
    await dock.locator('#name').fill('My test name');
    await waitText(dock, '#cards .card-name', /^My test name$/);
    await sleep(600);
    await page.reload();
    await until(() => vid(page, () => document.querySelector('video')?.readyState >= 2), { what: 'video data after reload' });
    dock = await dockOf(page).catch(() => null) || await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    const kept = await until(() => dock.locator('#name').inputValue().then((v) => (v === 'My test name' ? v : null)), { what: 'the typed name after a reload' });
    // The direct copy takes the name.
    await waitText(dock, '#dcTitle', /Video file/, 20000);
    let since = Date.now();
    await press(dock, '#dcGo');
    await newDownload(env, since);
    const copy = await until(() => askedName(env), { what: 'the copy saved' });
    expect(copy.startsWith('My test name'), 'the direct copy is saved under the typed name', { copy });
    // The recording takes it too.
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 4);
    await vid(page, () => document.querySelector('video').pause());
    since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    await newDownload(env, since);
    const rec = await until(async () => { const n = await askedName(env); return n !== copy && n; }, { what: 'the recording saved' });
    expect(rec.startsWith('My test name'), 'the recording is saved under the typed name', { rec });
    await press(dock, '#nameUndo');
    const back = await until(() => dock.locator('#name').inputValue().then((v) => (v === detected ? v : null)), { what: 'the detected name back after ↺' });
    return { detected, kept, copy, recording: rec, back };
  },

  // A video the page gives no name: its file is named by parts (site, date,
  // time to the millisecond, length), the same in the box, under "Saves as"
  // and on disk. Settings reorders them with arrows; a named one has its own list.
  async autoname(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4&title=Home');
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /Video file/, 20000);
    const box = () => dock.locator('#name').inputValue();
    const FIRST = /^127\.0\.0\.1 · (\d{4}-\d\d-\d\d) · (\d\d\.\d\d\.\d\d\.\d{3}) · 20s$/;
    const name = await until(() => box().then((v) => (FIRST.test(v) ? v : null)), { what: 'a name made of parts in the box' });
    const card = await text(dock, '#cards .card-name');
    expect(/^(Main player|Video 1)$/.test(card), 'the card keeps its short label', { card });
    await sleep(2500);
    expect((await box()) === name, 'the name holds still', { name, now: await box() });
    expect((await text(dock, '#dcSaveAs b')) === `${name}.mp4`, 'Saves as shows the same name', { shown: await text(dock, '#dcSaveAs b') });
    const copied = async () => {
      const before = await askedName(env);
      await press(dock, '#dcGo');
      return until(async () => { const n = await askedName(env); return n !== before && n; }, { timeout: 60000, what: 'the copy saved' });
    };
    const file1 = await copied();
    expect(file1 === `${name}.mp4`, 'the copy is saved under that name', { file1, name });

    // Settings: Date moved left with its arrow, Quality added from the menu,
    // which stays open, then Time taken out from the same menu.
    const id = new URL(env.sw.url()).host;
    const hub = await env.ctx.newPage();
    await hub.goto(`chrome-extension://${id}/hub/hub.html#set/g-save`);
    const row = '[data-names="unnamed"]';
    const chips = () => hub.locator(`${row} .npart b`).allTextContents();
    await until(async () => (await chips()).join() === 'Site,Date,Time,Length', { what: 'the parts in their default order' });
    expect(await hub.locator(`${row} [data-p="site"] [data-m="-1"]`).isDisabled(), 'the first one has nowhere left to go', {});
    await hub.click(`${row} [data-p="date"] [data-m="-1"]`);
    await hub.click(`${row} [data-add]`);
    await hub.click('.pop [data-act="quality"]');
    await hub.click('.pop [data-act="time"]');
    expect((await chips()).join() === 'Date,Site,Length,Quality', 'the parts in their new order', { chips: await chips() });
    const example = await hub.locator(`${row} .nex b`).textContent();
    expect(/^\d{4}-\d\d-\d\d · x\.com · 1m12s · 1080p\.mp4$/.test(example), 'the example follows', { example });
    // With a name: Date after it. Name itself can't be taken out.
    expect((await hub.locator('[data-names="named"] [data-p="name"] .x').count()) === 0, 'Name stays in a named one', {});
    await hub.keyboard.press('Escape');
    await hub.click('[data-names="named"] [data-add]');
    await hub.click('.pop [data-act="date"]');
    await hub.close();
    await page.bringToFront();
    const day = FIRST.exec(name)[1];
    const second = `${day} · 127.0.0.1 · 20s · 720p`;
    await until(() => box().then((v) => v === second), { what: `the box to read ${second}` });

    // A recording of it, then a typed name.
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 3);
    await vid(page, () => document.querySelector('video').pause());
    const save = async () => {
      const before = await env.sw.evaluate(async () => Object.values((await chrome.storage.session.get('jobs')).jobs || {}).length);
      await press(dock, '#actions .btn.primary');
      return until(
        () => env.sw.evaluate(async (n) => { const jobs = Object.values((await chrome.storage.session.get('jobs')).jobs || {}).sort((a, b) => b.started - a.started); return jobs.length > n && jobs[0].phase === 'saved' && jobs[0].filename.split('/').pop(); }, before),
        { timeout: 60000, what: 'the recording saved' },
      );
    };
    const file2 = await save();
    expect(file2 === `${second} (partial).mp4` || file2 === `${second}.mp4`, 'the recording is saved under that name', { file2, second });
    expect(/^(Main player|Video 1)$/.test(await text(dock, '#cards .card-name')), 'a recording card keeps its short label too', { card: await text(dock, '#cards .card-name') });
    await dock.locator('#name').fill('Pasta');
    await sleep(900);
    const file3 = await save();
    expect(file3.startsWith(`Pasta · ${day}`), 'a typed name uses the list for named ones', { file3 });
    await press(dock, '#nameUndo');
    await until(() => box().then((v) => v === second), { what: 'the made name back' });

    // Two videos that show up in the same instant still differ by their time.
    await vid(page, () => {
      for (const id of ['x1', 'x2']) document.body.append(Object.assign(document.createElement('video'), { id, src: '/media/sync25.mp4', controls: true }));
      return 1;
    });
    const times = await until(
      () => dock.evaluate(() => { const l = (globalThis.__reddotDock.model?.list || []).filter((c) => c.v).map((c) => c.v.seen); return l.length === 3 && l; }),
      { timeout: 20000, what: 'three videos listed' },
    );
    expect(new Set(times).size === 3, 'no two videos share a time', { times });
    return { file1, file2, file3, example };
  },

  // A save that runs on after its video has left the page is still listed:
  // in the dock's Processing strip, in another tab's dock, and on the hub's
  // Active tab. A failed one stays until tried again or dismissed.
  async processing(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/stream.html?manifest=/slow/hls/master.m3u8`);
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /HLS 720p/, 20000);
    expect(await dock.evaluate(() => document.getElementById('proc').hidden), 'no strip while nothing runs', {});
    await press(dock, '#dcGo');
    await waitText(dock, '#procList .prow', /Downloading/);
    await vid(page, () => document.querySelector('video').remove());
    await until(async () => (await dock.locator('#cards .card').count()) === 0, { what: 'the card gone with its video' });
    const row = await waitText(dock, '#procList .prow', /Downloading/);
    expect(await dock.locator('#procList .prow').isVisible(), 'the copy is still listed', { row });
    // Folded, it is one line that says how far it is.
    await press(dock, '#procHead');
    const folded = await waitText(dock, '#procSum', /%|running/);
    await until(async () => (await dock.evaluate(() => document.getElementById('procBody').offsetHeight)) < 2, { what: 'the strip folded' });
    await press(dock, '#procHead');

    // Another tab's dock, and the hub. Its video is on a host of its own.
    let far = await serve();
    const hostDown = () => new Promise((r) => far.server.close(r));
    const other = await openPlayer(env, `/play.html?src=${encodeURIComponent(`http://127.0.0.1:${far.port}/media/sync25.mp4`)}`);
    const dock2 = await activate(env, other);
    const there = await waitText(dock2, '#procList .prow', /Downloading/);
    expect(/127\.0\.0\.1/.test(there), 'it says which site it is from', { there });
    const id = new URL(env.sw.url()).host;
    const hub = await env.ctx.newPage();
    await hub.goto(`chrome-extension://${id}/hub/hub.html#now`);
    const tab = (await hub.locator('.tab[data-tab="now"]').textContent()).trim();
    expect(/^Recordings/.test(tab), 'the tab is called Recordings', { tab });
    const down = await until(async () => { const t = await hub.locator('#downList .prow').first().textContent(); return /Downloading/.test(t) && t; }, { what: 'the copy under Downloading' });
    expect(!(await hub.locator('#secLive').isVisible()) && !(await hub.locator('#secBuild').isVisible()), 'empty sections are hidden', {});
    await hub.evaluate(() => (location.hash = 'hist'));
    await until(() => hub.locator('#saving').isVisible(), { what: 'the small strip on the other tabs' });
    await hub.evaluate(() => (location.hash = 'now'));
    await page.bringToFront();
    const saved = await waitText(dock, '#procList .prow', /✓ Saved/, 60000);

    // A copy that fails because its host is down. With the host back, Try
    // again saves it; one that failed again is dismissed with ✕.
    await other.bringToFront();
    await waitText(dock2, '#dcTitle', /Video file/, 20000);
    const port = far.port;
    await hostDown();
    await press(dock2, '#dcGo');
    const failed = dock2.locator('#procList .prow.failed');
    await until(async () => (await failed.count()) === 1, { timeout: 40000, what: 'the failed copy listed' });
    const why = await text(dock2, '#procList .prow.failed .pwhat');
    far = await serve(port);
    const since = Date.now();
    await pressLoc(dock2, failed.locator('.btn'), 'Try again');
    const { file: again } = await newDownload(env, since);
    expectWhole(again, 'sync25.mp4', 'trying again saves the whole file');
    await until(async () => (await failed.count()) === 0 && /✓ Saved/.test((await dock2.locator('#procList').textContent()) || ''), { what: 'the failed row gone, the new one saved' });
    await hostDown();
    await press(dock2, '#dcGo');
    await until(async () => (await failed.count()) === 1, { timeout: 40000, what: 'a second failed copy' });
    await pressLoc(dock2, failed.locator('.pdrop'), 'Dismiss');
    await until(async () => (await failed.count()) === 0, { what: 'the failed copy dismissed' });
    const left = await env.sw.evaluate(() => chrome.storage.session.get('jobs').then((r) => Object.values(r.jobs || {}).filter((j) => j.phase === 'error').length));
    expect(left === 0, 'it is gone for every tab', { left });
    return { row, folded, there, down, saved, why };
  },

  // A phone-sized screen (360 px wide, touch, a phone's user agent): the dock
  // fits inside it, and recording works.
  async phone(env) {
    const page = await env.ctx.newPage();
    await page.setViewportSize({ width: 360, height: 740 });
    const PHONE_UA = {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
      userAgentMetadata: { platform: 'Android', platformVersion: '14', architecture: '', model: 'Pixel 8', mobile: true },
    };
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp.send('Emulation.setUserAgentOverride', PHONE_UA);
    await page.goto(`${env.base}/play.html?src=sync20.mp4`);
    await until(() => vid(page, () => document.querySelector('video')?.readyState >= 2), { what: 'video data' });
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await sleep(800);
    const fit = await page.evaluate(() => ({ dock: document.querySelector('reddot-dock').getBoundingClientRect().width, screen: innerWidth }));
    expect(fit.dock <= fit.screen, 'the dock fits a phone-wide screen', fit);
    const panel = await dock.evaluate(() => ({ panel: document.querySelector('.win').getBoundingClientRect().width, frame: innerWidth }));
    expect(panel.panel <= panel.frame, 'the panel fits its frame', panel);
    // The dock (its own frame) tells a phone from a computer.
    const dcdp = await page.context().newCDPSession(dock);
    await dcdp.send('Emulation.setUserAgentOverride', PHONE_UA);
    const kind = await dock.evaluate(() => import(chrome.runtime.getURL('kit/platform.js')).then((m) => m.platform().kind));
    expect(kind === 'phone', 'a phone is told apart from a computer', { kind });
    const foot = await dock.locator('#version').textContent();
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 4);
    await vid(page, () => document.querySelector('video').pause());
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 4, tol: 0.8 });
    return { fit, panel, kind, foot, duration: a.duration };
  },

  // A browser with no download manager and no offscreen documents (some
  // phone builds): saving goes through a sink tab and a download link, and a
  // direct copy is fetched by the extension.
  async nodl(env) {
    await env.sw.evaluate(async () => {
      Object.assign(globalThis.__reddot.caps, { downloads: false, offscreen: false });
      await chrome.offscreen.closeDocument().catch(() => {});
    });
    // Downloads a page starts get a random name in this harness; the name the
    // page asked for is the download's suggested name.
    const asked = [];
    const watch = (p) => p.on('download', (d) => asked.push(d.suggestedFilename()));
    env.ctx.pages().forEach(watch);
    env.ctx.on('page', watch);
    try {
      const page = await openPlayer(env, '/play.html?src=sync25.mp4');
      const dock = await activate(env, page);
      await waitText(dock, '#statusText', /Ready/);
      await startRecording(dock);
      await vid(page, () => document.querySelector('video').play());
      await playTo(page, 4);
      await vid(page, () => document.querySelector('video').pause());
      let since = Date.now();
      await press(dock, '#actions .btn.primary');
      await waitText(dock, '#jobs', /Saved/, 60000);
      const rec = await newDownload(env, since);
      const sinkTab = env.ctx.pages().some((p) => /sink\/sink\.html\?tab=1/.test(p.url()));
      expect(sinkTab, 'the sink runs in a tab of its own', {});
      checkFile(analyze(rec.file), { duration: 4, tol: 0.8 });
      await waitText(dock, '#dcTitle', /Video file/, 20000);
      since = Date.now();
      await press(dock, '#dcGo');
      const copy = await newDownload(env, since);
      expectWhole(copy.file, 'sync25.mp4', 'the direct copy is the whole video');
      expect(asked.length >= 2 && asked.every((n) => /^Test clip/.test(n)), 'saved under the video\'s name', { asked });
      return { asked, copyBytes: copy.bytes, sinkTab };
    } finally {
      await env.sw.evaluate(() => Object.assign(globalThis.__reddot.caps, { downloads: true, offscreen: true }));
      for (const p of env.ctx.pages()) if (/sink\/sink\.html/.test(p.url())) await p.close().catch(() => {});
    }
  },

  async timeline(env) {
    const page = await openPlayer(env, '/play.html?src=sync30.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await waitText(dock, '#statusText', /REC/);
    await playTo(page, 5);
    await vid(page, () => {
      document.querySelector('video').currentTime = 12;
    });
    await playTo(page, 16);
    await vid(page, () => {
      document.querySelector('video').currentTime = 5;
    });
    await playTo(page, 12.6);
    await vid(page, () => document.querySelector('video').pause());
    const cov = await waitText(dock, '#covText', /of 0:30 recorded · 1 gap/);
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 16 });
    return { coverage: cov, duration: a.duration, sync: a.syncMedian };
  },

  // 2x capture, then auto-save the moment the bar fills.
  async speed(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await press(dock, '#speed button[data-rate="2"]');
    await until(() => vid(page, () => document.querySelector('video').playbackRate === 2), { what: '2x' });
    const since = Date.now();
    await vid(page, () => document.querySelector('video').play());
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    // At 2x the compositor skips frames (the dock says so); the copy keeps
    // its length, order and sync, with some frames held longer.
    checkFile(a, { duration: 20, lossy: true });
    const frames = a.streams.find((s) => s.type === 'video').frames;
    // Finished means deleted: nothing may be left behind in storage, even
    // chunks that were still in flight when the save completed. The one
    // exception (round B): frames 2x dropped make rough parts, and a finished
    // recording with rough parts is kept for an optional re-pass until Keep
    // as is lets it go.
    await sleep(2000);
    const countLeft = () => env.sw.evaluate(async () => {
      const db = await globalThis.__reddot.store.openDb();
      const count = (name) => new Promise((r) => { const q = db.transaction(name).objectStore(name).count(); q.onsuccess = () => r(q.result); });
      return { sessions: await count('sessions'), chunks: await count('chunks') };
    });
    let left = await countLeft();
    let rough = null;
    if (left.sessions || left.chunks) {
      const kept = (await sessionsOf(env))[0];
      rough = kept?.rough?.length ?? 0;
      expect(left.sessions === 1 && kept?.state === 'finished' && rough > 0, 'finished recording left data in storage', { left, state: kept?.state, rough });
      await env.sw.evaluate(async (id) => {
        const s = await globalThis.__reddot.store.getSession(id);
        if (s?.state === 'finished') await globalThis.__reddot.store.deleteSession(id);
      }, kept.id);
      left = await countLeft();
      expect(left.sessions === 0 && left.chunks === 0, 'Keep as is left data in storage', left);
    }
    return { duration: a.duration, sync: a.syncMedian, frames: `${frames}/600`, flashes: `${a.flashes}/20`, keptRough: rough };
  },

  // A real buffering stall (Media Source starved mid-play): recording pauses,
  // marks the stall, resumes, and the file has no frozen stretch.
  async stall(env) {
    const page = await env.ctx.newPage();
    page.on('dialog', (d) => d.accept().catch(() => {}));
    await page.goto(`${env.base}/mse.html`);
    await until(() => vid(page, () => window.mseReady === true), { what: 'MSE ready' });
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await press(dock, '#howSwitch'); // this one is about filming; catchstall does the other
    await waitText(dock, '#statusSub', /Will record the picture/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await waitText(dock, '#statusText', /buffering/, 30000);
    const stallMarks = await dock.locator('#bar .seg-stall').count();
    await sleep(2500);
    const since = Date.now();
    await vid(page, () => window.releaseRest());
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 24 });
    expect(stallMarks >= 1, 'stall marker missing on the coverage bar', { stallMarks });
    return { duration: a.duration, sync: a.syncMedian, stallMarks };
  },

  // An "ad" hijacks the tab to another site; going back resumes the same
  // recording by itself and the file holds both halves.
  async redirect(env) {
    const page = await openPlayer(env, '/play.html?src=sync25.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 6);
    await page.goto(`${env.alt}/ad.html`);
    await sleep(1500);
    await page.goBack();
    const dock2 = await dockOf(page, 20000);
    await waitText(dock2, '#statusText', /Paused|REC/, 20000);
    await vid(page, () => {
      const v = document.querySelector('video');
      v.currentTime = 6;
      return v.play();
    });
    await playTo(page, 12);
    await vid(page, () => document.querySelector('video').pause());
    const cov = await waitText(dock2, '#covText', /0:1[12] of 0:25 recorded · 1 gap/);
    const since = Date.now();
    await press(dock2, '#actions .btn.primary');
    await waitText(dock2, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 12 });
    return { coverage: cov, duration: a.duration, sync: a.syncMedian };
  },

  // The tab is closed outright and the video reopened in a new tab: the
  // recording is remembered and continues there.
  async newtab(env) {
    const page = await openPlayer(env, '/play.html?src=sync25.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 5);
    await page.close({ runBeforeUnload: false });
    await sleep(1000);
    const page2 = await openPlayer(env, '/play.html?src=sync25.mp4');
    const dock2 = await dockOf(page2, 20000);
    await waitText(dock2, '#statusText', /Paused|REC/, 20000);
    await vid(page2, () => {
      const v = document.querySelector('video');
      v.currentTime = 5;
      return v.play();
    });
    await playTo(page2, 10);
    await vid(page2, () => document.querySelector('video').pause());
    const cov = await waitText(dock2, '#covText', /0:(09|10) of 0:25 recorded · 1 gap/);
    const since = Date.now();
    await press(dock2, '#actions .btn.primary');
    await waitText(dock2, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 10 });
    return { coverage: cov, duration: a.duration, sync: a.syncMedian };
  },

  // A mid-roll ad swapped into the same <video> (the YouTube way): the ad is
  // not recorded, and the main video carries on in the same recording.
  async nostorage(env) {
    // The recording storage fails, or never answers (a profile after an
    // extension reload, 2026-12-18): Record says so and works again after.
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    const fault = (kind) =>
      env.sw.evaluate((k) => {
        const P = IDBDatabase.prototype;
        P.realTransaction ||= P.transaction;
        const dead = { result: null };
        if (k === 'none') P.transaction = P.realTransaction;
        else if (k === 'fails') P.transaction = () => { throw new Error('Internal error.'); };
        else P.transaction = () => ({ objectStore: () => ({ get: () => dead, getAll: () => dead, put: () => dead }) });
      }, kind);
    const said = {};
    for (const kind of ['silent', 'fails']) {
      await fault(kind);
      await press(dock, '#actions .btn.rec');
      const t0 = Date.now();
      await sleep(1500); // the last round's message is taken down by the press
      await waitText(dock, '#error', /can’t reach its recording storage/, 15000);
      said[kind] = Date.now() - t0;
      await fault('none');
      await until(async () => !(await sessionsOf(env)).length, { what: 'no recording left by a failed press' });
      await sleep(500);
    }
    await startRecording(dock);
    return { saidAfterMs: said };
  },

  async outsize(env) {
    // The hub's default output size is what the dock starts with, and what
    // the file comes out at.
    await env.sw.evaluate(async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, rec: { ...(settings.rec || {}), size: '480' } } });
    });
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 4);
    await vid(page, () => document.querySelector('video').pause());
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const v = probe(file).streams.find((x) => x.type === 'video');
    expect(v.height === 480, 'the file has the default size from the hub', { v });
    return { size: `${v.width}x${v.height}` };
  },

  // ---- catching: the site's own pieces kept instead of the picture filmed

  async catch(env) {
    // Record pressed 5 s in: what had loaded before counts too. Max loads the
    // rest, the file saves itself, and the player is back where it was, paused.
    const page = await openPlayer(env, '/player.html?set=mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusSub', /Will catch the site’s own video/);
    await playTo(page, 5);
    const since = Date.now();
    const from = await vid(page, () => document.querySelector('video').currentTime);
    await startCatching(dock);
    const early = await text(dock, '#covText');
    const t0 = Date.now();
    await pressMax(dock);
    const { file } = await newDownload(env, since);
    const took = (Date.now() - t0) / 1000;
    const a = analyze(file);
    checkFile(a, { duration: 40 });
    const back = await vid(page, () => { const v = document.querySelector('video'); return { t: v.currentTime, muted: v.muted, paused: v.paused }; });
    const p = probe(file).streams.find((x) => x.type === 'video');
    // Where Max was pressed, paused, sound back: nothing starts playing by itself.
    // (It was playing then, so the spot is a moment on from where Record was.)
    const pressedAt = from + (t0 - since) / 1000;
    expect(Math.abs(back.t - pressedAt) < 1.5 && !back.muted && back.paused, 'the player is given back where it was, paused', { ...back, from, pressedAt });
    expect(took < 25, 'faster than playing it', { took });
    return { early, took, duration: a.duration, sync: a.syncMedian, video: `${p.codec} ${p.width}x${p.height}`, back: back.t };
  },

  // A gap behind the video, and the video played to its end: the catch is not
  // done, and Max goes back for the gap, then leaves the video at the end, paused.
  async catchback(env) {
    const page = await openPlayer(env, '/player.html?set=mp4');
    const dock = await activate(env, page);
    const since = Date.now();
    await startCatching(dock);
    await vid(page, () => {
      const v = document.querySelector('video');
      v.currentTime = 30;
      return v.play();
    });
    await playTo(page, 39.5, 30000); // this player never ends its stream: it stops at its last frame
    const before = await text(dock, '#covText');
    expect(/gap/.test(before) && !/complete/.test(before), 'reaching the end does not finish the catch', { before });
    await pressMax(dock);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 40 });
    await until(() => dock.evaluate(() => !document.querySelector('#speed [data-rate="max"]').classList.contains('on')), { timeout: 10000, what: 'Max to end' });
    const back = await vid(page, () => { const v = document.querySelector('video'); return { t: v.currentTime, muted: v.muted, paused: v.paused }; });
    expect(back.t > 38 && back.paused && !back.muted, 'back at the end, paused', back);
    return { before, duration: a.duration, back: back.t };
  },

  // The card's bar moves the page's video: a click, the Controls steps, Go to,
  // play and pause. Scrubbing never presses play. Pace's (i) says what Auto does.
  async seekbar(env) {
    const page = await openPlayer(env, '/player.html?set=mp4');
    const dock = await activate(env, page);
    await startCatching(dock);
    const at = () => vid(page, () => { const v = document.querySelector('video'); return { t: v.currentTime, paused: v.paused }; });
    const near = (t, what) => until(async () => { const v = await at(); return Math.abs(v.t - t) < 1 ? v : null; }, { timeout: 8000, what });
    await vid(page, () => document.querySelector('video').pause());
    const bar = await dock.locator('#bar').boundingBox();
    await dock.locator('#bar').click({ position: { x: bar.width * 0.75, y: bar.height / 2 } });
    const clicked = await near(30, 'the video at 0:30 after a click on the bar');
    expect(clicked.paused, 'a click on the bar does not press play', clicked);
    await press(dock, '#ctlBtn');
    await dock.locator('#seekctl').waitFor({ state: 'visible' });
    await press(dock, '#seekctl [data-step="5"]');
    await near(35, '5 s on');
    await press(dock, '#seekctl [data-step="-10"]');
    await near(25, '10 s back');
    await dock.locator('#goto').fill('0:12');
    await dock.locator('#goto').press('Enter');
    await near(12, 'Go to 0:12');
    await dock.locator('#goto').fill('9:99');
    await dock.locator('#goto').press('Enter');
    const bad = await dock.locator('#goto').evaluate((b) => b.classList.contains('bad'));
    expect(bad && Math.abs((await at()).t - 12) < 1, 'a time past the end is refused', { bad });
    await dock.locator('#goto').press('Escape');
    await press(dock, '#playBtn');
    await until(async () => !(await at()).paused, { timeout: 5000, what: 'play' });
    await until(() => dock.evaluate(() => document.getElementById('playBtn').classList.contains('playing')), { timeout: 5000, what: 'the button to show pause' });
    await press(dock, '#playBtn');
    await until(async () => (await at()).paused, { timeout: 5000, what: 'pause' });
    await press(dock, '#paceInfo');
    const note = await text(dock, '#paceNote');
    expect(/Auto:/.test(note) && /keeps its sound/.test(note), 'Pace’s (i) says what Auto does', { note });
    const label = await text(dock, '#speed [data-rate="max"]');
    expect(label === 'Auto', 'the button reads Auto', { label });
    return { clicked: clicked.t, note: note.slice(0, 60) };
  },

  async seekready(env) {
    // Before Record the card has the bar too, plain, and it moves the video;
    // Settings > Dock > Playback controls on cards takes it all away.
    const page = await openPlayer(env, '/player.html?set=mp4');
    const dock = await activate(env, page);
    await dock.locator('#coverage').waitFor({ state: 'visible', timeout: 10000 });
    const says = await text(dock, '#covText');
    expect(/Not recorded yet/.test(says), 'the bar says nothing is recorded', { says });
    const at = () => vid(page, () => { const v = document.querySelector('video'); return { t: v.currentTime, paused: v.paused }; });
    const near = (t, what) => until(async () => { const v = await at(); return Math.abs(v.t - t) < 1 ? v : null; }, { timeout: 8000, what });
    await vid(page, () => document.querySelector('video').pause());
    const bar = await dock.locator('#bar').boundingBox();
    await dock.locator('#bar').click({ position: { x: bar.width * 0.5, y: bar.height / 2 } });
    const clicked = await near(20, 'the video at 0:20 after a click on the bar before Record');
    expect(clicked.paused, 'a click on the bar does not press play', clicked);
    await press(dock, '#ctlBtn');
    await dock.locator('#seekctl').waitFor({ state: 'visible' });
    await press(dock, '#seekctl [data-step="5"]');
    await near(25, '5 s on before Record');
    const line = await dock.locator('#seekPh').evaluate((p) => { const r = p.getBoundingClientRect(); return { w: r.width, h: r.height }; });
    expect(line.w <= 3 && line.h >= 10, 'the playhead is a thin line, not a knob', line);
    await env.sw.evaluate(async () => {
      const { settings = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, dock: { ...(settings.dock || {}), seek: false } } });
    });
    await dock.locator('#coverage').waitFor({ state: 'hidden', timeout: 5000 });
    await startCatching(dock);
    await dock.locator('#coverage').waitFor({ state: 'visible', timeout: 10000 });
    const off = await dock.evaluate(() => ({ seek: document.getElementById('trimwrap').classList.contains('seek'), ctl: !document.getElementById('ctlBtn').hidden }));
    expect(!off.seek && !off.ctl, 'switched off: the recording bar does not seek and Controls is gone', off);
    return { says, clicked: clicked.t, line };
  },

  async nowrite(env) {
    // No room left for the pieces: the catch stops and the card says why,
    // never a card that counts pieces that were thrown away.
    await env.sw.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'chunks') throw new DOMException('No room', 'QuotaExceededError');
        return put.call(this, value, key);
      };
    });
    const page = await openPlayer(env, '/player.html?set=mp4');
    const dock = await activate(env, page);
    await startCatching(dock);
    await dock.locator('#error').waitFor({ state: 'visible', timeout: 15000 });
    const says = await text(dock, '#error');
    expect(/no room left/i.test(says), 'the card says there is no room', { says });
    const status = await text(dock, '#statusText');
    expect(!/Catching/.test(status), 'the catch has stopped', { status });
    return { says: says.slice(0, 50), status };
  },

  async catchstall(env) {
    // The player runs dry half-way: the dock says so, and nothing is missing
    // once the rest comes.
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/mse.html`);
    await until(() => vid(page, () => window.mseReady === true), { what: 'MSE ready' });
    const dock = await activate(env, page);
    await startCatching(dock);
    await vid(page, () => document.querySelector('video').play());
    await waitText(dock, '#statusText', /buffering/, 30000);
    const since = Date.now();
    await vid(page, () => window.releaseRest());
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 24 });
    return { duration: a.duration, flashes: a.flashes, sync: a.syncMedian };
  },

  async catchwebm(env) {
    const page = await openPlayer(env, '/player.html?set=webm');
    const dock = await activate(env, page);
    const since = Date.now();
    await startCatching(dock);
    await pressMax(dock);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 40, codec: 'vp9' });
    const codecs = probe(file).streams.map((x) => x.codec).sort().join('+');
    expect(codecs === 'opus+vp9', 'kept as the site sent it', { codecs });
    return { duration: a.duration, sync: a.syncMedian, codecs };
  },

  async catchquality(env) {
    // The player goes from 360p to 720p on the way: one good file at 720p.
    const page = await openPlayer(env, '/player.html?set=mp4&level=1');
    const dock = await activate(env, page);
    const since = Date.now();
    await startCatching(dock);
    await playTo(page, 3);
    await vid(page, () => (window.level = 0));
    await pressMax(dock);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 40 });
    const v = probe(file).streams.find((x) => x.type === 'video');
    expect(v.width === 1280 && v.height === 720, 'the best size that came', v);
    return { duration: a.duration, sync: a.syncMedian, video: `${v.codec} ${v.width}x${v.height}` };
  },

  async catchmid(env) {
    // Parts cut in the middle of a group of frames (TikTok): none is lost
    // where they meet, and nothing is asked for twice.
    const page = await openPlayer(env, '/player.html?set=mid');
    const dock = await activate(env, page);
    const since = Date.now();
    await startCatching(dock);
    await pressMax(dock);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 40 });
    const frames = probe(file).streams.find((x) => x.type === 'video').frames;
    expect(frames >= 1198, 'every frame is there', { frames });
    return { duration: a.duration, frames, sync: a.syncMedian };
  },

  async catchagain(env) {
    // A stretch that was missed is taken out of the player and sent again.
    const page = await openPlayer(env, '/player.html?set=mp4&hide=3');
    const dock = await activate(env, page);
    const since = Date.now();
    await startCatching(dock);
    await pressMax(dock);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 40 });
    return { duration: a.duration, sync: a.syncMedian };
  },

  async catchbusy(env) {
    // A busy computer: the player has loaded 24 s, RedDot has read little of
    // it yet, and Max must not take that for a gap. Emptied for nothing, this
    // player (it never sends anything twice) would not load the rest either.
    const page = await openPlayer(env, '/player.html?set=mid&once=1');
    await playTo(page, 12);
    const dock = await activate(env, page);
    const since = Date.now();
    // Throttling the CPU would slow the player as much; only the reading is held up.
    await env.sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: '*://*/player.html*' });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async () => {
          const { Catcher } = await import(chrome.runtime.getURL('content/catcher.js'));
          const { read } = Catcher.prototype;
          Catcher.prototype.read = async function (m) {
            if (m.op === 'piece') await new Promise((r) => setTimeout(r, 60));
            return read.call(this, m);
          };
        },
      });
    });
    await startCatching(dock);
    await pressMax(dock);
    const { file } = await newDownload(env, since, 90000);
    const a = analyze(file);
    checkFile(a, { duration: 40 });
    return { duration: a.duration, sync: a.syncMedian };
  },

  async catchrefused(env) {
    // The same with a player that never sends anything twice: the rest is
    // caught, the dock says what to do, and the video does not hang there.
    const page = await openPlayer(env, '/player.html?set=mp4&hide=3&once=1');
    const dock = await activate(env, page);
    await startCatching(dock);
    await pressMax(dock);
    await waitText(dock, '#statusSub', /won’t send a skipped part twice/, 40000);
    await waitText(dock, '#covText', /0:3[56] of 0:40/, 20000);
    const says = await text(dock, '#covText');
    await until(() => dock.evaluate(() => !document.querySelector('#speed [data-rate="max"]').classList.contains('on')), { timeout: 10000, what: 'Max to end' });
    // It says why it stopped, and Auto waits for a reload instead of flipping back.
    const told = await until(() => dock.evaluate(() => {
      const auto = document.querySelector('#speed [data-rate="max"]');
      const link = document.getElementById('howSwitch');
      return auto.disabled && !link.hidden && link.textContent === 'Reload page' && /Auto stopped/.test(document.querySelector('#toast span').textContent) ? { title: auto.title } : null;
    }), { timeout: 10000, what: 'Auto greyed, a Reload page link and a note' });
    return { says, gap: await text(dock, '#gaps'), autoTitle: told.title };
  },

  async catchswitch(env) {
    // Catching is offered; the link makes it a normal recording, the choice
    // is kept after a reload, and each way keeps its own unfinished one.
    const page = await openPlayer(env, '/player.html?set=mp4');
    let dock = await activate(env, page);
    await waitText(dock, '#statusSub', /Will catch/);
    await press(dock, '#howSwitch');
    await waitText(dock, '#statusSub', /Will record the picture/);
    await press(dock, '#actions .btn.rec');
    await waitText(dock, '#statusText', /^REC/, 15000);
    const sub = await text(dock, '#statusSub');
    expect(!/can’t be caught|no quality loss/.test(sub), 'nothing untrue about it', { sub });
    const [s] = await sessionsOf(env);
    expect(s.method === 'rec', 'it is filmed', s);
    await playTo(page, 6);
    await press(dock, '#actions .btn:not(.primary)');
    await waitText(dock, '#actions', /Continue recording/, 15000);
    await press(dock, '#howSwitch');
    await waitText(dock, '#statusSub', /Will catch/);
    await until(async () => /^Catch video$/.test((await text(dock, '#actions')).trim()), { timeout: 8000, what: 'a fresh Catch video button' });
    const look = await dock.evaluate(() => { const b = document.querySelector('#actions .btn.rec'); return { catch: b.classList.contains('catch'), swap: b.classList.contains('swap'), bg: getComputedStyle(b).backgroundColor }; });
    expect(look.catch && look.swap, 'the button changes its look, with a swap', look);
    await startCatching(dock);
    const methods = (await sessionsOf(env)).map((x) => x.method).sort();
    expect(methods.join() === 'catch,rec', 'both are kept apart', { methods });
    return { sub, methods };
  },

  async catchpart(env) {
    // Skipping ahead leaves a gap; Go fill catches it; a part saved by Trim's
    // range comes out of what was caught.
    const page = await openPlayer(env, '/player.html?set=mp4&goal=5');
    const dock = await activate(env, page);
    await startCatching(dock);
    await vid(page, () => (document.querySelector('video').currentTime = 28));
    await waitText(dock, '#covText', /· 1 gap|2 gaps/, 20000);
    await playTo(page, 30);
    const holes = await text(dock, '#gaps');
    const [{ id }] = await sessionsOf(env);
    const since = Date.now();
    await dock.evaluate((sessionId) => chrome.runtime.sendMessage({ to: 'sw', op: 'save', sessionId, range: { from: 2, to: 7 } }), id);
    const part = analyze((await newDownload(env, since)).file);
    checkFile(part, { duration: 5 });
    await press(dock, '#gaps li button');
    await waitText(dock, '#covText', /0:3\d of 0:40|0:40 of 0:40/, 40000);
    return { holes, part: part.duration, after: await text(dock, '#covText') };
  },

  async catchad(env) {
    // Record pressed during an ad: it moves over to the video by itself. A
    // second ad in the middle stays out of the file.
    const page = await openPlayer(env, '/player.html?set=mp4&first=ad');
    const dock = await activate(env, page);
    const since = Date.now();
    await startCatching(dock);
    await playTo(page, 3);
    await vid(page, () => void window.play('mp4'));
    await until(async () => (await sessionsOf(env)).some((x) => x.duration > 30 && x.recorded > 5), { timeout: 20000, what: 'the recording moved to the video' });
    const kept = (await sessionsOf(env)).length;
    await playTo(page, 4);
    await vid(page, () => void window.play('ad'));
    await waitText(dock, '#statusText', /different clip/, 10000);
    await playTo(page, 3);
    await vid(page, () => void window.play('mp4'));
    await playTo(page, 2);
    await pressMax(dock);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 40 });
    expect(kept === 1, 'nothing of the ad is kept', { kept });
    return { duration: a.duration, sync: a.syncMedian };
  },

  async asleep(env) {
    // In a tab nobody is looking at the dock holds its animations; back in
    // front it goes on at once. The recording is not touched.
    const page = await openPlayer(env, '/play.html?src=sync30.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 2);
    const state = () => dock.evaluate(() => ({ asleep: document.documentElement.classList.contains('asleep'), running: document.getAnimations().filter((x) => x.playState === 'running').length }));
    const front = await state();
    const other = await env.ctx.newPage();
    await other.goto(`${env.base}/play.html?src=sync20.mp4`);
    await until(async () => (await state()).asleep, { timeout: 10000, what: 'the dock to rest' });
    const away = await state();
    const t0 = await vid(page, () => document.querySelector('video').currentTime);
    await sleep(3000);
    await page.bringToFront();
    await until(async () => !(await state()).asleep, { timeout: 10000, what: 'the dock to wake' });
    expect(away.running === 0, 'nothing moves in a tab out of sight', { front, away });
    // Whether a hidden tab draws at all is background.mjs's business (this
    // harness is never granted the capture); here it only has to go on.
    const back = await vid(page, () => document.querySelector('video').currentTime);
    const s = await until(async () => (await sessionsOf(env)).find((x) => x.attached && x.recorded > t0 + 2), { timeout: 10000, what: 'the recording to go on' });
    return { front, away, t0, back, recorded: s.recorded };
  },

  async adfirst(env) {
    // The same with a plain file, which is filmed.
    const page = await openPlayer(env, '/play.html?src=half20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 2);
    await startRecording(dock);
    await playTo(page, 5);
    await vid(page, () => {
      const v = document.querySelector('video');
      v.src = '/media/sync30.mp4';
      return v.play();
    });
    await until(async () => (await sessionsOf(env)).some((x) => x.duration > 29 && x.recorded > 3), { timeout: 20000, what: 'the recording moved to the video' });
    const list = (await sessionsOf(env)).map((x) => x.duration);
    expect(list.length === 1, 'the ad’s recording is gone', { list });
    return { list };
  },

  async catchnot(env) {
    // Pieces placed by the browser cannot be read with their times: filmed.
    const page = await openPlayer(env, '/player.html?set=mp4&place=1');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await waitText(dock, '#statusSub', /this site can’t be caught/, 15000);
    const [s] = await sessionsOf(env);
    expect(s.method === 'rec', 'filmed instead', s);
    return { says: await text(dock, '#statusSub') };
  },

  async inlinead(env) {
    const page = await openPlayer(env, '/play.html?src=sync30.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 6);
    const swap = (src, at) =>
      vid(
        page,
        ([s, x]) =>
          new Promise((resolve) => {
            const v = document.querySelector('video');
            v.addEventListener('loadedmetadata', () => {
              v.currentTime = x;
              v.play().then(resolve, resolve);
            }, { once: true });
            v.src = `/media/${s}`;
          }),
        [src, at],
      );
    await swap('sync20.mp4', 10); // the "ad": a different clip, mid-way in
    await playTo(page, 13);
    const during = await text(dock, '#statusText');
    await swap('sync30.mp4', 6);
    await playTo(page, 12);
    await vid(page, () => document.querySelector('video').pause());
    const cov = await waitText(dock, '#covText', /0:1[12] of 0:30 recorded · 1 gap/);
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 12 });
    expect(!/REC/.test(during), `recorded during the ad (status "${during}")`, {});
    return { coverage: cov, duringAd: during, duration: a.duration, sync: a.syncMedian };
  },

  // The dock's own controls: go-fill jumps to a hole, minimise to the pill
  // and back, the strip on the player, and hiding the dock leaves the
  // recording running.
  async dock(env) {
    const page = await openPlayer(env, '/play.html?src=sync30.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 4);
    await vid(page, () => {
      document.querySelector('video').currentTime = 10;
    });
    await playTo(page, 13);
    await waitText(dock, '#gaps', /go fill/i);
    const strip = await page.evaluate(() => {
      const s = document.querySelector('reddot-strip');
      return s ? s.getBoundingClientRect().height : 0;
    });
    expect(strip > 0, 'coverage strip is not on the player', { strip });

    await press(dock, '#gaps button');
    await until(() => vid(page, () => { const v = document.querySelector('video'); return !v.paused && v.currentTime >= 4 && v.currentTime < 5.5; }), { what: 'go fill to land at the hole' });

    const width = () => page.evaluate(() => document.querySelector('reddot-dock').getBoundingClientRect().width);
    const open = await width();
    const presses = [];
    presses.push(await pressUntil(dock, '#minBtn', async () => (await width()) < open * 0.75 && (await dock.evaluate(() => document.documentElement.classList.contains('minimised'))), 'minimised dock'));
    const tab = await waitText(dock, '#pWhat', /REC/);
    presses.push(await pressUntil(dock, '#pillOpen', async () => (await width()) >= open - 1, 'restored dock'));

    const secs = (s) => {
      const m = /(\d+):(\d+) of/.exec(s);
      return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
    };
    const before = secs(await text(dock, '#covText'));
    const hidden = () => page.evaluate(() => !document.querySelector('reddot-dock') || document.querySelector('reddot-dock').getBoundingClientRect().width === 0);
    presses.push(await pressUntil(dock, '#close', hidden, 'hidden dock'));
    await sleep(3000);
    const dock2 = await activate(env, page);
    await waitText(dock2, '#statusText', /REC/);
    const cov = await text(dock2, '#covText');
    expect(secs(cov) >= before + 2, 'recording did not keep going while the dock was hidden', { before, cov });
    return { strip, tab, coverage: `${before}s -> ${cov}`, presses: presses.join('/') };
  },

  // The floating window (round B): it follows the pointer exactly, at 100%
  // and under page zoom (his "never too small": the same size on screen at
  // any zoom), a double click puts it back, the pill moves by exactly the drag.
  // His report: clicking the pill and the dock clicked the page's ads. Four
  // ways an ad gets a click meant for the dock (site/ads.html), each with
  // the minimise button, the pill, then the open dock.
  async ads(env) {
    const out = {};
    for (const kind of ['cover', 'layer', 'modal', 'blur']) {
      const page = await openPlayer(env, `/ads.html?kind=${kind}`);
      const dock = await activate(env, page);
      await waitText(dock, '#statusText', /Ready/);
      await sleep(3000); // whatever the ad does, it has done it
      const width = () => page.evaluate(() => document.querySelector('reddot-dock')?.getBoundingClientRect().width || 0);
      const got = () => page.evaluate(() => ({ hits: window.hits, popups: window.popups }));
      const open = await width();
      const mid = async (sel) => {
        await settle(dock);
        const b = await dock.locator(sel).boundingBox();
        return [b.x + b.width / 2, b.y + b.height / 2];
      };
      const why = async (what) => ({ kind, what, ...(await got()), width: await width(), open });
      await page.mouse.click(...(await mid('#minBtn')));
      await until(async () => (await width()) < open / 2, { timeout: 4000, what: `the pill (${kind})` }).catch(async () => expect(false, 'minimise is pressed, not the ad', await why('minimise')));
      await sleep(900);
      await page.mouse.click(...(await mid('#pWhat')));
      await until(async () => (await width()) >= open - 1, { timeout: 4000, what: `the dock (${kind})` }).catch(async () => expect(false, 'the pill is pressed, not the ad', await why('pill')));
      await sleep(900);
      await page.mouse.click(...(await mid('#statusText')));
      await sleep(400);
      const end = await got();
      expect(end.hits.length === 0 && end.popups === 0, 'no ad got a click', await why('end'));
      if (kind === 'modal') {
        await page.evaluate(() => window.closeAd());
        await sleep(1500);
        expect((await width()) >= open - 1, 'the dock is still there when the ad closes', await why('closed'));
      }
      // The page still gets the clicks that are its own.
      if (kind === 'blur') {
        await page.mouse.click(300, 700);
        expect((await got()).hits.length === 1, 'the rest of the page still works', await why('page'));
      }
      out[kind] = 'clean';
      await page.close();
    }
    return out;
  },

  async window(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    const rect = () => page.evaluate(() => { const r = document.querySelector('reddot-dock').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
    const setZoom = (z) => env.sw.evaluate(async (zz) => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); await chrome.tabs.setZoom(t.id, zz); }, z);
    const barAt = async () => { await settle(dock); const b = await dock.locator('#wbar .title').boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const drag = async (p, dx, dy) => {
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      // About one move per frame, like a hand: back-to-back moves outran the frame.
      for (let i = 1; i <= 10; i++) {
        await page.mouse.move(p.x + (dx * i) / 10, p.y + (dy * i) / 10);
        await sleep(16);
      }
      await page.mouse.up();
      await sleep(600);
    };
    const out = {};
    let w1 = null;
    for (const zoom of [1, 1.25]) {
      await setZoom(zoom);
      await sleep(900);
      const p = await barAt();
      await page.mouse.dblclick(p.x, p.y);
      await sleep(700);
      const a = await rect();
      if (w1 == null) w1 = a.w;
      else expect(Math.abs(a.w * zoom - w1) <= 4, 'the dock keeps its size on screen under page zoom', { w1, w: a.w, zoom });
      await drag(await barAt(), -200, 0);
      const b = await rect();
      expect(Math.abs(b.x - a.x + 200) <= 3 && Math.abs(b.y - a.y) <= 3, `the window follows the pointer at ${zoom * 100}%`, { a, b });
      const p2 = await barAt();
      await page.mouse.dblclick(p2.x, p2.y);
      const back = await until(async () => { const c = await rect(); return Math.abs(c.x - a.x) <= 2 && c; }, { what: 'double click puts it back' });
      out[zoom] = { a, b, back };
    }
    await setZoom(1);
    await sleep(700);
    const open = (await rect()).w;
    await pressUntil(dock, '#minBtn', async () => (await rect()).w < open / 2, 'the pill');
    // The pill grows in (motion): measure it once it holds still.
    let prevR = null;
    const pa = await until(async () => {
      const r = await rect();
      const same = prevR && r.h > 0 && JSON.stringify(r) === JSON.stringify(prevR);
      prevR = r;
      if (!same) await sleep(150);
      return same && r;
    }, { what: 'the pill settled' });
    await settle(dock);
    const pb = await dock.locator('#pWhat').boundingBox();
    await drag({ x: pb.x + pb.width / 2, y: pb.y + pb.height / 2 }, -150, 80);
    const pc = await rect();
    const inside = await dock.evaluate(() => {
      const r = document.getElementById('pill').getBoundingClientRect();
      const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { pill: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)], view: [innerWidth, innerHeight], at: at && (at.id || at.className) };
    });
    expect(Math.abs(pc.x - pa.x + 150) <= 3 && Math.abs(pc.y - pa.y - 80) <= 3, 'the pill moves by exactly the drag', { pa, pc, pb, inside });
    await pressUntil(dock, '#pillOpen', async () => (await rect()).w >= open - 1, 'restored from the pill');
    return { widthAt100: w1, at125: out[1.25].a.w, pill: `${pa.x},${pa.y} -> ${pc.x},${pc.y}` };
  },

  // Trim (round B): a part of a recording saved on its own, named with its
  // times; the selection stays for the next part.
  async trim(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 12);
    await vid(page, () => document.querySelector('video').pause());
    await press(dock, '#trimBtn');
    await until(() => dock.evaluate(() => !document.getElementById('trimctl').hidden), { what: 'trim controls' });
    for (const [sel, v] of [['#tinS', '0:03'], ['#tinE', '0:08']]) {
      await dock.locator(sel).fill(v);
      await dock.locator(sel).press('Enter');
    }
    await waitText(dock, '#tsave', /\(0\.03 → 0\.08\)/).catch(async (e) => {
      const vals = await dock.evaluate(() => ['tinS', 'tinE'].map((id) => document.getElementById(id).value).join(' / '));
      throw new Error(`${e.message}; boxes read ${vals}`);
    });
    const since = Date.now();
    // While Trim is open the primary action is Save part (#tsave is its caption).
    await waitText(dock, '#actions .btn.primary', /Save part/);
    await press(dock, '#actions .btn.primary');
    const { file } = await newDownload(env, since).catch(async (e) => {
      const jobs = await env.sw.evaluate(() => globalThis.__reddot.listJobs()).catch((x) => x.message);
      throw new Error(`${e.message}; dock jobs: "${await text(dock, '#jobs').catch(() => '?')}"; worker jobs: ${JSON.stringify(jobs).slice(0, 600)}`);
    });
    const asked = await askedName(env);
    expect(/\(0\.03 → 0\.08\)\.mp4$/.test(asked || ''), 'the part is named with its times', { asked });
    const a = analyze(file);
    expect(a.duration >= 4.5 && a.duration <= 7.4, `part length ${a.duration} (5 s, opening up to 2 s early on a key frame)`, a);
    const chips = await waitText(dock, '#parts', /0:03 → 0:08/);
    const still = await dock.evaluate(() => [document.getElementById('tinS').value, document.getElementById('tinE').value].join('-'));
    expect(still === '0:03-0:08', 'the selection stays for the next part', { still });
    // Set to now reads where the video is when pressed (it once took the
    // end of the recording, making start and end equal).
    await vid(page, () => { document.querySelector('video').currentTime = 5.2; });
    await sleep(300);
    await pressLoc(dock, dock.locator('#tinS ~ .tnow, .trow:has(#tinS) .tnow').first(), 'Start: Set to now');
    const nowS = await until(() => dock.evaluate(() => document.getElementById('tinS').value !== '0:03' && document.getElementById('tinS').value), { what: 'start set to now' });
    expect(nowS === '0:05', 'Set to now took the video time', { nowS });
    return { asked, duration: a.duration, chips, nowS };
  },

  // Hover mode (round B): a playing preview under the pointer is caught into
  // the dock, the sight locks on it, it records as it plays, and it keeps
  // playing after the pointer leaves.
  async hover(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/multi.html`);
    await until(() => vid(page, () => document.querySelector('#a').readyState >= 2), { what: 'player A loaded' });
    const dock = await activate(env, page);
    await waitText(dock, '#listTitle', /Playbacks/);
    await env.sw.evaluate(async () => {
      const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await globalThis.__reddot.setHover(t.id, true);
    });
    await until(() => dock.evaluate(() => !document.getElementById('hoverbar').hidden), { what: 'hover bar shown' });
    await vid(page, () => document.querySelector('#a').play());
    const a = await page.evaluate(() => { const r = document.querySelector('#a').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, l: Math.round(r.left), w: Math.round(r.width) }; });
    await page.mouse.move(a.x - 12, a.y);
    await page.mouse.move(a.x, a.y);
    await until(async () => (await dock.locator('#caught > *').count()) >= 1, { what: 'the preview caught into the dock' });
    const box = await until(() => page.evaluate(() => document.querySelector('reddot-outline')?.dataset.box || null), { what: 'the sight on the preview' });
    const [l, , w] = box.split(',').map(Number);
    expect(Math.abs(l - a.l) < 6 && Math.abs(w - a.w) < 8, 'the sight is on the caught video', { box, a });
    const rec = await until(async () => (await sessionsOf(env)).find((s) => s.attached && s.state === 'recording'), { what: 'the caught preview recording' });
    await page.mouse.move(4, 4);
    await sleep(1500);
    const playing = await vid(page, () => !document.querySelector('#a').paused);
    expect(playing, 'a held preview keeps playing after the pointer leaves', {});
    return { box, recording: rec.name || rec.title };
  },

  // The hub page: a save is in History, a recording whose tab closed is in
  // Unfinished, and the Settings controls write the settings.
  async hub(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 3);
    await vid(page, () => document.querySelector('video').pause());
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    await newDownload(env, since);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 6);
    await vid(page, () => document.querySelector('video').pause());
    await sleep(1200);
    await page.close();

    const id = new URL(env.sw.url()).host;
    const hub = await env.ctx.newPage();
    const errors = [];
    hub.on('pageerror', (e) => errors.push(e.message));
    hub.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await hub.goto(`chrome-extension://${id}/hub/hub.html#hist`);
    const items = await until(async () => (await hub.locator('.hitem').count()) >= 1 && (await hub.locator('.hitem .card-name').allTextContents()).join(', '), { what: 'the save in History' });
    await hub.evaluate(() => (location.hash = 'unf'));
    const unf = await until(async () => (await hub.locator('#unfList .urow').count()) >= 1 && (await hub.locator('#unfList .urow .sub').first().textContent()), { what: 'the closed tab in Unfinished' });
    await hub.evaluate(() => (location.hash = 'set'));
    await hub.click('[data-seg="rec.mute"] [data-v="all"]');
    await hub.click('[data-set="hl.dash"]');
    await hub.selectOption('[data-sel="store.keepDays"]', '30');
    const set = await until(
      () => env.sw.evaluate(async () => { const s = (await chrome.storage.local.get('settings')).settings || {}; return s.rec?.mute === 'all' && s.hl?.dash === false && s.store?.keepDays === 30 && JSON.stringify(s); }),
      { what: 'the settings written' },
    );
    await hub.evaluate(() => (location.hash = 'set/g-about'));
    await until(async () => /niccc2007/.test(await hub.locator('#about .sig-name').textContent()), { what: 'the About card' });
    expect(errors.length === 0, 'no errors on the hub page', { errors });
    return { items, unf, set };
  },

  // The hub watches and controls recordings in other tabs. His 2026-12-20
  // report: Stop in the hub made a recording vanish from the list (only the
  // store was told; the recorder went on, stopped yet still attached, so in
  // neither list) until he went to its tab and stopped it there. Now Stop and
  // Save now go through the recorder; its card says what the dock's says,
  // from the recorder's status; Recordings holds Unfinished as a section.
  async hubcontrol(env) {
    const p1 = await openPlayer(env, '/play.html?src=sync20.mp4');
    const d1 = await activate(env, p1);
    await waitText(d1, '#statusText', /Ready/);
    await startRecording(d1);
    await vid(p1, () => document.querySelector('video').play());
    await playTo(p1, 3);
    const p2 = await openPlayer(env, '/player.html?set=mp4');
    const d2 = await activate(env, p2);
    await startCatching(d2);
    await playTo(p2, 4);
    const id = new URL(env.sw.url()).host;
    const hub = await env.ctx.newPage();
    const errors = [];
    hub.on('pageerror', (e) => errors.push(e.message));
    hub.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await hub.goto(`chrome-extension://${id}/hub/hub.html#now`);
    const tabs = await hub.locator('#tabs .tab').allTextContents();
    expect(tabs.length === 3 && /Recordings/.test(tabs[0]), 'three tabs, Recordings first', { tabs });
    // Both cards say what the recorder says: the dock's status line, its pill, the coverage bar.
    const lines = await until(
      async () => {
        const got = await hub.locator('#liveGrid .lcard [data-f="line"]').allTextContents();
        const segs = await hub.locator('#liveGrid .lcard .lcov .seg-covered').count();
        return got.length === 2 && got.every((t) => /following the timeline|Paused/.test(t)) && segs >= 2 && got;
      },
      { timeout: 20000, what: 'two live cards with the recorders’ own status' },
    );
    const sessions = await sessionsOf(env);
    const caught = sessions.find((x) => x.method === 'catch');
    const filmed = sessions.find((x) => x.method !== 'catch');
    const card = (sid) => hub.locator(`#liveGrid .lcard[data-id="${sid}"]`);
    const detail = await card(caught.id).locator('[data-f="time"]').textContent();
    expect(/recorded/.test(detail) && /MP4/.test(detail), 'the card says what is recorded and what the file will be', { detail });
    // Save now: the card follows the save to its end, the recording goes on.
    const since = Date.now();
    await card(filmed.id).locator('[data-a="save"]').click();
    const saved = await until(async () => { const t = await card(filmed.id).locator('[data-f="job"]').textContent(); return /✓ Saved/.test(t) && t; }, { timeout: 60000, what: 'the card’s own save line saying Saved' });
    await newDownload(env, since);
    // Stop: the recorder in that tab stops, and the card moves to Unfinished, without going to the tab.
    await card(caught.id).locator('[data-a="stop"]').click();
    await until(async () => (await card(caught.id).count()) === 0 && (await hub.locator(`#unfList .urow[data-id="${caught.id}"]`).count()) === 1, { timeout: 8000, what: 'the stopped recording in Unfinished' });
    const after = (await sessionsOf(env)).find((x) => x.id === caught.id);
    expect(after && !after.attached && after.state === 'stopped', 'stopped for real: the recorder let go of it', { after: after && { attached: after.attached, state: after.state } });
    const dockSays = await text(d2, '#statusText');
    expect(!/Catching|REC/.test(dockSays), 'its own dock no longer says it is catching', { dockSays });
    expect(!(await hub.locator('#secUnf').isHidden()), 'Unfinished is a section of Recordings', {});
    // The old Unfinished address still opens Recordings.
    await hub.evaluate(() => (location.hash = 'unf'));
    await until(async () => !(await hub.locator('[data-pane="now"]').isHidden()), { what: '#unf opening Recordings' });
    expect(errors.length === 0, 'no errors on the hub page', { errors });
    return { lines, detail, saved, dockSays };
  },

  // Record pressed while the video is already playing, on a machine with no
  // stored audio latency: the calibration seek keeps sync exact.
  async midstart(env) {
    const page = await openPlayer(env, '/play.html?src=sync30.mp4');
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 3);
    const dock = await activate(env, page);
    await press(dock, '#actions .btn.rec');
    await waitText(dock, '#statusText', /REC/);
    // Pressing Record takes as long as the computer needs: the file is held
    // to what was played since, not to a fixed length.
    const from = await vid(page, () => document.querySelector('video').currentTime);
    await playTo(page, 11);
    const to = await vid(page, () => { const v = document.querySelector('video'); v.pause(); return v.currentTime; });
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    expect(a.duration > to - from - 0.2 && a.duration < to - from + 1.2, `duration ${a.duration}, played ${from} to ${to}`, a);
    expect(a.badSpacing === 0, 'timeline out of order', a);
    expect(a.syncMedian != null && Math.abs(a.syncMedian) <= SYNC_LIMIT, `A/V sync off: ${a.syncMedian}`, a);
    const stored = await env.sw.evaluate(() => chrome.storage.local.get('avLatency'));
    expect(Number.isFinite(stored.avLatency), 'output latency was not learned', stored);
    return { duration: a.duration, sync: a.syncMedian, latency: stored.avLatency };
  },

  // Several players on one page: a lazy one turns ready by itself, hovering
  // a card outlines its player, two record at once, each saves its own file.
  async multi(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/multi.html`);
    await until(() => vid(page, () => document.querySelector('#a').readyState >= 2 && document.querySelector('#b').readyState >= 2), { what: 'two players loaded' });
    const dock = await activate(env, page);
    await waitText(dock, '#listTitle', /Playbacks on this page · 3/);
    // Player B's own settings menu has a "Playback settings" heading before its title.
    const cardNames = await until(async () => {
      const n = (await dock.locator('#cards .card-name').allTextContents()).join(',');
      return n === 'Lecture A,Lecture B,Late clip' && n;
    }, { what: 'cards named by their titles, not the player menu' });
    const late = dock.locator('#cards .card', { hasText: 'Late clip' }).locator('.card-head');
    const lateBefore = await until(async () => { const t = await late.textContent(); return /LOADING/.test(t) && t; }, { what: 'late clip loading' });
    const lateAfter = await until(async () => { const t = await late.textContent(); return /READY/.test(t) && /1280x720/.test(t) && /0:30/.test(t) && t; }, { timeout: 15000, what: 'late clip ready without reopening the dock' });

    await settle(dock);
    const head = await dock.locator('#cards .card', { hasText: 'Lecture B' }).locator('.card-head').boundingBox();
    await page.mouse.move(head.x + 30, head.y + head.height / 2);
    const outline = await until(
      () =>
        page.evaluate(() => {
          const o = document.querySelector('reddot-outline');
          if (!o || !o.dataset.box) return null;
          const [l, , w] = o.dataset.box.split(',').map(Number);
          const b = document.querySelector('#b').getBoundingClientRect();
          return Math.abs(l - b.left) < 6 && Math.abs(w - b.width) < 8 ? `${l}+${w}` : null;
        }),
      { what: 'the sight on player B' },
    );

    for (const name of ['Lecture A', 'Lecture B']) {
      const card = await openCardNamed(dock, name);
      await dock.selectOption('#size', '720');
      await pressLoc(dock, card.locator('#actions .btn.rec'), 'Record');
      let st = null;
      await until(async () => { st = await card.locator('#statusText').textContent().catch((e) => `(${e.message.split('\n')[0]})`); return /Paused|REC/.test(st); }, { what: `${name} armed` })
        .catch(async (e) => { throw new Error(`${e.message}; its status read "${st}"; open cards: ${await dock.locator('#cards .card.open .card-name').allTextContents()}; sessions: ${(await sessionsOf(env)).map((s) => `${s.name}:${s.state}`).join(',')}`); });
    }
    await vid(page, () => Promise.all([document.querySelector('#a').play(), document.querySelector('#b').play()]));
    await until(() => vid(page, () => document.querySelector('#a').currentTime >= 7 && document.querySelector('#b').currentTime >= 7), { timeout: 30000, what: 'both at 7s' });
    const live = (await sessionsOf(env)).filter((s) => s.attached).length;
    expect(live === 2, 'two recordings should run at once', { live });

    const width = () => page.evaluate(() => document.querySelector('reddot-dock').getBoundingClientRect().width);
    const open = await width();
    await pressUntil(dock, '#minBtn', async () => (await width()) < open * 0.75 && (await dock.evaluate(() => document.documentElement.classList.contains('minimised'))), 'minimised dock');
    const tab = await waitText(dock, '#pWhat', /REC 2/);
    await pressUntil(dock, '#pillOpen', async () => (await width()) >= open - 1, 'restored dock');
    await vid(page, () => ['#a', '#b'].forEach((s) => document.querySelector(s).pause()));

    const files = [];
    for (const name of ['Lecture A', 'Lecture B']) {
      const card = await openCardNamed(dock, name);
      const since = Date.now();
      await pressLoc(dock, card.locator('#actions .btn.primary'), 'Save now');
      await until(async () => /Saved/.test(await card.locator('#jobs').textContent()), { timeout: 60000, what: `${name} saved` });
      const { file } = await newDownload(env, since);
      const a = analyze(file);
      expect(a.duration > 6 && a.duration < 9, `${name}: duration ${a.duration}`, a);
      // Two encodes at once drop frames under load (as 2x does): the check is
      // order (whole-second flash gaps) and sync, not every frame.
      expect(a.badOrder === 0, `${name}: timeline out of order`, a);
      expect(a.flashes >= 3, `${name}: only ${a.flashes} flashes survived`, a);
      expect(a.syncMedian != null && Math.abs(a.syncMedian) <= SYNC_LIMIT, `${name}: A/V sync off ${a.syncMedian}`, a);
      files.push(`${basename(file)} ${a.duration.toFixed(1)}s ${a.streams[0].frames}f ${a.flashes} flashes`);
    }
    return { cardNames, lateBefore, lateAfter, outline, tab, files };
  },

  // A reel player reusing one <video>: swiping away pauses the recording and
  // keeps it, the next clip records on its own, swiping back resumes the
  // first, and its file holds none of the other clip (whose flashes sit on
  // the half-seconds) even though both are 20 s long.
  async reel(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/shorts/reel.html?v=a`);
    await until(() => vid(page, () => document.querySelector('video').readyState >= 2), { what: 'clip a' });
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 5);
    await vid(page, () => window.swipe('b'));
    await until(async () => (await dock.locator('#cards .card').count()) === 2, { what: 'clip a kept as its own card' });
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await playTo(page, 4);
    await vid(page, async () => {
      await window.swipe('a', 5);
      document.querySelector('video').pause();
    });
    const both = await until(async () => {
      const s = await sessionsOf(env);
      const a = s.find((x) => /v=a/.test(x.link || ''));
      const b = s.find((x) => /v=b/.test(x.link || ''));
      return a && b && a.attached && !b.attached ? { a, b } : null;
    }, { what: 'clip a reattached, clip b let go' });
    await vid(page, () => {
      const v = document.querySelector('video');
      v.currentTime = 5;
      return v.play();
    });
    await playTo(page, 10);
    await vid(page, () => document.querySelector('video').pause());
    const cov = await waitText(dock, '#covText', /0:(09|10) of 0:20 recorded · 1 gap/);
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 10 });
    const b = (await sessionsOf(env)).find((x) => /v=b/.test(x.link || ''));
    expect(b && b.recorded >= 3 && b.recorded <= 5.5, 'clip b should hold its own ~4 s', b);
    return { coverage: cov, aLink: both.a.link.split('/').pop(), bRecorded: b.recorded, duration: a.duration, sync: a.syncMedian };
  },

  // A feed: only what is on screen gets a card, the rest is counted, "record
  // all playing" starts both, and they keep going after scrolling on.
  async feed(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/feed.html`);
    await until(() => vid(page, () => [...document.querySelectorAll('video')].filter((v) => !v.paused && v.readyState >= 2).length >= 2), { what: 'feed playing' });
    const dock = await activate(env, page);
    const title = await waitText(dock, '#listTitle', /on screen · 2/i);
    const more = await waitText(dock, '#more', /\+4 more/);
    await waitText(dock, '#recordAll', /record all playing \(2\)/i);
    await press(dock, '#recordAll');
    const first = await until(async () => {
      const s = (await sessionsOf(env)).filter((x) => x.attached);
      return s.length === 2 && s;
    }, { what: 'two recordings' });
    const links = first.map((s) => s.link.replace(/^.*\/status\//, '')).sort().join(',');
    expect(links === '1000,1001', 'each post keeps its own link', { links });
    const names = (await dock.locator('#cards .card-name').allTextContents()).join(',');
    await page.evaluate(() => window.scrollTo(0, 900));
    await sleep(3500);
    const later = (await sessionsOf(env)).filter((x) => x.attached);
    const grew = later.every((s) => s.recorded > (first.find((f) => f.id === s.id)?.recorded ?? 0) + 2);
    expect(later.length === 2 && grew, 'recordings stopped after scrolling on', { first, later });
    return { title, more, names, links };
  },

  // Discard removes a recording at once, for good: a page agent that still
  // remembers it cannot bring it back.
  async discard(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 4);
    await vid(page, () => document.querySelector('video').pause());
    await press(dock, '#actions .btn:not(.primary)');
    const row = dock.locator('#unfinishedList li');
    await until(async () => (await row.count()) === 1, { what: 'stopped recording listed as unfinished' });
    const [{ id, key }] = await sessionsOf(env);
    await pressLoc(dock, row.locator('.drop'), 'Discard');
    await waitText(dock, '#unfinishedList .drop', /Sure\?/);
    await pressLoc(dock, row.locator('.drop'), 'Sure?');
    await until(async () => (await row.count()) === 0, { timeout: 1500, what: 'row gone at once' });
    await until(async () => (await sessionsOf(env)).length === 0, { what: 'recording deleted' });
    await env.sw.evaluate(async ([sid, k]) => {
      const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await chrome.tabs.sendMessage(t.id, { type: 'resume-watch', sessions: [{ id: sid, key: k }] });
    }, [id, key]);
    await vid(page, () => document.querySelector('video').play());
    await sleep(3000);
    const left = await sessionsOf(env);
    expect(left.length === 0, 'a discarded recording came back', left);
    const label = await waitText(dock, '#actions .btn.rec', /^Record$/);
    return { label };
  },

  // Start over starts nothing and deletes nothing (his ask, 2026-12-20): the
  // button becomes a fresh Record, "continue instead" undoes it, and the
  // unfinished recording goes only when Record is pressed.
  async startover(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 4);
    await vid(page, () => document.querySelector('video').pause());
    await press(dock, '#actions .btn:not(.primary)');
    await waitText(dock, '#actions', /Continue recording/, 15000);
    await until(async () => (await sessionsOf(env)).length === 1, { what: 'one unfinished recording' });
    const [old] = await sessionsOf(env);
    await waitText(dock, '#continueRow', /start over instead/);
    await press(dock, '#continueRow .link');
    const fresh = await waitText(dock, '#actions .btn.rec', /^Record$/);
    const line = await waitText(dock, '#continueRow', /^New recording\. The unfinished one \(0:0\d\) is replaced when you press Record\. continue instead$/);
    await sleep(2000);
    const st = await text(dock, '#statusText');
    expect(!/^REC|^Paused/.test(st), 'Start over started nothing', { st });
    const still = await sessionsOf(env);
    expect(still.length === 1 && still[0].id === old.id, 'and deleted nothing', { still: still.map((x) => x.id), old: old.id });
    await press(dock, '#continueRow .link');
    await waitText(dock, '#actions', /Continue recording/);
    await press(dock, '#continueRow .link');
    await waitText(dock, '#actions .btn.rec', /^Record$/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await waitText(dock, '#statusText', /^REC/, 15000);
    const now = await until(async () => { const l = await sessionsOf(env); return l.length === 1 && l[0].id !== old.id && l; }, { what: 'the unfinished one replaced by the new one' });
    return { fresh, line, st, now: now.length };
  },

  // The dock opens before the page's other frames get RedDot (his phone was
  // slow to show it, 2026-12-20: loading every ad frame alongside the dock
  // slowed it). The frames' videos still come in once it has painted, and
  // the page's size arrives in the dock's address, not by a question.
  async framevideos(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    await page.evaluate(() =>
      Promise.all(
        [0, 1, 2].map(
          (j) =>
            new Promise((done) => {
              const f = document.createElement('iframe');
              f.src = `/play.html?src=sync30.mp4&f=${j}`;
              f.width = 400;
              f.height = 225;
              // The clip fills its frame (the page's own style is 960 px wide).
              f.onload = () => {
                f.contentDocument.querySelector('video').style.cssText = 'width:100%;height:100%;margin:0';
                done();
              };
              document.body.append(f);
            }),
        ),
      ),
    );
    await sleep(1500);
    const dock = await activate(env, page);
    const src = dock.url();
    expect(/[?&]vw=\d+/.test(src) && /[?&]vh=\d+/.test(src), 'the page size goes in the dock address', { src });
    let n = 0;
    await until(async () => (n = await dock.locator('#cards .card').count()) === 4, { timeout: 20000, what: 'the three framed videos listed beside the page one' }).catch(() => {});
    expect(n === 4, 'every frame gets RedDot after the dock opens, and its video is listed', { n });
    return { cards: n };
  },

  // Many saves at once (his phone's browser froze, 2026-12-20). A copy says
  // its progress a few times a second, not once per network chunk (every
  // message goes to every page of the extension); big saves take turns, two
  // at a time on a computer, and the rest say how many go before them.
  async busysaves(env) {
    const id = new URL(env.sw.url()).host;
    const hub = await env.ctx.newPage();
    await hub.goto(`chrome-extension://${id}/hub/hub.html#now`);
    await hub.evaluate(() => {
      const seen = (globalThis.__jobMsgs = {});
      chrome.runtime.onMessage.addListener((m) => {
        if (m?.type === 'job' && m.jobId) seen[m.jobId] = (seen[m.jobId] || 0) + 1;
      });
    });
    try {
      const file = await openPlayer(env, '/play.html?src=sync30.mp4');
      const fdock = await activate(env, file);
      await waitText(fdock, '#dcTitle', /Video file/, 20000);
      let since = Date.now();
      await press(fdock, '#dcGo');
      await newDownload(env, since);
      await sleep(500);
      const counts = await hub.evaluate(() => Object.values(globalThis.__jobMsgs));
      expect(counts.length === 1 && counts[0] <= 15, 'a copy says its progress a few times, not once per chunk', { counts });

      await env.sw.evaluate(() => {
        globalThis.__reddot.jobsTest({ small: 0 });
        const log = (globalThis.__busyLog = []);
        const ended = ['saved', 'error', 'cancelled', 'skipped', 'waiting'];
        chrome.storage.onChanged.addListener((ch, area) => {
          if (area !== 'session' || !ch.jobs) return;
          const rows = Object.values(ch.jobs.newValue || {});
          log.push({ live: rows.filter((j) => j.mem && !ended.includes(j.phase)).length, ahead: rows.filter((j) => j.phase === 'waiting').map((j) => j.ahead) });
        });
      });
      const pages = [];
      for (const n of [1, 2, 3]) {
        const p = await env.ctx.newPage();
        await p.goto(`${env.base}/stream.html?manifest=${encodeURIComponent(`/slow/hls/master.m3u8?n=${n}`)}`);
        pages.push(p);
      }
      const docks = [];
      for (const p of pages) {
        const d = await activate(env, p);
        await waitText(d, '#dcTitle', /HLS 720p/, 20000);
        docks.push(d);
      }
      since = Date.now();
      await Promise.all(docks.map((d) => d.evaluate(() => document.getElementById('dcGo').click())));
      await hub.bringToFront();
      let said = '';
      let rows = [];
      for (const t0 = Date.now(); Date.now() - t0 < 30000 && !said; await sleep(300)) {
        const t = (await hub.locator('#downList').textContent().catch(() => '')) || '';
        if (/Waiting: 2 saves ahead/.test(t)) said = t;
        rows = await env.sw.evaluate(async () => Object.values((await chrome.storage.session.get('jobs')).jobs || {}).map((j) => ({ id: j.jobId.slice(0, 4), phase: j.phase, est: j.est, ahead: j.ahead, direct: !!j.direct, key: String(j.candKey || '').slice(-40) })));
      }
      expect(!!said, 'the third copy waits its turn, and the hub says how many go first', { rows, hub: ((await hub.locator('#downList').textContent().catch(() => '')) || '').slice(0, 300) });
      await downloadsSince(env, since, 3, 180000);
      const log = await env.sw.evaluate(() => globalThis.__busyLog);
      const most = Math.max(0, ...log.map((x) => x.live));
      expect(most <= 2, 'never more than two big saves at once on a computer', { most });
      return { counts, most, said: said.replace(/\s+/g, ' ').slice(0, 120) };
    } finally {
      await env.sw.evaluate(() => globalThis.__reddot.jobsTest({ small: null }));
    }
  },

  // Pieces go to the worker as binary through the relay frame (content/
  // pipe.js), not as base64 by the port; a pipe that loses its batches is
  // given up and the port carries them, so the file still has every frame.
  async pipe(env) {
    const stats = () => env.sw.evaluate(() => ({ ...globalThis.__reddot.pipeStats }));
    const catchOne = async () => {
      const page = await openPlayer(env, '/player.html?set=mp4');
      const dock = await activate(env, page);
      await startCatching(dock);
      const since = Date.now();
      await pressMax(dock);
      const { file } = await newDownload(env, since, 90000);
      await page.close();
      return analyze(file);
    };
    try {
      const s0 = await stats();
      const a = await catchOne();
      const s1 = await stats();
      checkFile(a, { duration: 40 });
      const piped = s1.batches - s0.batches;
      const ported = s1.byPort - s0.byPort;
      expect(piped > 0 && piped > ported, 'pieces went by the pipe', { piped, ported });
      await env.sw.evaluate(() => globalThis.__reddot.jobsTest({ dropPipe: true }));
      const b = await catchOne();
      const s2 = await stats();
      checkFile(b, { duration: 40 });
      expect(a.flashes === b.flashes, 'the port took over without losing a piece', { a: a.flashes, b: b.flashes });
      expect(s2.byPort - s1.byPort > 0, 'the port carried them', { s1, s2 });
      return { piped, ported, fallback: s2.byPort - s1.byPort, flashes: [a.flashes, b.flashes] };
    } finally {
      await env.sw.evaluate(() => globalThis.__reddot.jobsTest({ dropPipe: false }));
    }
  },

  // Free up space frees what is not a recording (his ask, 2026-12-20): a built
  // file kept for Try again, pieces left of no recording, the save engine
  // when idle; with no recording left the store is made anew, and recording
  // and saving work after it. It never deletes a recording.
  async freespace(env) {
    const ghosts = (put) =>
      env.sw.evaluate(
        (put) =>
          new Promise((resolve, reject) => {
            const req = indexedDB.open('reddot');
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction('chunks', 'readwrite');
              const st = tx.objectStore('chunks');
              if (put) st.put({ pack: 1, data: new ArrayBuffer(3e6) }, ['ghost', 0, 'v', 0]);
              const n = st.count(IDBKeyRange.bound(['ghost'], ['ghost', []]));
              tx.oncomplete = () => {
                db.close();
                resolve(n.result);
              };
              tx.onerror = () => reject(tx.error);
            };
            req.onerror = () => reject(req.error);
          }),
        put,
      );
    try {
      // A failed write whose built file is kept, and pieces of a recording that is gone.
      await env.sw.evaluate(() => globalThis.__reddot.jobsTest({ failNext: 'FILE_NO_SPACE' }));
      const page = await openPlayer(env, '/player.html?set=mp4');
      const dock = await activate(env, page);
      await startCatching(dock);
      await pressMax(dock);
      const failed = await until(
        () => env.sw.evaluate(async () => Object.values((await chrome.storage.session.get('jobs')).jobs || {}).find((j) => j.phase === 'error' && j.held) || null),
        { timeout: 90000, what: 'a failed write whose file is kept' },
      );
      expect((await ghosts(true)) === 1, 'leftover pieces planted', {});
      const kept = (await sessionsOf(env)).length;

      const id = new URL(env.sw.url()).host;
      const hub = await env.ctx.newPage();
      await hub.goto(`chrome-extension://${id}/hub/hub.html#set/g-store`);
      const before = await waitText(hub, '#spaceHeld', /of built files kept for Try again · 3\.0 MB of leftover pieces · room for/);
      await hub.locator('#freeSpace').click();
      const said = await waitText(hub, '#toast', /^Freed \d/);
      const after = await waitText(hub, '#spaceHeld', /^No built files kept · no leftovers · room for/);
      const row = await env.sw.evaluate(async (jobId) => (await chrome.storage.session.get('jobs')).jobs?.[jobId], failed.jobId);
      expect(row?.phase === 'error' && !row.held && !/kept for 30 min/.test(row.message || ''), 'the failed save keeps Try again, which now builds it anew', { row });
      expect((await ghosts(false)) === 0, 'the leftover pieces are gone', {});
      const left = (await sessionsOf(env)).length;
      expect(kept > 0 && left === kept, 'no recording was deleted', { kept, left });
      const sinks = await env.sw.evaluate(() => chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] }).then((c) => c.length));
      expect(sinks === 0, 'the idle save engine was closed', { sinks });

      // The dock's low-room note offers the same.
      await page.bringToFront();
      await dock.evaluate(() => {
        const b = document.getElementById('howSwitch');
        b.dataset.act = 'free';
        b.click();
      });
      const docked = await waitText(dock, '#toast', /^(Freed|Nothing hidden to free)/);

      // With no recording left, the store is made anew, and works.
      await page.close();
      await hub.bringToFront();
      await hub.evaluate(() => (location.hash = 'now'));
      await until(
        async () => {
          for (const s of await sessionsOf(env)) await hub.evaluate((sid) => chrome.runtime.sendMessage({ to: 'sw', op: 'discard', sessionId: sid }), s.id);
          return (await sessionsOf(env)).length === 0;
        },
        { what: 'every recording deleted' },
      );
      await hub.locator('#freeNow').click();
      await waitText(hub, '#toast', /^(Freed|Nothing hidden to free)/);
      const res = await hub.evaluate(() => chrome.runtime.sendMessage({ to: 'sw', op: 'free-space' }));
      expect(res?.fresh === true, 'an empty store is made anew', { res });
      const p2 = await openPlayer(env, '/play.html?src=sync20.mp4');
      const d2 = await activate(env, p2);
      await waitText(d2, '#statusText', /Ready/);
      await startRecording(d2);
      await vid(p2, () => document.querySelector('video').play());
      await playTo(p2, 4);
      const since = Date.now();
      await press(d2, '#actions .btn.primary');
      const { file } = await newDownload(env, since);
      const c = analyze(file);
      expect(c.duration >= 3, 'recording and saving work on the new store', { duration: c.duration });
      return { before, said, after, docked, saved: c.duration };
    } finally {
      await env.sw.evaluate(() => globalThis.__reddot.jobsTest({ failNext: '' }));
    }
  },

  // The dock shows "Saved" right when the file is written, not seconds later.
  async jobs(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 5);
    await vid(page, () => document.querySelector('video').pause());
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    const shown = await until(async () => /Saved/.test(await text(dock, '#jobs')) && Date.now(), { timeout: 60000, every: 50, what: 'Saved shown' });
    const ended = await env.sw.evaluate(async (s) => {
      const items = await chrome.downloads.search({ orderBy: ['-startTime'] });
      const hit = items.find((i) => i.state === 'complete' && new Date(i.startTime).getTime() >= s - 1000);
      return hit ? new Date(hit.endTime).getTime() : null;
    }, since);
    const lag = shown - ended;
    expect(ended && lag < 1500, `"Saved" showed ${lag} ms after the file was written`, { shown, ended });
    // Save pressed twice: one build, not two. Finishing is its own ask.
    const ids = await dock.evaluate(async (id) => {
      const save = (finish) => chrome.runtime.sendMessage({ to: 'sw', op: 'save', sessionId: id, finish }).then((r) => r.jobId);
      return Promise.all([save(false), save(false), save(true)]);
    }, (await sessionsOf(env))[0].id);
    expect(ids[0] && ids[0] === ids[1] && ids[2] && ids[2] !== ids[0], 'one running save per ask', { ids });
    return { lagMs: lag };
  },

  // A private window (jobsTest stands in for one; the harness can't open
  // one with the extension in it): files being built share one allowance of
  // memory there. His 2026-12-20 report: two 40-minute saves built at once,
  // one failed with NETWORK_FAILED after the whole build; one at a time they
  // saved. A file too big even on its own is saved in parts cut on key
  // frames, named "(part 1 of 2)", none of it lost or repeated, and the
  // recording is finished by its last part. Then a save whose writing fails
  // (a full disk) keeps its built file: Try again only writes it.
  async privatesave(env) {
    await watchNames(env);
    await env.sw.evaluate(() => {
      globalThis.__reddot.jobsTest({ private: true, room: 1, oneFileMax: 1000 });
      const log = (globalThis.__jobLog = []);
      const ended = ['saved', 'error', 'cancelled', 'skipped', 'waiting'];
      chrome.storage.onChanged.addListener((ch, area) => {
        if (area !== 'session' || !ch.jobs) return;
        const rows = Object.values(ch.jobs.newValue || {});
        log.push({ live: rows.filter((j) => j.mem && !ended.includes(j.phase)).length, waiting: rows.filter((j) => j.phase === 'waiting').length, phases: rows.map((j) => `${j.jobId.slice(0, 4)}${j.group ? `/p${j.group.n}` : ''}:${j.phase}`) });
      });
    });
    try {
      const page = await openPlayer(env, '/player.html?set=mp4');
      const dock = await activate(env, page);
      await startCatching(dock);
      const [{ id }] = await sessionsOf(env);
      const since = Date.now();
      await pressMax(dock);
      const files = await downloadsSince(env, since, 2, 90000);
      const names = (await askedNames(env)).map((n) => n.split('/').pop());
      const log = await env.sw.evaluate(() => globalThis.__jobLog);
      const most = Math.max(0, ...log.map((x) => x.live));
      expect(names.some((n) => / \(part 1 of 2\)\.mp4$/.test(n)) && names.some((n) => / \(part 2 of 2\)\.mp4$/.test(n)), 'saved in two parts, named by which they are', { names });
      expect(most <= 1, 'never two big files built at once', { most });
      expect(log.some((x) => x.waiting > 0), 'the second part waited its turn', { log: log.slice(-8) });
      const [a, b] = files.map((f) => analyze(f.file));
      expect(a.streams.some((x) => x.type === 'audio') && b.streams.some((x) => x.type === 'audio'), 'both parts have sound', { a: a.streams, b: b.streams });
      expect(Math.abs(a.duration + b.duration - 40) <= 0.8, `the parts add up to the recording: ${a.duration.toFixed(2)} + ${b.duration.toFixed(2)} s`, { a: a.duration, b: b.duration });
      expect(Math.abs(a.flashes + b.flashes - 40) <= 1, `nothing lost or repeated at the cut: ${a.flashes} + ${b.flashes} flashes`, { a: a.flashes, b: b.flashes });
      const left = (await sessionsOf(env)).find((x) => x.id === id);
      expect(!left || left.finished, 'the last part finished the recording', { left: left && { state: left.state, finished: left.finished } });

      // The writing fails once the file is built (as a full disk would).
      await env.sw.evaluate(() => globalThis.__reddot.jobsTest({ private: false, failNext: 'FILE_NO_SPACE' }));
      const page2 = await openPlayer(env, '/player.html?set=mp4');
      const dock2 = await activate(env, page2);
      await startCatching(dock2);
      await pressMax(dock2);
      const failed = await until(
        () => env.sw.evaluate(async () => Object.values((await chrome.storage.session.get('jobs')).jobs || {}).find((j) => j.phase === 'error' && j.held) || null),
        { timeout: 90000, what: 'a failed write whose file is kept' },
      );
      expect(/Try again only writes it/.test(failed.message), 'the row says its file is kept', { message: failed.message });
      await new Promise((r) => setTimeout(r, 1500));
      await env.sw.evaluate(() => (globalThis.__jobLog.length = 0));
      const since2 = Date.now();
      const res = await dock2.evaluate((jobId) => chrome.runtime.sendMessage({ to: 'sw', op: 'retry-job', jobId }), failed.jobId);
      const { file } = await newDownload(env, since2);
      const after = await env.sw.evaluate(() => globalThis.__jobLog);
      const mine = res?.jobId?.slice(0, 4);
      const rebuilt = after.flatMap((x) => x.phases).filter((p) => p.startsWith(mine) && /:(start|building)$/.test(p));
      expect(mine && !rebuilt.length, 'Try again wrote the kept file without building it again', { res, rebuilt });
      const c = analyze(file);
      checkFile(c, { duration: 40 });
      return { names, parts: [a.duration, b.duration], flashes: [a.flashes, b.flashes], retried: c.duration };
    } finally {
      await env.sw.evaluate(() => globalThis.__reddot.jobsTest({ private: null, room: null, oneFileMax: null, failNext: '' }));
    }
  },

  // A save outlives its tab. A recording whose tab is closed stays listed
  // with "continue where you left off", which reopens the page, seeks to the
  // spot and records on into the same recording.
  async closetab(env) {
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 8);
    await vid(page, () => document.querySelector('video').pause());
    await waitText(dock, '#covText', /0:0[78] of 0:20/);
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await page.close();
    const { file } = await newDownload(env, since);
    const saved = analyze(file);
    checkFile(saved, { duration: 8, tol: 0.8 });

    const page2 = await openPlayer(env, '/play.html?src=sync25.mp4');
    const dock2 = await activate(env, page2);
    await waitText(dock2, '#statusText', /Ready/);
    await startRecording(dock2);
    await vid(page2, () => document.querySelector('video').play());
    await playTo(page2, 5);
    await vid(page2, () => document.querySelector('video').pause());
    await sleep(1500);
    await page2.close();

    const page3 = await env.ctx.newPage();
    await page3.goto(`${env.alt}/play.html?src=sync20.mp4`);
    const dock3 = await activate(env, page3);
    const row = await waitText(dock3, '#unfinishedList li', /tab closed · left off at 0:0[45]/, 20000);
    const opened = env.ctx.waitForEvent('page', { timeout: 20000 });
    await press(dock3, '#unfinishedList .cont');
    // Its saved links (the page, the site) are offered as a list; the first is the best guess.
    const offered = await until(async () => (await dock3.locator('#popLayer .opt').count()) >= 2 && (await dock3.locator('#popLayer .opt b').allTextContents()).join(', '), { what: 'the continue list' });
    await pressLoc(dock3, dock3.locator('#popLayer .opt').first(), 'first link');
    const page4 = await opened;
    page4.on('dialog', (d) => d.accept().catch(() => {}));
    const dock4 = await dockOf(page4, 20000);
    await waitText(dock4, '#statusText', /Paused|REC/, 20000);
    const at = await until(() => vid(page4, () => { const v = document.querySelector('video'); return v.currentTime >= 4 && v.currentTime < 6.5 && v.currentTime; }), { what: 'seeked to where it left off' });
    await vid(page4, () => document.querySelector('video').play());
    await playTo(page4, 10);
    await vid(page4, () => document.querySelector('video').pause());
    const cov = await waitText(dock4, '#covText', /0:(09|10) of 0:25 recorded · 1 gap/);
    const since2 = Date.now();
    await press(dock4, '#actions .btn.primary');
    await waitText(dock4, '#jobs', /Saved/, 60000);
    const { file: file2 } = await newDownload(env, since2);
    const a = analyze(file2);
    checkFile(a, { duration: 10 });
    return { savedAfterClose: saved.duration, row, offered, resumedAt: Number(at.toFixed(2)), coverage: cov, duration: a.duration };
  },

  // His X case: a post's video recorded from a feed, then the address moves
  // on (a thread opened) while it records, then the tab is closed. Continue
  // offers the video's own post, the page he was on, where he started and
  // the site, and opens the one picked.
  async links(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/feed.html`);
    await until(() => vid(page, () => [...document.querySelectorAll('video')].filter((v) => !v.paused && v.readyState >= 2).length >= 2), { what: 'feed playing' });
    const dock = await activate(env, page);
    const card = await openCardNamed(dock, 'Post 0');
    await pressLoc(dock, card.locator('#actions .btn.rec'), 'Record');
    await until(async () => /REC/.test(await card.locator('#statusText').textContent()), { what: 'Post 0 recording' });
    await sleep(2000);
    await vid(page, () => history.pushState(null, '', '/u9/status/1999'));
    // The link report runs every 5 s: wait for it to name the new page.
    await until(async () => (await sessionsOf(env)).some((x) => (x.links || []).some((l) => /u9\/status\/1999$/.test(l.url || ''))), { timeout: 15000, what: 'the page moved on to, reported' });
    await page.close();

    const page2 = await env.ctx.newPage();
    await page2.goto(`${env.alt}/play.html?src=sync30.mp4`);
    const dock2 = await activate(env, page2);
    await waitText(dock2, '#unfinishedList li', /Post 0/, 20000);
    await press(dock2, '#unfinishedList .cont');
    const items = await until(async () => {
      const n = await dock2.locator('#popLayer .opt').count();
      return n >= 4 && dock2.locator('#popLayer .opt').evaluateAll((els) => els.map((e) => [e.querySelector('b').textContent, e.title]));
    }, { what: 'four saved links' });
    const kinds = items.map(([label, url]) => `${label}: ${url.replace(/^https?:\/\/[^/]+/, '')}`);
    expect(/u0\/status\/1000$/.test(items[0][1]), "first: the video's own post", { kinds });
    expect(items.some(([l, u]) => /page you were on/.test(l) && /u9\/status\/1999$/.test(u)), 'the page he moved on to', { kinds });
    expect(items.some(([l, u]) => /Where you started/.test(l) && /feed\.html$/.test(u)), 'where he started', { kinds });
    expect(items.some(([l]) => /The site/.test(l)), 'the site', { kinds });
    const opened = env.ctx.waitForEvent('page', { timeout: 20000 });
    await pressLoc(dock2, dock2.locator('#popLayer .opt', { hasText: 'Where you started' }), 'Where you started');
    const page3 = await opened;
    await page3.waitForLoadState('domcontentloaded');
    expect(/feed\.html$/.test(page3.url()), 'opens the picked link', { url: page3.url() });
    return { kinds, opened: page3.url().replace(/^https?:\/\/[^/]+/, '') };
  },

  async fasthls(env) {
    return fastpath(env, '/stream.html?manifest=/media/hls/master.m3u8', /HLS 720p/, 16);
  },

  // A copy started on one page and finished while another tab is in front: the
  // history still names the page it was started on.
  async savedfrom(env) {
    const page = await env.ctx.newPage();
    const from = `${env.base}/stream.html?manifest=/slow/hls/master.m3u8`;
    await page.goto(from);
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /HLS 720p/, 20000);
    const since = Date.now();
    await press(dock, '#dcGo');
    const other = await env.ctx.newPage();
    await other.goto(`${env.base}/feed.html`);
    await other.bringToFront();
    await newDownload(env, since);
    let link = null;
    for (let i = 0; i < 40 && link == null; i++) {
      link = await env.sw.evaluate(async () => (await chrome.storage.local.get('history')).history?.[0]?.link ?? null);
      if (link == null) await new Promise((r) => setTimeout(r, 250));
    }
    expect(link === from, 'the page it was started on', { link });
    return { link: link.replace(/^https?:\/\/[^/]+/, '') };
  },

  // A slow direct copy (segments 1.5 s late): its percent never goes back
  // within a phase. The sink's live progress and the worker's stored copy
  // (kept a tenth at a time) both reach the dock, and the stored one flipped
  // 67% back to 60% on every poll.
  async fastprogress(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/stream.html?manifest=/slow/hls/master.m3u8`);
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /HLS 720p/, 20000);
    const since = Date.now();
    await press(dock, '#dcGo');
    const seen = [];
    let back = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
      const row = await dock.evaluate(() => {
        const j = document.querySelector('#jobs .job');
        return j && { what: j.querySelector('.job-what')?.textContent || '', pct: j.querySelector('.pct')?.textContent || '', all: j.textContent };
      }).catch(() => null);
      if (row && /Saved/.test(row.all)) break;
      const m = row && /^(\d+)%$/.exec(row.pct.trim());
      if (m) {
        const s = { phase: row.what.replace(/\d+%?/g, '').trim(), pct: Number(m[1]) };
        const prev = seen[seen.length - 1];
        if (prev && prev.phase === s.phase && s.pct < prev.pct && !back) back = `${prev.pct} -> ${s.pct} (${s.phase})`;
        if (!prev || prev.pct !== s.pct || prev.phase !== s.phase) seen.push(s);
      }
      await sleep(60);
    }
    await newDownload(env, since);
    const trail = seen.map((s) => s.pct).join(',');
    expect(seen.length >= 4, 'the copy ran long enough to watch its percent', { trail });
    expect(!back, `the copy percent went back: ${back}`, { trail });
    return { steps: seen.length, trail };
  },

  // A video from another site that sends no CORS: unreadable as served. The
  // recorder gets it readable (a network rule plus a reload at the same
  // spot) and records it like any other.
  async crossorigin(env) {
    const page = await openPlayer(env, `/play.html?src=${encodeURIComponent(`${env.other}/media/sync20.mp4`)}`);
    // A frame snapshot is what the recorder reads; Chrome refuses it here
    // even where a canvas would still read the element.
    const unreadable = await vid(page, () => {
      try {
        new VideoFrame(document.querySelector('video')).close();
        return false;
      } catch (e) {
        return e.name === 'SecurityError';
      }
    });
    expect(unreadable, 'the test video should start unreadable', {});
    const dock = await activate(env, page);
    await waitText(dock, '#statusText', /Ready/);
    await press(dock, '#actions .btn.rec');
    await waitText(dock, '#statusText', /Paused|REC/, 30000);
    const mode = await vid(page, () => document.querySelector('video').crossOrigin);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 6);
    await vid(page, () => document.querySelector('video').pause());
    const since = Date.now();
    await press(dock, '#actions .btn.primary');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 6, tol: 0.8 });
    return { unreadable, mode, duration: a.duration, sync: a.syncMedian };
  },

  // A direct copy of a file whose host refuses requests that do not come
  // from its page (403 without the page's Referer).
  async hotlink(env) {
    const page = await openPlayer(env, `/play.html?src=${encodeURIComponent(`${env.other}/media/sync20.mp4`)}`);
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /Video file/, 20000);
    const since = Date.now();
    await press(dock, '#dcGo');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file, bytes } = await newDownload(env, since);
    expectWhole(file, 'sync20.mp4', 'the copy is the whole video');
    const rules = await env.sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((r) => r.filter((x) => x.action.requestHeaders).length));
    expect(rules === 0, 'the Referer rule should be gone once the copy ended', { rules });
    return { bytes };
  },

  // A stream whose segments never answer: the copy runs once (pressing again
  // is not possible), is called stuck after 20 s with the faulty-copy
  // warning, and Cancel ends it as cancelled, not failed.
  async refused(env) {
    // TikTok's way: the video's address sends the request on to another
    // server, and that one refuses whoever does not come from the page. The
    // browser's own download would save its error page (.htm).
    const copy = async (src, meanwhile = null) => {
      const page = await openPlayer(env, `/play.html?src=${encodeURIComponent(src)}`);
      const dock = await activate(env, page);
      await waitText(dock, '#dcTitle', /Video file/, 20000);
      await meanwhile?.();
      const since = Date.now();
      await press(dock, '#dcGo');
      await waitText(dock, '#jobs', /Saved/, 60000);
      const { file, bytes } = await newDownload(env, since);
      const all = await env.sw.evaluate(() => globalThis.__made.splice(0));
      await page.close();
      expectWhole(file, /sync\d+\.mp4/.exec(src)[0], 'the whole video is saved');
      expect(all.length > 0 && all.every((u) => u.startsWith('blob:')), 'the browser was never handed the address itself', { all });
      return bytes;
    };
    await env.sw.evaluate(() => {
      globalThis.__made = [];
      chrome.downloads.onCreated.addListener((i) => globalThis.__made.push(i.url));
    });
    const far = await copy(`${env.base.replace('127.0.0.1', 'localhost')}/go?to=${encodeURIComponent(`${env.other}/media/sync20.mp4`)}`);
    const soft = await copy(`${env.base}/soft/sync20.mp4`);
    // On a feed the dock keeps reading the other clips, which names the page
    // on every request to the site for a while: pressing Download just then
    // made a "would the browser get it?" check say yes, and it got the page.
    const naming = (on) =>
      env.sw.evaluate(
        ([add, referer]) =>
          chrome.declarativeNetRequest.updateSessionRules({
            removeRuleIds: [900],
            addRules: add ? [{ id: 900, priority: 1, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: referer }] }, condition: { requestDomains: ['127.0.0.1', 'localhost'], tabIds: [-1] } }] : [],
          }),
        [on, `${env.base}/play.html`],
      );
    const busy = await copy(`${env.base}/soft/sync25.mp4`, () => naming(true)).finally(() => naming(false));
    const rules = await env.sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((r) => r.filter((x) => x.action.requestHeaders).length));
    expect(rules === 0, 'the Referer rules are gone once the copies ended', { rules });
    return { far, soft, busy };
  },

  async twins(env) {
    // Two clips of one size and nearly one length (a TikTok feed): the copy
    // is the file the player was given, never the other.
    const page = await openPlayer(env, '/twins.html');
    const dock = await activate(env, page);
    const title = await waitText(dock, '#dcTitle', /MP4 720p/, 20000);
    await waitText(dock, '#looseN', /· [12]/, 20000);
    const copies = await dock.evaluate(() => globalThis.__reddotDock.model.list[0].cands.map((c) => c.url.split('/').at(-2)));
    expect(copies.join() === 'wholeClipBBBBB5002', 'only its own file is offered', { copies });
    const since = Date.now();
    await press(dock, '#dcGo');
    const { file } = await newDownload(env, since);
    // The first flash tells which clip it is: this one's are on the half second.
    const first = flashes(file)[0] % 1;
    expect(Math.abs(first - 0.5) < 0.1, 'the clip that plays is the one saved', { first });
    const others = await dock.evaluate(() => [...document.querySelectorAll('#looseList .name, #looseN')].map((x) => x.textContent));
    await page.close();

    // Only the twin is known: nothing is offered as this video's own.
    const lost = await openPlayer(env, '/twins.html?lost=1');
    const dock2 = await activate(env, lost);
    await waitText(dock2, '#looseN', /· [12]/, 20000);
    await sleep(3000);
    const own = await dock2.evaluate(() => globalThis.__reddotDock.model.list[0].cands.filter((c) => c.ok).map((c) => c.url.split('/').at(-2)));
    expect(!own.includes('aaaNearTwinCC5003'), 'the twin is never passed off as it', { own });
    const apart = await dock2.evaluate(() => [...document.querySelectorAll('#looseList > li')].map((li) => li.title));
    await lost.close();

    // Scrolled on to the next clip: the one before is no unknown, and is not listed.
    const feed = await openPlayer(env, '/twins.html?next=1');
    const dock3 = await activate(env, feed);
    await waitText(dock3, '#dcTitle', /0:11/, 30000);
    await sleep(3000);
    const after = await dock3.evaluate(() => ({ own: globalThis.__reddotDock.model.list[0].cands.filter((c) => c.ok).map((c) => c.url.split('/').at(-2)), left: globalThis.__reddotDock.leftOver.map((c) => c.url.split('/').at(-2)) }));
    expect(after.own.includes('pairClipAAAAAA5001'), 'the clip now playing has its own file', after);
    expect(!after.left.includes('wholeClipBBBBB5002') && after.left.includes('aaaNearTwinCC5003'), 'the clip scrolled past is not listed; the never-played one is', after);
    return { title, others, own, apart, after };
  },

  async alsofound(env) {
    // Streams the page loaded that fit none of its videos: listed apart with
    // their first frame, and what is off about each said.
    const page = await openPlayer(env, '/play.html?src=sync25.mp4');
    const load = (p, urls) => p.evaluate((us) => Promise.all(us.map((u) => fetch(u).then((r) => r.arrayBuffer()))), urls);
    await load(page, ['/media/sync20.mp4', '/media/dash/manifest.mpd', '/media/ext_tw_video/40010000001/pu/pl/video.m3u8', '/media/ext_tw_video/40020000002/pu/pl/audio.m3u8', '/odd/junk.mp4', '/odd/words.mp4']);
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /Video file/, 20000);
    await waitText(dock, '#looseN', /· 5/, 20000);
    const open = () => dock.evaluate(() => document.getElementById('loose').classList.contains('open'));
    expect(!(await open()), 'folded while the video has a copy of its own', {});
    await press(dock, '#looseHead');
    const rows = () =>
      dock.evaluate(() =>
        [...document.querySelectorAll('#looseList > li')].map((li) => {
          const img = li.querySelector('img');
          const pill = li.querySelector('.pill');
          return { name: li.querySelector('.name').textContent, pill: pill.hidden ? '' : pill.textContent, frame: !img.hidden && img.naturalWidth > 0, glyph: li.querySelector('.q').textContent, go: li.querySelector('.ur-top .btn').textContent };
        }),
      );
    await until(async () => (await rows()).filter((r) => r.frame).length === 3, { timeout: 30000, what: 'three first frames', show: rows });
    const seen = await rows();
    const by = (re) => seen.find((r) => re.test(r.name)) || {};
    const want = [
      [/^0:20 · MP4 720p$/, '', true, 'Download'],
      [/^0:16 · DASH 720p$/, '', true, 'Download'],
      [/^0:10 · HLS 720p$/, 'NO SOUND', true, 'Download'],
      [/^0:10$/, 'SOUND ONLY', false, 'Download'],
      [/^junk\.mp4$/, 'MAY NOT BE A VIDEO', false, 'Try it'],
    ];
    for (const [name, pill, frame, go] of want) {
      const r = by(name);
      expect(r.pill === pill && r.frame === frame && r.go === go, `the row ${name} says what it is`, { seen });
    }
    expect(/junk/.test(seen.at(-1).name), 'what may be no video comes last', { seen });
    // Each saves like any direct copy, from its own row.
    const save = async (re) => {
      const i = (await rows()).findIndex((r) => re.test(r.name));
      const since = Date.now();
      await press(dock, `#looseList > li:nth-child(${i + 1}) .ur-top .btn`);
      await waitText(dock, `#looseList > li:nth-child(${i + 1}) .jobs`, /Saved/, 60000);
      return newDownload(env, since);
    };
    // Copied whole, every frame and sample, with the page's link written in
    // (Settings, Tags and cover in video files): its packets, not its bytes.
    const whole = await save(/MP4 720p/);
    expectWhole(whole.file, 'sync20.mp4', 'the file is saved whole');
    const tagged = tagsOf(whole.file);
    expect(tagged.tags.comment?.startsWith(env.base), 'the copy carries the page link', { tagged });
    const sound = analyze((await save(/^0:10$/)).file);
    expect(sound.streams.length === 1 && sound.streams[0].type === 'audio' && Math.abs(sound.duration - 10) < 0.3, 'the sound is saved by itself', { sound });
    const silent = analyze((await save(/HLS 720p/)).file);
    expect(silent.streams.length === 1 && silent.streams[0].type === 'video', 'the picture is saved without sound', { streams: silent.streams });
    await page.close();

    // Nothing for the video itself: the list is open from the start.
    const other = await openPlayer(env, '/player.html?set=mp4');
    await load(other, ['/media/sync20.mp4']);
    const dock2 = await activate(env, other);
    await waitText(dock2, '#looseN', /· 1/, 20000);
    expect(await dock2.evaluate(() => document.getElementById('loose').classList.contains('open')), 'open when the video has no copy', {});
    await until(() => dock2.evaluate(() => document.querySelector('#looseList img')?.naturalWidth > 0), { timeout: 20000, what: 'its first frame' });
    const rules = await env.sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules().then((r) => r.filter((x) => x.action.requestHeaders).length));
    expect(rules === 0, 'no Referer rule is left over', { rules });
    return { rows: seen.map((r) => [r.name, r.pill].filter(Boolean).join(' | ')) };
  },

  async faststall(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/stream.html?manifest=/hang/hls/master.m3u8`);
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /HLS 720p/, 20000);
    await press(dock, '#dcGo');
    // #dcBusy always holds its text; what changes is whether it shows.
    await until(() => dock.locator('#dcBusy').isVisible(), { what: 'the button replaced by "copying"' });
    const copies = await env.sw.evaluate(() => chrome.storage.session.get('jobs').then((r) => Object.values(r.jobs || {}).filter((j) => j.direct).length));
    expect(copies === 1, 'one copy should run', { copies });
    const warn = await waitText(dock, '#jobs', /may be faulty/, 45000);
    await pressLoc(dock, dock.locator('#jobs .job .actions .btn', { hasText: 'Cancel' }).first(), 'Cancel');
    const after = await waitText(dock, '#jobs', /cancelled/);
    await waitText(dock, '#jobs', /copy again/i);
    await sleep(1500);
    const phase = await env.sw.evaluate(() => chrome.storage.session.get('jobs').then((r) => Object.values(r.jobs || {}).find((j) => j.direct)?.phase));
    expect(phase === 'cancelled', 'the copy should stay cancelled', { phase });
    return { warn: warn.slice(0, 80), after: after.slice(0, 60) };
  },

  // A player that re-requests its manifest with a fresh token every 400 ms:
  // one source, not a growing, reshuffling list.
  async churn(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/stream.html?manifest=/media/hls/master.m3u8&churn=1`);
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /HLS 720p/, 20000);
    const seen = new Set();
    for (let i = 0; i < 12; i++) {
      seen.add(await text(dock, '#dcTitle'));
      await sleep(500);
    }
    const rows = await dock.locator('#dcRows .src').count();
    expect(seen.size === 1 && rows === 0, 'the direct copy should stay one stable source', { seen: [...seen], rows });
    return { title: [...seen][0] };
  },

  // Two sources for one player: both offered as rows, best first, and the
  // second copies on its own.
  async sources(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/stream.html?manifest=/media/hls/master.m3u8&manifest=/media/dash/manifest.mpd`);
    const dock = await activate(env, page);
    const title = await waitText(dock, '#dcTitle', /2 copies found/, 20000);
    const rows = await dock.locator('#dcRows .src').allTextContents();
    expect(rows.length === 2 && /best/.test(rows[0]), 'two rows, best first', { rows });
    const since = Date.now();
    await pressLoc(dock, dock.locator('#dcRows .src').nth(1).locator('.btn'), 'second source');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const { file } = await newDownload(env, since);
    const a = analyze(file);
    checkFile(a, { duration: 16 });
    return { title, rows: rows.map((r) => r.replace(/\s+/g, ' ').slice(0, 40)), duration: a.duration };
  },

  // A feed that loads every clip's streams (X, TikTok): each card is offered
  // its own clip's copy and nothing else, a clip whose stream was never seen
  // is offered none, and every copy has its sound although the site sends
  // picture and sound apart.
  async feedcopies(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/xfeed.html`);
    await until(() => vid(page, () => [...document.querySelectorAll('video')].filter((v) => v.readyState >= 2).length === 6), { what: 'six clips playing' });
    const dock = await activate(env, page);
    const want = { 'Alpha post': [/^HLS 720p · 0:10$/, 10, 0], 'Bravo post': [/^HLS 720p · 0:10$/, 10.1, 0.5], 'Delta post': [/^HLS 720p · 0:12$/, 12, 0.5], 'Echo post': [/^MP4 720p · 0:11$/, 11, 0], 'Foxtrot post': [/^MP4 720p · 0:13$/, 13, 0.5] };
    const facts = {};
    for (const [name, [label, duration, phase]] of Object.entries(want)) {
      await openCardNamed(dock, name);
      const title = await waitText(dock, '#dcTitle', label, 20000);
      // The list has followed the card as it opened: its copy can be pressed
      // without scrolling, with the finished ones listed in the strip below.
      await until(() => dock.evaluate(() => document.getElementById('dcGo').getBoundingClientRect().bottom <= document.getElementById('scroll').getBoundingClientRect().bottom), { timeout: 3000, what: `${name}: its Download button in view` });
      const since = Date.now();
      await press(dock, '#dcGo');
      await waitText(dock, '#jobs', /Saved/, 60000);
      const { file } = await newDownload(env, since);
      const a = analyze(file);
      // The first flash tells which picture it is: whole seconds or halves.
      const first = flashes(file)[0] % 1;
      expect(a.streams.some((s) => s.type === 'audio') && a.beeps > 5, `${name}: the copy has its sound`, { a });
      expect(Math.abs(a.duration - duration) < 0.3 && Math.abs(first - phase) < 0.1, `${name}: the copy is its own clip`, { duration: a.duration, first, want: duration });
      facts[name] = `${title} -> ${a.duration.toFixed(1)}s`;
      await sleep(1200);
    }
    await openCardNamed(dock, 'Hotel post');
    await sleep(4000);
    const none = await dock.evaluate(() => document.getElementById('dc').hidden);
    expect(none, 'a clip whose stream was not seen is offered no other', { title: await text(dock, '#dcTitle') });
    return facts;
  },

  async fastdash(env) {
    return fastpath(env, '/stream.html?manifest=/media/dash/manifest.mpd', /DASH 720p/, 16);
  },

  // With Tags and cover in video files off, a copy is the site's file, byte
  // for byte; with it on (every other copy here) it carries the page link.
  async fastfile(env) {
    await setSetting(env, 'media', 'videoTags', false);
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /Video file/, 20000);
    const since = Date.now();
    await press(dock, '#dcGo');
    const { file, bytes } = await newDownload(env, since);
    const source = statSync(fileURLToPath(new URL('./media/sync20.mp4', import.meta.url))).size;
    const media = await env.sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.media);
    expect(bytes === source, `downloaded ${bytes} bytes, source is ${source}`, { file, media });
    return { bytes };
  },

  // ---------------------------------------------------------- v1.4: sound

  // A music page's player gets a card of its own (AUDIO, sound-only Outputs),
  // and its file is copied as it is: the MP3 stays the site's MP3, named
  // Artist - Title, with title, artist, album, link and cover written in,
  // and the cover saved beside it, cropped square.
  async soundfile(env) {
    await watchNames(env);
    await setSetting(env, 'media', 'coverFile', true);
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/sound.html`);
    await page.evaluate(() => player.play());
    const dock = await activate(env, page);
    const card = await openCardNamed(dock, 'Night Drive');
    const pills = (await card.locator('.card-meta .pill').allTextContents()).map((x) => x.trim());
    expect(pills.includes('AUDIO'), 'the card says AUDIO', { pills });
    const outs = await dock.evaluate(() => [...document.getElementById('size').options].map((o) => o.value));
    expect(outs.includes('a-src') && outs.includes('a-mp3') && !outs.includes('1080'), 'its Output offers sound only', { outs });
    await waitText(dock, '#dcSaveAs', /Kaleo Vance - Night Drive\.mp3/, 20000);
    const since = Date.now();
    await press(dock, '#dcGo');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const got = await downloadsSince(env, since, 2);
    const names = await askedNames(env);
    const song = got.find((d) => d.kind === 'mp3');
    const cover = got.find((d) => d.kind === 'jpg');
    expect(song && cover, 'the song and its cover are saved', { got });
    expect(names.some((n) => n.endsWith('/Kaleo Vance - Night Drive.mp3')) && names.some((n) => n.endsWith('/Kaleo Vance - Night Drive.jpg')), 'named Artist - Title, the cover beside it', { names });
    const { tags, cover: inside } = tagsOf(song.file);
    expect(tags.title === 'Night Drive' && tags.artist === 'Kaleo Vance' && tags.album === 'Lanterns' && inside, 'title, artist, album and cover in the file', { tags, inside });
    expect(tags.comment?.startsWith(`${env.base}/sound.html`), 'the page link in the file', { tags });
    // The sound is the site's, byte for byte, after the tag put in front.
    const bytes = readFileSync(song.file);
    const tagLen = 10 + ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9]);
    const source = readFileSync(MEDIA('sound/song.mp3'));
    expect(bytes.subarray(tagLen).equals(source), 'the MP3 is the site’s own, untouched', { tagLen, size: bytes.length, source: source.length });
    const art = probe(cover.file).streams[0];
    expect(art.width === art.height && art.width === 720, 'the wide cover is cropped square', { art });
    return { names, tags };
  },

  // Output MP3 on an M4A: encoded once as MP3, the whole song, tagged.
  async soundmp3(env) {
    await watchNames(env);
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/sound.html?src=/media/sound/song.m4a`);
    await page.evaluate(() => player.play());
    const dock = await activate(env, page);
    await openCardNamed(dock, 'Night Drive');
    await waitText(dock, '#dcSaveAs', /\.m4a/, 20000);
    await dock.selectOption('#size', 'a-mp3');
    await waitText(dock, '#dcSaveAs', /Kaleo Vance - Night Drive\.mp3/);
    const since = Date.now();
    await press(dock, '#dcGo');
    await waitText(dock, '#jobs', /Saved/, 90000);
    const song = await downloadOf(env, since, 'mp3');
    const p = probe(song.file);
    expect(p.streams.some((x) => x.type === 'audio' && x.codec === 'mp3') && Math.abs(p.duration - 40) < 0.3, 'the whole song as MP3', { p });
    const { tags } = tagsOf(song.file);
    expect(tags.title === 'Night Drive' && tags.artist === 'Kaleo Vance', 'tagged', { tags });
    const b = beeps(song.file);
    expect(b.length >= 38, 'every second of it', { beeps: b.length });
    await sleep(1500);
    const names = await askedNames(env);
    expect(names.length === 1 && names[0].endsWith('/Kaleo Vance - Night Drive.mp3'), 'one file, the cover only inside it', { names });
    return { duration: p.duration, beeps: b.length };
  },

  // A player that streams its sound through Media Source: no file to copy,
  // so its pieces are caught. The file is the site's AAC as an M4A, all
  // 40 s, tagged, the cover beside it.
  async soundcatch(env) {
    await watchNames(env);
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/sound.html?mse=1`);
    await until(() => page.evaluate(() => player.readyState >= 1 && player.duration > 30), { what: 'the sound loaded' });
    const dock = await activate(env, page);
    await openCardNamed(dock, 'Night Drive');
    const since = Date.now();
    await startCatching(dock);
    await waitText(dock, '#jobs', /Saved/, 90000);
    const song = await downloadOf(env, since, 'mp4');
    await sleep(1500);
    const names = await askedNames(env);
    expect(names.length === 1 && names[0].endsWith('/Kaleo Vance - Night Drive.m4a'), 'one M4A named Artist - Title', { names });
    const p = probe(song.file);
    const audio = p.streams.filter((x) => x.type === 'audio');
    const picture = p.streams.filter((x) => x.type === 'video' && x.codec !== 'mjpeg' && x.codec !== 'png');
    expect(audio.length === 1 && audio[0].codec === 'aac' && !picture.length, 'only the sound, AAC', { p });
    expect(Math.abs(p.duration - 40) < 0.5, 'all 40 s', { p });
    const b = beeps(song.file);
    expect(b.length >= 38, 'every second of it', { beeps: b.length });
    expect(tagsOf(song.file).tags.artist === 'Kaleo Vance', 'tagged', tagsOf(song.file));
    return { duration: p.duration, beeps: b.length };
  },

  // SoundCloud's way: the <audio> plays an HLS stream of sound alone through
  // Media Source. That stream is the card's own copy (it once sat under Also
  // found, "not matched to a video"), saved whole as an M4A in one go.
  async soundstream(env) {
    await watchNames(env);
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/sound.html?hls=1`);
    await until(() => page.evaluate(() => window.loadedAll === true && player.duration > 30), { what: 'the stream loaded' });
    await page.evaluate(() => player.play());
    const dock = await activate(env, page);
    await openCardNamed(dock, 'Night Drive');
    await waitText(dock, '#dcSaveAs', /Kaleo Vance - Night Drive\.m4a/, 20000);
    const apart = await dock.evaluate(() => { const l = document.getElementById('loose'); return l && !l.hidden ? document.getElementById('looseN').textContent : ''; });
    expect(!apart, 'nothing left under Also found', { apart });
    const since = Date.now();
    await press(dock, '#dcGo');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const song = await downloadOf(env, since, 'mp4');
    await sleep(1500);
    const names = await askedNames(env);
    expect(names.length === 1 && names[0].endsWith('/Kaleo Vance - Night Drive.m4a'), 'one M4A named Artist - Title', { names });
    const p = probe(song.file);
    expect(p.streams.length === 1 && p.streams[0].codec === 'aac' && Math.abs(p.duration - 40) < 0.5, 'the whole song, its sound as sent', { p });
    const b = beeps(song.file);
    expect(b.length >= 38, 'every second of it', { beeps: b.length });
    expect(tagsOf(song.file).tags.artist === 'Kaleo Vance', 'tagged', tagsOf(song.file));
    return { duration: p.duration, beeps: b.length };
  },

  // A sound with no player on the page (new Audio()) gets a card too; a 2 s
  // blip never does.
  async hiddenaudio(env) {
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/sound.html?hidden=/media/sound/song.m4a&blip=1`);
    await page.evaluate(() => Promise.all([player.play(), blip.play()]));
    const dock = await activate(env, page);
    await openCardNamed(dock, 'Night Drive');
    await waitText(dock, '#dcSaveAs', /\.m4a/, 20000);
    await sleep(6000);
    const cards = await dock.locator('#cards .card').count();
    expect(cards === 1, 'one card: the song, not the blip', { cards });
    return { cards };
  },

  // A video's Output set to only its sound. The copy keeps the sound alone
  // as it was sent (AAC in an M4A, every sample); a caught stream does too.
  async audioonly(env) {
    await watchNames(env);
    const page = await openPlayer(env, '/play.html?src=sync20.mp4');
    const dock = await activate(env, page);
    await waitText(dock, '#dcTitle', /Video file/, 20000);
    await dock.selectOption('#size', 'a-src');
    await waitText(dock, '#dcSaveAs', /\.m4a/);
    const since = Date.now();
    await press(dock, '#dcGo');
    await waitText(dock, '#jobs', /Saved/, 60000);
    const copy = await downloadOf(env, since, 'mp4');
    const names = await askedNames(env);
    expect(names.some((n) => n.endsWith('.m4a')), 'saved as an M4A', { names });
    const src = probe(MEDIA('sync20.mp4')).streams.find((x) => x.type === 'audio');
    const got = probe(copy.file);
    const a = got.streams.filter((x) => x.type === 'audio');
    expect(a.length === 1 && a[0].codec === 'aac' && a[0].frames === src.frames && !got.streams.some((x) => x.codec === 'h264'), 'only the sound, every sample copied', { got, src });
    await page.close();

    // Caught from Media Source as an MP3, on a page like YouTube Music: the
    // tab's title is the site's, the track's own is in the Media Session.
    // Before the fix this saved as "Into the Night | Tune Site.mp4".
    const page2 = await env.ctx.newPage();
    await page2.goto(`${env.base}/mse.html?meta=1`);
    await until(() => vid(page2, () => window.mseReady === true), { what: 'MSE ready' });
    const dock2 = await activate(env, page2);
    await waitText(dock2, '#statusText', /Ready/);
    await dock2.selectOption('#size', 'a-mp3');
    const since2 = Date.now();
    await startCatching(dock2);
    await waitText(dock2, '#statusSub', /The site’s own sound/);
    // A clip short enough to be an ad saves by itself once played out, or at Max.
    // Muted (by the viewer, or by Max while it fills), the name stays the
    // track's: it once fell back to the site's for as long as Max ran, and
    // the file was "Chase Atlantic - YouTube Music.mp3".
    await vid(page2, () => { document.getElementById('v').muted = true; });
    await sleep(3000);
    const during = await dock2.inputValue('#name');
    await vid(page2, () => { document.getElementById('v').muted = false; });
    expect(during === 'Into the Night', 'muted, the name stays the track’s', { during });
    await pressMax(dock2);
    await vid(page2, () => window.releaseRest());
    await waitText(dock2, '#jobs', /Saved/, 90000);
    const caught = await downloadOf(env, since2, 'mp3');
    const p2 = probe(caught.file);
    expect(p2.streams.filter((x) => x.type === 'audio' && x.codec === 'mp3').length === 1 && !p2.streams.some((x) => x.codec === 'h264') && Math.abs(p2.duration - 24) < 0.5, 'the caught stream, its sound alone, as MP3', { p2 });
    await sleep(1500);
    const names2 = await askedNames(env);
    expect(names2.length === 1 && names2[0].endsWith('/Test Band - Into the Night.mp3'), 'named Artist - Title from the player, one file', { names2 });
    const { tags: t2, cover: in2 } = tagsOf(caught.file);
    expect(t2.title === 'Into the Night' && t2.artist === 'Test Band' && in2, 'the track’s own title, its artist and cover inside', { t2, in2 });
    return { copied: a[0].frames, caught: p2.duration, name: names2[0] };
  },

  // ---------------------------------------------------------- v1.4: images

  // A page of pictures opens "Images on this page"; icons wait behind
  // "+N small". Saving them all puts the original of each (srcset's
  // largest, the linked file, the lazy one under a cover, the background)
  // in a folder of the page's own, the page link written in.
  async images(env) {
    await watchNames(env);
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/images.html`);
    const dock = await activate(env, page);
    await until(() => dock.evaluate(() => { const b = document.getElementById('imgs'); return !b.hidden && b.classList.contains('open'); }), { timeout: 20000, what: 'the images section, open' });
    await waitText(dock, '#iSmall', /\+ 3 small/, 20000);
    const big = await until(async () => { const k = await dock.locator('#igrid .itile:not(.small)').count(); return k >= 7 && k; }, { timeout: 20000, what: 'seven images' });
    // Download all is at the top: nothing to pick, nothing to scroll to.
    await waitText(dock, '#iAll', /Download all 7/);
    await waitText(dock, '#iTo', new RegExp(`RedDot › 127\\.0\\.0\\.1 ${today()}`));
    const since = Date.now();
    await press(dock, '#iAll');
    const got = await downloadsSince(env, since, 7, 90000);
    const names = await askedNames(env);
    expect(names.length === 7 && names.every((x) => x.includes(`/127.0.0.1 ${today()}/`)), 'all in a folder of the page’s own', { names });
    const dims = got.filter((d) => d.kind !== 'svg').map((d) => { const x = probe(d.file).streams[0] || {}; return `${x.width}x${x.height}`; });
    for (const want of ['1600x1000', '1800x1200', '1200x800', '1400x700', '900x600', '300x200']) expect(dims.includes(want), `the original ${want} is saved`, { dims, names });
    expect(got.some((d) => d.kind === 'svg'), 'the drawing is saved as SVG', { got });
    const beach = got.find((d) => d.kind === 'jpg' && probe(d.file).streams[0]?.width === 1600);
    expect(readFileSync(beach.file).includes(env.base), 'the page link is in the file', {});
    const webp = got.find((d) => d.kind === 'webp');
    expect(webp && readFileSync(webp.file).equals(readFileSync(MEDIA('img/pic.webp'))), 'a WebP with no room for tags is the site’s bytes', { webp });
    expect(names.some((x) => x.endsWith('/Beach at sunset.jpg')) && names.some((x) => x.endsWith('/The pier at dawn.jpg')), 'named by their alt text', { names });
    await until(() => dock.evaluate(() => document.querySelectorAll('#igrid .itile.done').length >= 7), { timeout: 15000, what: 'every saved tile ticked' });
    // One tile is its own save button: into RedDot itself, ✓ again after.
    const tile = dock.locator('#igrid .itile[title*="Beach at sunset"]');
    const since2 = Date.now();
    await tile.click();
    await downloadsSince(env, since2, 1, 30000);
    const one = await askedNames(env);
    expect(one.length === 1 && one[0] === 'RedDot/Beach at sunset.jpg', 'a tile saves its picture into RedDot itself', { one });
    await until(() => tile.evaluate((b) => b.classList.contains('done') && !b.classList.contains('busy')), { timeout: 15000, what: 'the tile ticked' });
    return { big, dims, names: names.map((x) => x.split('/').pop()) };
  },

  // Hover mode over a picture: an outline and a Save chip. A click on the
  // picture is still the page's; the chip saves the original, into RedDot.
  async imagehover(env) {
    await watchNames(env);
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/images.html`);
    await page.bringToFront();
    const tabId = await env.sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
    await env.sw.evaluate((id) => globalThis.__reddot.setHover(id, true), tabId);
    await dockOf(page);
    const c = await centerOf(page, '#srcset');
    await page.mouse.move(c.x - 30, c.y - 30);
    await page.mouse.move(c.x, c.y, { steps: 5 });
    const box = await until(() => page.evaluate(() => document.querySelector('reddot-imgsave')?.dataset.box || null), { what: 'the outline on the picture' });
    await page.mouse.click(c.x, c.y);
    expect((await page.evaluate(() => window.clicks)) === 1, 'the page still gets the click', {});
    const [left, top, width] = box.split(',').map(Number);
    const since = Date.now();
    await page.mouse.move(left + width - 30, top + 21, { steps: 3 });
    await page.mouse.click(left + width - 30, top + 21);
    const one = await downloadOf(env, since, 'jpg');
    const names = await askedNames(env);
    expect(names.length === 1 && names[0] === 'RedDot/Beach at sunset.jpg', 'one image saves to RedDot itself, by its alt text', { names });
    const x = probe(one.file).streams[0];
    expect(x.width === 1600, 'the srcset’s largest, not what is shown', { x });
    return { box, names };
  },

  // Right-click: the item shows over a picture, even one under a cover
  // layer, and saves the one under the pointer. A site that blocks the menu
  // gets it back with Shift.
  async imagectx(env) {
    await watchNames(env);
    await env.sw.evaluate(() => {
      globalThis.__menu = [];
      const real = chrome.contextMenus.update.bind(chrome.contextMenus);
      chrome.contextMenus.update = (id, props, ...rest) => {
        if (id === 'reddot-image') globalThis.__menu.push(props.visible);
        return real(id, props, ...rest);
      };
    });
    const page = await env.ctx.newPage();
    await page.goto(`${env.base}/images.html?nomenu=1`);
    await page.bringToFront();
    await sleep(500);
    const c = await centerOf(page, '#lazy');
    await page.mouse.click(c.x, c.y, { button: 'right' });
    expect((await page.evaluate(() => window.blocked)) === 1, 'the site takes a plain right-click', {});
    await until(() => env.sw.evaluate(() => globalThis.__menu.at(-1) === true), { what: 'the item shown over the covered picture' });
    const tab = await env.sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]);
    const since = Date.now();
    await env.sw.evaluate((t) => globalThis.__reddot.pressImageItem({ menuItemId: 'reddot-image', frameId: 0, pageUrl: t.url }, t), tab);
    const one = await downloadOf(env, since, 'jpg');
    const x = probe(one.file).streams[0];
    expect(x.width === 1200, 'the lazy original under the cover', { x, names: await askedNames(env) });
    await page.keyboard.down('Shift');
    await page.mouse.click(c.x, c.y, { button: 'right' });
    await page.keyboard.up('Shift');
    expect((await page.evaluate(() => window.blocked)) === 1, 'Shift + right-click is the browser’s, not the site’s', {});
    await page.mouse.click(8, 8, { button: 'right' });
    await until(() => env.sw.evaluate(() => globalThis.__menu.at(-1) === false), { what: 'the item hidden off a picture' });
    return { menu: await env.sw.evaluate(() => globalThis.__menu) };
  },

  // Settings, Audio & images: its controls write the settings, and the two
  // new file-name lists show examples of their own.
  async mediasettings(env) {
    const id = new URL(env.sw.url()).host;
    const hub = await env.ctx.newPage();
    const errors = [];
    hub.on('pageerror', (e) => errors.push(e.message));
    hub.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await hub.goto(`chrome-extension://${id}/hub/hub.html#set`);
    await waitText(hub, '[data-names="audio"] .nex', /Kaleo Vance - Night Drive\.m4a/);
    await waitText(hub, '[data-names="image"] .nex', /Beach at sunset\.jpg/);
    await hub.click('[data-seg="media.sound"] [data-v="mp3"]');
    await hub.click('[data-set="media.coverFile"]'); // off by default: this turns it on
    await hub.click('[data-seg="media.image"] [data-v="png"]');
    const set = await until(
      () => env.sw.evaluate(async () => { const s = (await chrome.storage.local.get('settings')).settings || {}; return s.media?.sound === 'mp3' && s.media?.coverFile === true && s.media?.image === 'png' && JSON.stringify(s.media); }),
      { what: 'the settings written' },
    );
    await hub.click('[data-names="audio"] [data-add]');
    await hub.click('.pop [data-act="album"]');
    await waitText(hub, '[data-names="audio"] .nex', /Kaleo Vance - Night Drive - Lanterns\.m4a/);
    const audio = await env.sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings.save.audio);
    expect(JSON.stringify(audio) === '["artist","name","album"]', 'the audio name list is kept', { audio });
    expect(errors.length === 0, 'no errors on the hub page', { errors });
    return { set, audio };
  },
};

async function fastpath(env, path, label, duration) {
  const page = await env.ctx.newPage();
  await page.goto(`${env.base}${path}`);
  const dock = await activate(env, page);
  const found = await waitText(dock, '#dcTitle', label, 20000);
  const since = Date.now();
  await press(dock, '#dcGo');
  await waitText(dock, '#jobs', /Saved/, 60000);
  const { file } = await newDownload(env, since);
  const a = analyze(file);
  checkFile(a, { duration });
  return { found, duration: a.duration, sync: a.syncMedian };
}

// ------------------------------------------------------------ main

// Each scenario has a browser, profile, servers and downloads of its own, so
// LANES=2 or 3 runs several side by side. One at a time is the default: on
// the 6-core PC this is built on, 3 lanes failed 12 scenarios that pass
// alone (the worker's 10 s limit for opening a recording ran out under the
// load), so lanes trade accuracy for time there. The QUIET ones film the page
// and then count its frames or measure its sync; with lanes they run alone,
// after the rest. A new scenario that films and counts frames joins QUIET.
const QUIET = new Set(['smooth', 'phone', 'nodl', 'timeline', 'speed', 'stall', 'redirect', 'newtab', 'inlinead', 'trim', 'midstart', 'multi', 'reel', 'closetab', 'crossorigin']);
const LANES = Math.max(1, Number(process.env.LANES) || 1);

async function runOne(name) {
  const t0 = Date.now();
  let env = null;
  let r;
  try {
    if (!scenarios[name]) throw new Error('no scenario by that name');
    env = await setup(); // a browser that fails to start fails this scenario, not the run
    r = { name, ok: true, facts: await scenarios[name](env) };
  } catch (e) {
    r = { name, ok: false, error: e.message, logs: env?.logs.slice(-25) || [] };
  } finally {
    await env?.close();
  }
  r.secs = (Date.now() - t0) / 1000;
  // Printed whole when done, so lanes never interleave a scenario's lines.
  if (r.ok) console.log(`PASS ${name} (${r.secs.toFixed(1)} s)`, JSON.stringify(r.facts));
  else console.log(`FAIL ${name} (${r.secs.toFixed(1)} s): ${r.error}${r.logs.length ? `\n${r.logs.join('\n')}` : ''}`);
  return r;
}

async function inLanes(list, lanes) {
  const queue = [...list];
  const out = [];
  const lane = async () => {
    while (queue.length) out.push(await runOne(queue.shift()));
  };
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, lane));
  return out;
}

const pick = process.argv.slice(2);
const names = pick.length ? pick : Object.keys(scenarios);
const t0 = Date.now();
const results = [...(await inLanes(names.filter((n) => !QUIET.has(n)), LANES)), ...(await inLanes(names.filter((n) => QUIET.has(n)), 1))];
const failed = results.filter((r) => !r.ok);
const slow = [...results].sort((a, b) => b.secs - a.secs).slice(0, 8);
console.log(`\nslowest: ${slow.map((r) => `${r.name} ${r.secs.toFixed(0)} s`).join(', ')}`);
console.log(`${results.length - failed.length}/${results.length} scenarios passed in ${((Date.now() - t0) / 60000).toFixed(1)} min (${LANES} lane${LANES > 1 ? 's' : ''}, quiet ones alone)`);
process.exit(failed.length ? 1 : 0);
