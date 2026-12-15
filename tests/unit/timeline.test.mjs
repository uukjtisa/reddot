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
