// Screenshots of the dock on the e2e suite's test page and of the hub page
// (computer and phone layouts) with demo data, in Playwright's Chromium with
// RedDot loaded. For checking the look and for the README's pictures: only
// test pages and made-up history, never a real profile or a real site.
//
//   node scripts/shoot-hub.mjs <out-dir>     (npm run shots: docs/screenshots)
//
// Prints every console error the hub logs, and exits 1 if there were any.

import { chromium } from 'playwright-core';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../tests/e2e/server.mjs';

const EXT = fileURLToPath(new URL('../extension/', import.meta.url)).replace(/[\\/]$/, '');
const CHROME = process.env.REDDOT_CHROME || join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe');
const OUT = process.argv[2] || join(tmpdir(), 'reddot-shots');
mkdirSync(OUT, { recursive: true });

// A small gradient picture as a stand-in thumbnail.
const thumb = (a, b) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="160" height="90" fill="url(#g)"/></svg>`)}`;
const now = Date.now();
const HISTORY = [
  ['Pasta in 30 seconds', 'videos.example.com', 134, 48e6, 0.2, false, '#1b2a4a', '#4a2a1b'],
  ['Lecture 3 · Laplace transforms', 'videos.example.com', 3482, 612e6, 3, true, '#13304a', '#0f2a3a'],
  ['Night drive loop', 'videos.example.com', 8, 3e6, 4, true, '#3b0f4a', '#c2185b'],
  ['Street race', 'videos.example.com', 72, 21e6, 26, false, '#2a123a', '#5a1b7a'],
  ['Match highlights', 'videos.example.com', 210, 96e6, 30, true, '#123a1b', '#4ade80'],
  ['Ocean timelapse', 'videos.example.com', 8, 4e6, 70, true, '#0f3a4a', '#22d3ee'],
].map(([name, host, dur, bytes, hAgo, direct, a, b], i) => ({
  id: `demo-${i}`,
  at: now - hAgo * 3600e3,
  title: name,
  name,
  path: `RedDot/${name}.mp4`,
  bytes,
  recorded: dur,
  duration: dur,
  direct,
  host,
  link: `https://${host}/watch/${i}`,
  thumb: thumb(a, b),
}));

const userDataDir = mkdtempSync(join(tmpdir(), 'reddot-shoot-'));
const ctx = await chromium.launchPersistentContext(userDataDir, {
  executablePath: CHROME,
  headless: !process.env.HEADED,
  viewport: { width: 1400, height: 900 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
const errors = [];
async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('timed out');
}
try {
  const sw = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker', { timeout: 20000 }));
  const id = new URL(sw.url()).host;
  await sw.evaluate((h) => chrome.storage.local.set({ history: h }), HISTORY);
  // A fresh update check (on the latest release), so About shows the version
  // row as a user sees it, without a check toast over it.
  await sw.evaluate((v) => chrome.storage.local.set({ update: { checkedAt: Date.now(), current: v, latest: v, available: false, page: 'https://github.com/uukjtisa/reddot/releases/latest' } }), '1.2.0');
  // The dock, recording the test clip.
  const { server, port } = await serve();
  try {
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`dock page: ${e.message}`));
    await page.setViewportSize({ width: 1400, height: 820 });
    await page.goto(`http://127.0.0.1:${port}/play.html?src=sync30.mp4`);
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
    await page.bringToFront();
    await sw.evaluate(async () => {
      const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      await globalThis.__reddot.toggleDock(t.id);
    });
    const frame = await waitFor(() => page.frames().find((f) => f.url().includes('/dock/dock.html')));
    await page.waitForTimeout(1500);
    const rec = await frame.locator('#actions .btn.rec').first().boundingBox();
    if (rec) await page.mouse.click(rec.x + rec.width / 2, rec.y + rec.height / 2);
    await page.evaluate(() => document.querySelector('video').play());
    await page.waitForFunction(() => document.querySelector('video').currentTime >= 9, null, { timeout: 30000 });
    await page.evaluate(() => document.querySelector('video').pause());
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(OUT, 'dock.png') });
    await page.close();
  } finally {
    server.close();
  }
  const shots = [
    ['hub-now', 'now', 1400, 900],
    ['hub-unfinished', 'unf', 1400, 900],
    ['hub-history', 'hist', 1400, 820],
    ['hub-settings', 'set', 1400, 820],
    ['hub-settings-all', 'set', 1400, 2600],
    ['about', 'set/g-about', 900, 860],
    ['phone-unfinished', 'unf', 412, 915],
    ['phone-history', 'hist', 412, 915],
    ['phone-settings', 'set', 412, 915],
    ['phone-appearance', 'set/g-look', 412, 915],
    ['phone-about', 'set/g-about', 412, 1400],
  ];
  for (const [name, hash, w, h] of shots) {
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && errors.push(`${name}: ${m.text()}`));
    page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    await page.setViewportSize({ width: w, height: h });
    // Phone shots are a phone: its user agent and touch, so the hub drops
    // Recording now as it does on a real one (a narrow window keeps it).
    if (name.startsWith('phone-')) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await cdp.send('Emulation.setUserAgentOverride', {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
        userAgentMetadata: { platform: 'Android', platformVersion: '14', architecture: '', model: 'Pixel 8', mobile: true },
      });
    }
    await page.goto(`chrome-extension://${id}/hub/hub.html#${hash}`);
    await page.waitForTimeout(1400);
    await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: false });
    await page.close();
  }
} finally {
  await ctx.close().catch(() => {});
  rmSync(userDataDir, { recursive: true, force: true });
}
console.log(`shots in ${OUT}`);
for (const e of errors) console.log('ERROR', e);
process.exit(errors.length ? 1 : 0);
