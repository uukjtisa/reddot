// Screenshots of the hub page (computer and phone layouts) with demo data, in
// Playwright's Chromium with RedDot loaded. For checking the look and for the
// README's pictures: made-up history only, never a real profile or a real
// site. The pictures of RedDot in use are scripts/shoot-use.mjs.
//
//   node scripts/shoot-hub.mjs <out-dir>     (npm run shots: docs/screenshots)
//
// Prints every console error the hub logs, and exits 1 if there were any.

import { chromium } from 'playwright-core';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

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

const JOBS = Object.fromEntries(
  [
    { name: 'Lecture 4 · Fourier series', site: 'videos.example.com', phase: 'building', pct: 0.41, thumb: thumb('#13304a', '#0f2a3a') },
    { name: 'videos.example.com · 2026-12-19 · 14.32.05.123 · 1m12s', site: 'videos.example.com', phase: 'downloading', direct: true, pct: 0.62, thumb: thumb('#2a123a', '#5a1b7a') },
    { name: 'Night drive loop', site: 'videos.example.com', phase: 'error', direct: true, message: 'the site refused the copy', again: {}, thumb: thumb('#3b0f4a', '#c2185b') },
  ].map((j, i) => [`demo-job-${i}`, { jobId: `demo-job-${i}`, sessionId: null, kind: j.direct ? 'direct' : 'recording', started: now + i, at: now + 60000, ...j }]),
);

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
  // Saves going on, for the Recordings tab (#unf opens it at Unfinished).
  await sw.evaluate((jobs) => chrome.storage.session.set({ jobs }), JOBS);
  // A fresh update check (on the latest release), so About shows the version
  // row as a user sees it, without a check toast over it.
  await sw.evaluate((v) => chrome.storage.local.set({ update: { checkedAt: Date.now(), current: v, latest: v, available: false, page: 'https://github.com/uukjtisa/reddot/releases/latest' } }), JSON.parse(readFileSync(join(EXT, 'manifest.json'), 'utf8')).version);
  const shots = [
    ['hub-active', 'now', 1400, 900],
    ['hub-unfinished', 'unf', 1400, 900],
    ['hub-history', 'hist', 1400, 820],
    ['hub-settings', 'set', 1400, 820],
    ['hub-settings-all', 'set', 1400, 2600],
    ['about', 'set/g-about', 900, 860],
    ['phone-active', 'now', 412, 915],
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
    // Phone shots are a phone: its user agent and touch, so the hub hides
    // what only a computer has, as it does on a real one.
    if (name.startsWith('phone-')) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await cdp.send('Emulation.setUserAgentOverride', {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
        userAgentMetadata: { platform: 'Android', platformVersion: '14', architecture: '', model: 'Pixel 8', mobile: true },
      });
    }
    await page.goto(`chrome-extension://${id}/hub/hub.html#${hash}`);
    await page.waitForSelector('[data-tab].on', { state: 'attached', timeout: 15000 });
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
