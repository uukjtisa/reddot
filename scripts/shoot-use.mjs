// The README's pictures of RedDot in use, and its banner: the dock recording
// a video, trimming it, several videos on one page, a direct copy, the hover
// tool, the pill and the dock on a phone. Playwright's Chromium with RedDot
// loaded and a throwaway profile, on the demo site in scripts/demo with
// videos ffmpeg draws (scripts/demo/media.mjs): never a real site, a real
// profile or anyone's video. The hub's pictures are scripts/shoot-hub.mjs.
//
//   node scripts/shoot-use.mjs <out-dir> [shot ...]   (npm run shots: docs/screenshots)
//
// Shots: banner dock trim pill multi direct hover call phone (default: all). Each
// one runs on its own; a failed one is named and the rest still run.

import { chromium } from 'playwright-core';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../tests/e2e/server.mjs';
import { activate, dockOf, openCardNamed, press, pressLoc, playTo, sleep, startRecording, until, vid, waitText } from '../tests/e2e/drive.mjs';
import { demoMedia } from './demo/media.mjs';

const EXT = fileURLToPath(new URL('../extension/', import.meta.url)).replace(/[\\/]$/, '');
const DEMO = fileURLToPath(new URL('./demo/', import.meta.url));
const KIT = fileURLToPath(new URL('../extension/kit/', import.meta.url));
const CHROME = process.env.REDDOT_CHROME || join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe');
const OUT = process.argv[2] || join(tmpdir(), 'reddot-shots');
const PICK = process.argv.slice(3);
const PHONE_UA = {
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  userAgentMetadata: { platform: 'Android', platformVersion: '14', architecture: '', model: 'Pixel 8', mobile: true },
};
mkdirSync(OUT, { recursive: true });

const media = demoMedia();
const { server, port } = await serve(0, { site: DEMO, media, mounts: { '/kit/': KIT } });
const base = `http://127.0.0.1:${port}`;
const errors = [];

// A fresh browser and profile per shot: nothing carries over (a recording
// left by one shot would be continued by the next page with the same video).
async function withRedDot(fn, { args = [], ...more } = {}) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'reddot-shoot-use-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: CHROME,
    headless: !process.env.HEADED,
    acceptDownloads: true,
    viewport: { width: 1400, height: 820 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required', ...args],
    ...more,
  });
  try {
    const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 20000 }));
    return await fn({ ctx, sw });
  } finally {
    await ctx.close().catch(() => {});
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

async function open(b, path) {
  const page = await b.ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${path}: ${e.message}`));
  await page.goto(`${base}${path}`);
  return page;
}
const ready = (page, sel = 'video') => until(() => page.evaluate((s) => [...document.querySelectorAll(s)].every((v) => v.readyState >= 2), sel), { what: `${sel} loaded` });
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });
const tabId = (b) => b.sw.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].id);
const sightOn = (page) => until(() => page.evaluate(() => !!document.querySelector('reddot-outline')?.dataset.box), { what: 'the sight on the video' });

// The watch page recording, after a skip ahead: two stretches recorded and
// the gap between them waiting for "go fill". Left playing.
async function recordWatch(b) {
  const page = await open(b, '/watch.html');
  await ready(page);
  const dock = await activate(b, page);
  await waitText(dock, '#statusText', /Ready/);
  await startRecording(dock);
  await vid(page, () => document.querySelector('video').play());
  await playTo(page, 6);
  await vid(page, () => { document.querySelector('video').currentTime = 14; });
  await playTo(page, 21);
  await waitText(dock, '#statusText', /REC/);
  return { page, dock };
}

const SHOTS = {
  // The banner is the real pill: RedDot's dock minimised, taken from the
  // extension itself at 6x on a transparent page, solid surface.
  async banner() {
    const userDataDir = mkdtempSync(join(tmpdir(), 'reddot-shoot-use-'));
    const ctx = await chromium.launchPersistentContext(userDataDir, {
      executablePath: CHROME,
      headless: !process.env.HEADED,
      viewport: { width: 600, height: 300 },
      deviceScaleFactor: 6,
      // The flag, not deviceScaleFactor: the dock is its own frame, and only
      // the flag makes that frame render at 6x (otherwise it is upscaled).
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--force-device-scale-factor=6'],
    });
    try {
      const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 20000 }));
      await sw.evaluate(async () => {
        const { settings = {} } = await chrome.storage.local.get('settings');
        await chrome.storage.local.set({ settings: { ...settings, dock: { ...(settings.dock || {}), surf: 'solid', startMin: true } } });
      });
      const page = await open({ ctx, sw }, '/blank.html');
      const dock = await activate({ ctx, sw }, page);
      await waitText(dock, '#pWhat', /RedDot/);
      await sleep(1200);
      await page.locator('reddot-dock').screenshot({ path: join(OUT, 'banner.png'), omitBackground: true });
    } finally {
      await ctx.close().catch(() => {});
      rmSync(userDataDir, { recursive: true, force: true });
    }
  },

  // Recording, after a skip ahead: the gap it left waits for "go fill".
  dock: () => withRedDot(async (b) => {
    const { page } = await recordWatch(b);
    await shot(page, 'dock');
  }),

  // Trim: a part picked on the recorded bar, ready to save.
  trim: () => withRedDot(async (b) => {
    const { page, dock } = await recordWatch(b);
    await vid(page, () => document.querySelector('video').pause());
    await press(dock, '#trimBtn');
    await until(() => dock.evaluate(() => !document.getElementById('trimctl').hidden), { what: 'trim controls' });
    for (const [sel, v] of [['#tinS', '0:15'], ['#tinE', '0:20']]) {
      await dock.locator(sel).fill(v);
      await dock.locator(sel).press('Enter');
    }
    await waitText(dock, '#actions .btn.primary', /Save part/);
    await sleep(500);
    await shot(page, 'trim');
  }),

  // Minimised to the pill while it records.
  pill: () => withRedDot(async (b) => {
    const { page, dock } = await recordWatch(b);
    await press(dock, '#minBtn');
    await waitText(dock, '#pWhat', /REC/);
    await sleep(1500);
    await shot(page, 'pill');
  }),

  // Three videos on one page, two of them recording at once. They start
  // playing first, as a person would press Record on a playing video.
  multi: () => withRedDot(async (b) => {
    const page = await open(b, '/lesson.html');
    await ready(page);
    const dock = await activate(b, page);
    await waitText(dock, '#listTitle', /· 3/);
    await vid(page, () => Promise.all([document.querySelector('#a').play(), document.querySelector('#b').play()]));
    for (const name of ['Rule 110', 'Game of Life']) {
      const card = await openCardNamed(dock, name);
      await pressLoc(dock, card.locator('#actions .btn.rec'), 'Record');
      await until(async () => /REC/.test(await card.locator('#statusText').textContent()), { what: `${name} recording` });
    }
    await sleep(5000);
    await shot(page, 'multi');
  }),

  // A direct copy of the stream the page plays, part way through.
  direct: () => withRedDot(async (b) => {
    const page = await open(b, '/watch.html?hls=1&slow=1');
    await ready(page);
    const dock = await activate(b, page);
    await waitText(dock, '#dcTitle', /HLS 720p/, 20000);
    await vid(page, () => document.querySelector('video').play());
    await press(dock, '#dcGo');
    const pct = async () => Number(/(\d+)%/.exec(await dock.locator('#jobs .job .pct').first().textContent().catch(() => ''))?.[1] || 0);
    await until(async () => (await pct()) >= 55, { timeout: 60000, every: 150, what: 'the copy past half' });
    await shot(page, 'direct');
  }),

  // Hover mode: a feed preview caught into the dock, the sight on it.
  hover: () => withRedDot(async (b) => {
    const page = await open(b, '/feed.html');
    await until(() => page.evaluate(() => [...document.querySelectorAll('video')].every((v) => v.readyState >= 1)), { what: 'previews loaded' });
    const dock = await activate(b, page);
    await b.sw.evaluate(async (id) => globalThis.__reddot.setHover(id, true), await tabId(b));
    await until(() => dock.evaluate(() => !document.getElementById('hoverbar').hidden), { what: 'hover bar shown' });
    const r = await page.evaluate(() => { const x = document.querySelectorAll('video')[1].getBoundingClientRect(); return { x: x.x + x.width / 2, y: x.y + x.height / 2 }; });
    await page.mouse.move(r.x - 12, r.y);
    await page.mouse.move(r.x, r.y);
    await until(async () => (await dock.locator('#caught > *').count()) >= 1, { what: 'the preview caught' });
    await sightOn(page);
    await sleep(1500);
    await sightOn(page);
    await shot(page, 'hover');
  }),

  // A made-up study call, recording. The browser switches are tests/e2e/call.mjs's:
  // sound goes to a null output (a capture still hears it), and the pinned ID
  // stands in for the click on the icon.
  call: () => withRedDot(async (b) => {
    const page = await b.ctx.newPage();
    page.on('pageerror', (e) => errors.push(`call: ${e.message}`));
    await until(() => b.sw.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).some((x) => x.id === 'reddot-call-page')), { what: 'the call watcher' });
    await page.goto(`http://meet.example:${port}/call.html`);
    await until(() => page.evaluate(() => window.ready), { what: 'the call' });
    let dock = await dockOf(page);
    await press(dock, '#pill');
    await press(dock, '#callAsk .agree');
    await until(() => dock.evaluate(() => !document.getElementById('callGo').disabled), { what: 'Record call' });
    await sleep(700);
    await press(dock, '#callGo');
    await until(() => page.evaluate(() => !document.querySelector('reddot-dock')), { what: 'the dock out of the way' });
    await sleep(6000);
    await b.sw.evaluate(async () => globalThis.__reddot.clickIcon((await chrome.tabs.query({})).find((t) => /call\.html/.test(t.url))));
    dock = await dockOf(page);
    await waitText(dock, '#callStatus', /Recording/);
    await sleep(2500);
    await shot(page, 'call');
  }, {
    ignoreDefaultArgs: ['--mute-audio'],
    args: ['--disable-audio-output', '--allowlisted-extension-id=boecagggcndmfbnfibehpbapanhmgojg', '--host-resolver-rules=MAP meet.example 127.0.0.1'],
  }),

  // The dock on a phone, recording.
  phone: () => withRedDot(async (b) => {
    const page = await b.ctx.newPage();
    page.on('pageerror', (e) => errors.push(`phone: ${e.message}`));
    await page.setViewportSize({ width: 412, height: 915 });
    const cdp = await b.ctx.newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp.send('Emulation.setUserAgentOverride', PHONE_UA);
    await page.goto(`${base}/watch.html`);
    await ready(page);
    const dock = await activate(b, page);
    await waitText(dock, '#statusText', /Ready/);
    await startRecording(dock);
    await vid(page, () => document.querySelector('video').play());
    await playTo(page, 8);
    await shot(page, 'phone-dock');
  }),
};

const failed = [];
try {
  for (const name of PICK.length ? PICK : Object.keys(SHOTS)) {
    try {
      await SHOTS[name]();
      console.log(`shot ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(`FAILED ${name}: ${e.message}`);
    }
  }
} finally {
  server.close();
}
for (const e of errors) console.log(`page error: ${e}`);
process.exit(failed.length || errors.length ? 1 : 0);
