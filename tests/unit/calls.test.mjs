// Live calls: what one is called, which pages are known to hold them, whose
// law the reminder points at, and the clock a recording is measured with.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callAddress, callLabel, callNames, callTitle, knownSite } from '../../extension/kit/call-sites.js';
import { COUNTRIES, OTHER, guessCountry, lawText, lawUrl } from '../../extension/kit/consent.js';
import { CallClock, RUN_MAX, Runs, SoundLine, Stamp } from '../../extension/sink/call-clock.js';
import { DEFAULTS } from '../../extension/kit/settings.js';

test('a call is never named for what it might be', () => {
  for (const t of ['Zoom Meeting', 'Zoom', 'Messenger', '(2) Messenger', 'Video call', 'Messenger call', 'Meet', 'Meet - abc-defg-hij', 'Google Meet', 'Launch Meeting - Zoom', 'Microsoft Teams', '', null]) {
    assert.equal(callTitle(t, 'https://app.zoom.us/wc/1'), '', String(t));
  }
});

test('a title of its own is kept, without the site around it', () => {
  assert.equal(callTitle('Physics review | Zoom', 'https://app.zoom.us/wc/1'), 'Physics review');
  assert.equal(callTitle('Meet - Thesis group', 'https://meet.google.com/abc-defg-hij'), 'Thesis group');
  assert.equal(callTitle('(3) Family | Microsoft Teams', 'https://teams.microsoft.com/v2/'), 'Family');
});

test('without a title the file gets the picked parts, and the card says where', () => {
  const at = new Date(2026, 11, 19, 15, 42, 10, 571).getTime();
  const n = callNames(DEFAULTS.save, { site: 'zoom.us', at, duration: null });
  assert.equal(n.unnamed, true);
  assert.match(n.file, /zoom\.us.*2026-12-19.*15\.42\.10/);
  assert.equal(callLabel({ ...n, site: 'zoom.us' }), 'Call on zoom.us');
  assert.equal(callLabel({ ...callNames(DEFAULTS.save, { at }), site: '' }), 'Call in an app');
  const typed = callNames(DEFAULTS.save, { typed: 'Org meeting', title: 'x', site: 'zoom.us', at });
  assert.equal(typed.name, 'Org meeting');
  assert.equal(typed.unnamed, false);
});

test('known call sites, and the address of a Zoom call', () => {
  for (const u of ['https://us05web.zoom.us/wc/1234567890/join', 'https://meet.google.com/abc-defg-hij', 'https://www.messenger.com/groupcall/ROOM:1/', 'https://www.facebook.com/messages/t/1']) assert.ok(knownSite(u), u);
  for (const u of ['https://notzoom.us/', 'https://example.com/meet.google.com', 'about:blank', '']) assert.ok(!knownSite(u), u);
  assert.ok(callAddress('https://app.zoom.us/wc/1234567890/join?pwd=x'));
  assert.ok(callAddress('https://app.zoom.us/wc/join/1234567890'));
  assert.ok(!callAddress('https://app.zoom.us/wc/home'));
  assert.ok(!callAddress('https://zoom.us/pricing'));
});

test('the country is guessed from this computer, and never from nothing', () => {
  assert.equal(guessCountry('Asia/Manila', ['en-US']), 'Philippines');
  assert.equal(guessCountry('Asia/Singapore', ['en-US', 'en']), 'Philippines', 'what Windows calls Manila');
  assert.equal(guessCountry('Asia/Singapore', ['en-SG', 'en']), OTHER);
  assert.equal(guessCountry('Europe/Berlin', ['it-IT', 'it']), 'Italy');
  assert.equal(guessCountry('Europe/Berlin', ['en-US']), 'Germany');
  assert.equal(guessCountry('America/New_York', ['en-US']), 'United States');
  assert.equal(guessCountry('America/Toronto', ['en-US']), 'Canada');
  assert.equal(guessCountry('Africa/Nairobi', ['en-GB']), OTHER, 'en-GB is set everywhere');
});

test('every country has an address and a sentence', () => {
  assert.equal(COUNTRIES.length, 22);
  assert.equal(lawUrl('South Korea'), 'https://en.wikipedia.org/wiki/Telephone_call_recording_laws#South_Korea');
  assert.equal(lawText('Philippines'), 'See the law for the Philippines');
  assert.equal(lawText('Ireland'), 'See the law for Ireland');
  assert.doesNotMatch(lawUrl(OTHER), /#/);
});

test('recorded seconds leave pauses and sleep out', () => {
  const c = new CallClock();
  assert.equal(c.at(5), 0, 'nothing before it starts');
  c.start(1000);
  assert.equal(c.at(3000), 2);
  c.pause(3000);
  assert.equal(c.at(9000), 2);
  c.skip(4000); // asleep while paused: the pause already covers it
  c.resume(9000);
  assert.equal(c.at(10000), 3);
  c.skip(5000);
  assert.equal(c.at(16000), 4);
});

test('a stamp is put on our clock by the least late arrival, then held', () => {
  const s = new Stamp();
  assert.equal(s.at(0, 130), 130);
  assert.equal(s.at(1_000_000, 1100), 1100); // 30 ms less late
  s.fix();
  assert.equal(s.at(2_000_000, 2400), 2100, 'a late one is put where it happened');
});

test('late sound is laid end to end; a real hole becomes silence', () => {
  const l = new SoundLine(48000);
  let t = 0;
  for (let i = 0; i < 200; i++) {
    const late = i % 9 === 0 ? 0.09 : 0; // a busy computer
    const p = l.place(480, t + late);
    assert.equal(p.silence, 0);
    assert.equal(p.skip, 0);
    t += 0.01;
  }
  const p = l.place(480, t + 3);
  assert.equal(Math.round(p.silence / 48000), 3);
  assert.ok(Math.abs(p.t - (t + 3)) < 0.001);
});

test('sound that stays behind or ahead is brought back', () => {
  const behind = new SoundLine(48000);
  let silence = 0;
  for (let i = 0; i < 100; i++) silence += behind.place(480, i * 0.01 + (i > 5 ? 0.1 : 0)).silence;
  assert.ok(Math.abs(silence / 48000 - 0.1) < 0.005, `${silence}`);
  const ahead = new SoundLine(48000);
  let skip = 0;
  for (let i = 0; i < 200; i++) skip += ahead.place(480, i * 0.01 + (i > 5 ? -0.1 : 0)).skip;
  assert.ok(skip / 48000 > 0.03 && skip / 48000 < 0.12, `${skip / 48000}`);
});

test('a long call is cut into stretches at key frames, and each holds its last picture', () => {
  const r = new Runs();
  assert.equal(r.frame(0, true).run.id, 1);
  assert.equal(r.frame(RUN_MAX - 1, true).run.id, 1);
  assert.equal(r.frame(RUN_MAX + 2, false).run.id, 1, 'never without a key frame');
  assert.ok(r.full(RUN_MAX + 3));
  const b = r.frame(RUN_MAX + 4, true);
  assert.equal(b.run.id, 2);
  assert.equal(b.q, 0);
  assert.equal(r.sound(RUN_MAX + 3.5).run.id, 1);
  assert.equal(r.sound(RUN_MAX + 4).run.id, 2);
  r.close(RUN_MAX + 10);
  const [x, y] = r.serialize();
  assert.ok(Math.abs(x.last + x.hold - y.start) < 1e-9, 'no gap between them');
  assert.equal(y.hold, 6);
});
