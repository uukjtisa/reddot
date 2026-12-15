import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Timeline } from '../../extension/content/timeline.js';

const FPS = 1 / 30;
function record(tl, from, to) {
  const run = tl.begin(from);
  for (let t = from + FPS; t < to - 1e-9; t += FPS) tl.extend(run, t);
  tl.close(run);
  return run;
}

test('one pass covers the whole video and reports complete', () => {
  const tl = new Timeline();
  record(tl, 0, 10);
  const s = tl.summary(10);
  assert.equal(s.gaps.length, 0);
  assert.ok(s.complete);
  assert.ok(Math.abs(s.recorded - 10) < 0.05);
});

test('skip ahead leaves a gap, rewinding into it fills it', () => {
  const tl = new Timeline();
  record(tl, 0, 5);
  record(tl, 9, 20);
  let s = tl.summary(20);
  assert.equal(s.gaps.length, 1);
  assert.ok(Math.abs(s.gaps[0][0] - 5) < 0.05 && Math.abs(s.gaps[0][1] - 9) < 0.05);
  // Rewind to 5:00 and play until frames are already held at 9:00.
  const run = tl.begin(5);
  let t = 5;
  while (!tl.covers(t + FPS)) {
    t += FPS;
    tl.extend(run, t);
  }
  tl.close(run);
  s = tl.summary(20);
  assert.equal(s.gaps.length, 0, JSON.stringify(s.gaps));
  assert.ok(s.complete);
});

test('frames already held are reported as covered, new ones are not', () => {
  const tl = new Timeline();
  record(tl, 2, 4);
  assert.ok(tl.covers(3));
  assert.ok(tl.covers(2));
  assert.ok(!tl.covers(1.9));
  assert.ok(!tl.covers(4.2));
});

test('spans never overlap and abut runs exactly', () => {
  const tl = new Timeline();
  record(tl, 9, 12);
  const run = tl.begin(5);
  for (let t = 5 + FPS; t < 8.999; t += FPS) tl.extend(run, t);
  tl.close(run);
  const spans = tl.spans();
  assert.equal(spans.length, 2);
  assert.ok(spans[0].end <= spans[1].start + 1e-9);
  assert.ok(Math.abs(spans[0].end - 9) < 0.04);
});

test('state survives serialize and restore (resume after a redirect)', () => {
  const tl = new Timeline();
  record(tl, 0, 3);
  tl.addStall(1.5);
  const copy = new Timeline(JSON.parse(JSON.stringify(tl.serialize())));
  assert.deepEqual(copy.summary(10).covered, tl.summary(10).covered);
  assert.deepEqual(copy.stalls, [1.5]);
  const next = copy.begin(3.2);
  assert.ok(next.id > tl.runs[0].id);
});

test('live streams report recorded time without a total', () => {
  const tl = new Timeline();
  record(tl, 100, 110);
  const s = tl.summary(null);
  assert.equal(s.duration, null);
  assert.equal(s.complete, false);
  assert.equal(s.gaps.length, 0);
});

// ---------------------------------------------------------------- re-pass, rough parts, trim

function recordKeys(tl, from, to, every = 2) {
  const run = tl.begin(from);
  tl.addKey(run, from);
  let lastKey = from;
  for (let t = from + FPS; t < to - 1e-9; t += FPS) {
    tl.extend(run, t);
    if (t - lastKey >= every - 1e-9) {
      tl.addKey(run, t);
      lastKey = t;
    }
  }
  tl.close(run);
  return run;
}

test('a cut widens to key frames and leaves a hole the recorder fills', () => {
  const tl = new Timeline();
  const run = recordKeys(tl, 0, 10);
  const holes = tl.cut(3.1, 4.5);
  assert.equal(holes.length, 1);
  // Key frames every 2 s: the cut runs from 2 (before 3.1) to 6 (after 4.5).
  assert.ok(Math.abs(holes[0][0] - 2) < 0.05 && Math.abs(holes[0][1] - 6) < 0.05, JSON.stringify(holes));
  assert.ok(!tl.covers(2.5) && !tl.covers(5.9));
  assert.ok(tl.covers(1.9) && tl.covers(6.1));
  let s = tl.summary(10);
  assert.equal(s.gaps.length, 1);
  assert.ok(!s.complete);
  // Fill it again from 2 until frames are held.
  const again = tl.begin(2);
  let t = 2;
  while (!tl.covers(t + FPS)) {
    t += FPS;
    tl.extend(again, t);
  }
  tl.close(again);
  s = tl.summary(10);
  assert.equal(s.gaps.length, 0, JSON.stringify(s.gaps));
  assert.ok(s.complete);
  const spans = tl.spans();
  assert.equal(spans.length, 3);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i - 1].end <= spans[i].start + 0.002, JSON.stringify(spans));
  assert.equal(spans[1].run.id, again.id);
  assert.equal(spans[0].run.id, run.id);
  assert.equal(spans[2].run.id, run.id);
});

test('rough marks show until a re-pass replaces them', () => {
  const tl = new Timeline();
  const run = recordKeys(tl, 0, 10);
  tl.markRough(run, 3, 4);
  tl.markRough(run, 4.2, 5); // close enough to read as one
  assert.deepEqual(tl.summary(10).rough.map((r) => r.map((x) => Math.round(x * 10) / 10)), [[3, 5]]);
  tl.cut(3, 5);
  assert.equal(tl.summary(10).rough.length, 0);
  // Survives a save and restore.
  const back = new Timeline(tl.serialize());
  assert.equal(back.summary(10).rough.length, 0);
  assert.ok(!back.covers(3.5));
});

test('a cut with no key frame after it runs to the end of the run', () => {
  const tl = new Timeline();
  recordKeys(tl, 0, 9, 4); // key frames at 0, 4, 8
  tl.cut(8.5, 8.7);
  assert.ok(tl.covers(7.9));
  assert.ok(!tl.covers(8.8));
  // Only one key frame, at the start: the whole run has to go.
  const tl2 = new Timeline();
  recordKeys(tl2, 0, 5, 10);
  tl2.cut(2, 3);
  assert.ok(!tl2.covers(0.5) && !tl2.covers(4.5));
});

test('trim keeps a range, opening on the key frame before it', () => {
  const tl = new Timeline();
  recordKeys(tl, 0, 20);
  const part = tl.spans({ from: 5, to: 9 });
  assert.equal(part.length, 1);
  assert.ok(Math.abs(part[0].start - 4) < 0.05, JSON.stringify(part));
  assert.ok(Math.abs(part[0].end - 9) < 1e-9);
});
