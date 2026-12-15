// A recording in hundreds of pieces draws as a few; nearby rough parts and
// holes read as one (the 2026-12-15 freeze: 350 one-second parts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coarse, coarsePoints } from '../../extension/kit/ranges.js';
import { Timeline } from '../../extension/content/timeline.js';

test('coarse merges pieces closer than one bar step', () => {
  const pieces = Array.from({ length: 350 }, (_, i) => [i * 2, i * 2 + 1.9]);
  assert.equal(coarse(pieces, 700).length, 1);
  assert.deepEqual(coarse([[0, 1], [50, 60]], 100), [[0, 1], [50, 60]]);
  assert.equal(coarsePoints(Array.from({ length: 300 }, (_, i) => i * 0.1), 600).length, 30);
});

const FPS = 1 / 30;
function record(tl, from, to) {
  const run = tl.begin(from);
  for (let t = from + FPS; t < to - 1e-9; t += FPS) tl.extend(run, t);
  tl.close(run);
  return run;
}

test('one-second pieces with short holes are one gap; far ones stay apart', () => {
  const tl = new Timeline();
  for (let i = 0; i < 40; i++) record(tl, i, i + 0.4);
  record(tl, 40, 50);
  record(tl, 60, 70);
  const gaps = tl.summary(70).gaps;
  assert.equal(gaps.length, 2, JSON.stringify(gaps));
});

test('rough seconds a few seconds apart are one rough part', () => {
  const tl = new Timeline();
  const run = record(tl, 0, 60);
  for (const s of [3, 5, 9, 14, 20]) tl.markRough(run, s, s + 1);
  tl.markRough(run, 45, 46);
  assert.deepEqual(tl.rough(), [[3, 21], [45, 46]]);
});
