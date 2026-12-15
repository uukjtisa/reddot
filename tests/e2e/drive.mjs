// Driving the dock the way a person does, shared by the end-to-end suite
// (run.mjs) and the README screenshots (scripts/shoot-use.mjs): find the
// dock frame, press its buttons with real mouse clicks once they hold still,
// wait for its text, start a recording.

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, { timeout = 15000, every = 200, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${what} (last: ${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

// The dock's frame, once the dock is on screen: it stays invisible until it
// has painted, and a click before that lands on the page underneath.
export async function dockOf(page, timeout = 15000) {
  const frame = await until(() => page.frames().find((f) => f.url().includes('/dock/dock.html')), { timeout, what: 'dock frame' });
  await until(
    () => page.evaluate(() => [...document.querySelectorAll('reddot-dock')].some((h) => getComputedStyle(h).visibility === 'visible')).catch(() => false),
    { timeout, what: 'dock on screen' },
  );
  return frame;
}

export async function activate(env, page) {
  await page.bringToFront();
  await env.sw.evaluate(async () => {
    const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return globalThis.__reddot.toggleDock(t.id);
  });
  return dockOf(page);
}

// A real mouse click at the button's spot on screen, so the test also proves
// the page lets clicks through to the dock. (Playwright's own click refuses:
// its hit test cannot see into an iframe inside a closed shadow root.)
// Both frames get two animation frames first: the dock is an out-of-process
// frame, and right after it resizes Chrome routes clicks with its old
// geometry for a frame or two.
export const frames2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
export async function settle(frame) {
  await frame.page().evaluate(frames2).catch(() => {});
  await frame.evaluate(frames2).catch(() => {});
}

export async function press(frame, sel) {
  return pressLoc(frame, frame.locator(sel).first(), sel);
}

// Round B animates (cards open, the pill grows in): a target is pressed once
// its box holds still across two reads, or the click lands where it was.
// It is scrolled into view first, as a person would: a card that grew (a
// rough-parts box, a saved job) pushes the cards below it out of the list's
// view, and a click there lands outside the dock.
export async function pressLoc(frame, loc, what = 'element') {
  await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  await settle(frame);
  let prev = null;
  const box = await until(async () => {
    const b = await loc.boundingBox();
    const still = b && prev && ['x', 'y', 'width', 'height'].every((k) => Math.abs(b[k] - prev[k]) < 0.5);
    prev = b;
    if (!still) await sleep(80);
    return still && b;
  }, { what: `${what} on screen` });
  await frame.page().mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

// Open a playback card by its name (click its header unless already open).
export async function openCardNamed(dock, name) {
  const card = dock.locator('.card', { hasText: name });
  if (!(await card.evaluate((n) => n.classList.contains('open')).catch(() => false))) await pressLoc(dock, card.locator('.card-head'), `${name} card`);
  await until(() => card.evaluate((n) => n.classList.contains('open')), { what: `${name} card open` });
  return card;
}

export const sessionsOf = (env) => env.sw.evaluate(() => globalThis.__reddot.summaries());

// For presses that resize the dock: press, and press again (up to 3 times)
// only while the effect has not happened. Returns how many presses it took,
// which the scenario reports, so a retry is visible and never silent.
export async function pressUntil(frame, sel, done, what) {
  for (let n = 1; n <= 3; n++) {
    await press(frame, sel);
    try {
      await until(done, { timeout: 2000, what });
      return n;
    } catch {
      /* press again */
    }
  }
  throw new Error(`timed out waiting for ${what} after 3 presses of ${sel}`);
}

export async function text(frame, sel) {
  return (await frame.locator(sel).first().textContent().catch(() => '')) || '';
}

export async function waitText(frame, sel, re, timeout = 15000) {
  let seen = '';
  try {
    return await until(async () => {
      seen = await text(frame, sel);
      return re.test(seen) && seen;
    }, { timeout, what: `${sel} ~ ${re}` });
  } catch (e) {
    throw new Error(`${e.message.split(' (last')[0]}; it read: "${seen}"`);
  }
}

// Record, and wait until the recorder is armed (it reports the paused video).
// Press Record and wait for it to take. A press can miss when the dock grows
// under the pointer (a direct-copy box appearing a moment after it opens);
// that gets one more press. A press the dock DID receive that starts nothing
// is a real failure and is never retried.
export async function startRecording(dock) {
  const presses = () => dock.evaluate(() => globalThis.__reddotDock?.recordPresses || 0);
  for (let n = 1; ; n++) {
    const before = await presses();
    await press(dock, '#actions .btn.rec');
    try {
      await waitText(dock, '#statusText', /Paused|REC/, 4000);
      return;
    } catch (e) {
      if ((await presses()) > before) {
        // Received: it gets the full wait, and no second press.
        await waitText(dock, '#statusText', /Paused|REC/, 11000).catch((e2) => {
          throw new Error(`Record was pressed and received, but nothing started (${e2.message})`);
        });
        return;
      }
      if (n === 2) throw new Error(`Record missed twice: the button moved under the pointer both times (${e.message})`);
    }
  }
}

// Run something in the page; play the first video to a time.
export const vid = (page, fn, arg) => page.evaluate(fn, arg);
export const playTo = (page, t, timeout = 60000) =>
  until(() => vid(page, (x) => document.querySelector('video').currentTime >= x, t), { timeout, every: 100, what: `playback to ${t}s` });
