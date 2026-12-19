// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Splitter, withInit } from '../../extension/kit/pieces.js';
import { isText } from '../../extension/kit/sniff.js';
import { merge, uncovered } from '../../extension/kit/ranges.js';
import { Timeline } from '../../extension/content/timeline.js';
import { Catcher } from '../../extension/content/catcher.js';

const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p])));
const box = (type, n, fill = 1) => {
  const size = 8 + n;
  return bytes([size >>> 24, (size >>> 16) & 255, (size >>> 8) & 255, size & 255], type, new Uint8Array(n).fill(fill));
};
const el = (id, n, fill = 1) => bytes(id, [0x40 | (n >> 8), n & 255], new Uint8Array(n).fill(fill));

const INIT = bytes(box('ftyp', 16), box('moov', 300));
const PARTS = [1, 2, 3].map((k) => bytes(box('moof', 50 + k, k), box('mdat', 900 * k, k)));
const MP4 = bytes(INIT, box('sidx', 20), PARTS[0], box('styp', 8), PARTS[1], PARTS[2]);

// Sizes a player might cut a stream in; never in step with its boxes.
function* cuts(u, seed) {
  let x = seed;
  for (let at = 0; at < u.length; ) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const n = 1 + (x % 700);
    yield u.subarray(at, at + n);
    at += n;
  }
}

test('an mp4 stream comes back in whole parts however it was cut', () => {
  for (let seed = 1; seed < 40; seed++) {
    const s = new Splitter('video/mp4; codecs="avc1"');
    const out = [...cuts(MP4, seed)].flatMap((p) => s.push(p));
    assert.deepEqual(out.map((x) => x.kind), ['init', 'part', 'part', 'part']);
    assert.deepEqual(out[0].bytes, INIT);
    out.slice(1).forEach((x, i) => assert.deepEqual(x.bytes, PARTS[i]));
    assert.equal(s.broken, false);
  }
});

test('a webm stream comes back in clusters however it was cut', () => {
  const EBML = el([0x1a, 0x45, 0xdf, 0xa3], 20);
  const segment = bytes([0x18, 0x53, 0x80, 0x67], [0x01, 255, 255, 255, 255, 255, 255, 255]);
  const info = el([0x15, 0x49, 0xa9, 0x66], 30);
  const tracks = el([0x16, 0x54, 0xae, 0x6b], 60);
  const clusters = [500, 20, 900].map((n, i) => el([0x1f, 0x43, 0xb6, 0x75], n, i));
  const all = bytes(EBML, segment, info, tracks, ...clusters);
  for (let seed = 1; seed < 40; seed++) {
    const s = new Splitter('video/webm; codecs="vp9"');
    const out = [...cuts(all, seed)].flatMap((p) => s.push(p));
    assert.deepEqual(out.map((x) => x.kind), ['init', 'part', 'part', 'part']);
    out.slice(1).forEach((x, i) => assert.deepEqual(x.bytes, clusters[i]));
  }
});

test('a half-sent part is forgotten on abort, and nonsense is called broken', () => {
  const s = new Splitter('video/mp4');
  s.push(INIT);
  s.push(PARTS[0].subarray(0, 200));
  s.reset();
  assert.deepEqual(s.push(PARTS[1]).map((x) => x.bytes), [PARTS[1]]);
  s.push(new Uint8Array(64).fill(3));
  assert.equal(s.broken, true);
  assert.equal(withInit(INIT, PARTS[0]).length, INIT.length + PARTS[0].length);
});

test('text is told from a video, whatever its type header says', () => {
  for (const t of ['<HTML><HEAD>', '\n  <!DOCTYPE html><title>No</title>', '<?xml version="1.0"?><Error>', '{"code": 403}', '\u00ef\u00bb\u00bf<html>', 'WEBVTT\n\n00:00.000 --> 00:01.000\nhi']) assert.equal(isText(bytes(t)), true, t);
  for (const b of [INIT, PARTS[0], Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3), bytes('ID3', [3, 0]), bytes([0x47, 0x40, 0]), bytes('RIFF', [1, 0, 0, 0]), bytes('FLV', [1]), new Uint8Array(0)]) assert.equal(isText(b), false);
});

test('ranges: merge joins what touches, uncovered is what is left', () => {
  assert.deepEqual(merge([[5, 6], [1, 2], [2, 3], [9, 9]]), [[1, 3], [5, 6]]);
  assert.deepEqual(merge([[0, 1], [1.1, 2]], 0.15), [[0, 2]]);
  assert.deepEqual(uncovered(0, 10, [[2, 3], [5, 12]]), [[0, 2], [3, 5]]);
  assert.deepEqual(uncovered(0, 4, []), [[0, 4]]);
  assert.deepEqual(uncovered(2, 3, [[1, 4]]), []);
});

test('a still held at the end of a caught run counts for as long as it is shown', () => {
  const t = new Timeline();
  const a = t.begin(0);
  Object.assign(a, { c: 0, h: 720, n: 0 });
  for (let i = 1; i <= 30; i++) t.extend(a, i / 30);
  a.hold = 2;
  const b = t.begin(3);
  Object.assign(b, { c: 0, h: 720, n: 0 });
  for (let i = 1; i <= 30; i++) t.extend(b, 3 + i / 30);
  assert.deepEqual(t.gaps(4), []);
  assert.deepEqual(new Timeline(JSON.parse(JSON.stringify(t.serialize()))).gaps(4), []);
});

test('what a better picture took over leaves the run, and survives saving', () => {
  const t = new Timeline();
  const low = t.begin(0);
  Object.assign(low, { c: 0, h: 360, n: 5, worse: [[4, 1e9]], cuts: [[4, 1e9]] });
  t.extend(low, 8);
  const high = t.begin(4);
  Object.assign(high, { c: 1, h: 720, n: 5 });
  t.extend(high, 12);
  const back = new Timeline(JSON.parse(JSON.stringify(t.serialize())));
  const spans = back.spans().map((x) => [x.run.c, x.start]);
  assert.deepEqual(spans, [[0, 0], [1, 4]]);
  assert.deepEqual(back.runs[0].worse, [[4, 1e9]]);
});

// Frames in the order they are sent: a key frame, then each group's last
// shown frame before the ones shown ahead of it (B-frames).
const frames = (from, groups, key = true) => {
  const out = key ? [{ t: from, key: true }] : [];
  for (let g = 0; g < groups; g++) for (const k of [3, 1, 2]) out.push({ t: from + g * 0.12 + k * 0.04, key: false });
  return out.map((p) => ({ ...p, d: 0.04, data: new Uint8Array(1) }));
};
const placer = () => Object.assign(Object.create(Catcher.prototype), { timeline: new Timeline(), vcfgs: [{ codec: 'avc1', codedWidth: 1280, codedHeight: 720 }], queue: [], placed: [], firstPart: null });

test('a part sent again and longer goes on after the last frame stored, losing none', () => {
  const c = placer();
  const all = [...frames(0, 8), ...frames(1, 8)];
  c.placeVideo(all.slice(0, 11), 0); // cut mid-group
  c.placeVideo(all, 0);
  c.placeVideo(all, 0); // and once more, with nothing new in it
  assert.deepEqual(c.queue.map((p) => p.t), all.map((p) => p.t));
  assert.equal(new Set(c.queue.map((p) => p.r)).size, 1);
});

test('a part sent again from earlier on keeps what came before', () => {
  const c = placer();
  c.placeVideo(frames(1, 4), 0);
  c.placeVideo([...frames(0, 8), ...frames(1, 8)], 0);
  const got = new Set(c.queue.map((p) => p.t));
  for (const p of [...frames(0, 8), ...frames(1, 8)]) assert.ok(got.has(p.t), `frame at ${p.t}`);
});

// A stretch asked for again is called refused after 12 s of the page's own
// time. A background tab whose timers run once a minute must not get there
// on the clock alone (Auto ended with the rest of a 3-hour film missing).
test('a stretch asked for again is refused by page time, not the clock', () => {
  const make = () => Object.assign(Object.create(Catcher.prototype), { again: { from: 100, to: 120, at: 0 }, refused: [], v: { currentTime: 0, buffered: { length: 0 } }, sameSource: () => true, buffersAt: () => false });
  const running = make();
  for (let t = 400; t <= 12000; t += 400) running.checkAgain(t);
  assert.ok(running.again, 'not refused at 12 s');
  for (let t = 12400; t <= 13000; t += 400) running.checkAgain(t);
  assert.equal(running.again, null);
  assert.deepEqual(running.refused, [[100, 120]]);

  const slowed = make();
  for (let t = 60000; t <= 11 * 60000; t += 60000) slowed.checkAgain(t);
  assert.ok(slowed.again, 'eleven slowed checks, eleven minutes by the clock: still waiting');
  assert.deepEqual(slowed.refused, []);
  slowed.checkAgain(12 * 60000);
  slowed.checkAgain(13 * 60000);
  assert.equal(slowed.again, null, 'refused once the page itself has had its turns');
});

// A private window keeps recordings in memory with a limit of its own: the
// card is told when what is still to come will not fit.
test('a private window warns when the rest will not fit', async () => {
  const make = (left, isPrivate = true) => Object.assign(Object.create(Catcher.prototype), {
    session: { key: { duration: 3600 } }, v: { duration: 3600 }, port: {}, sentBytes: 0, rec: 0,
    summary() { return { recorded: this.rec }; },
    request: async () => ({ left, private: isPrivate }),
  });
  const tight = make(500e6);
  await tight.checkRoom(); // the starting point
  tight.rec = 600; tight.sentBytes = 60e6; // 100 kB a second; 3000 s still to come = 300 MB
  await tight.checkRoom();
  assert.equal(tight.room, null, '300 MB still to come fits in 500 MB');
  const full = make(200e6);
  await full.checkRoom();
  full.rec = 600; full.sentBytes = 60e6;
  await full.checkRoom();
  assert.deepEqual(full.room, { need: 300e6, left: 200e6 });
  const normal = make(1e3, false);
  await normal.checkRoom();
  normal.rec = 600; normal.sentBytes = 60e6;
  await normal.checkRoom();
  assert.equal(normal.room, null);
  assert.equal(normal.roomOff, true, 'a normal window is not asked again');
});

