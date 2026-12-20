// Saving in a private window (kit/room.js): files built side by side share
// one allowance of memory there. Two 40-minute saves built at once broke one
// of them (NETWORK_FAILED after the whole build, 2026-12-20); one at a time
// they saved fine. Short ones still go side by side.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimate, copyEstimate, plan, fitsNow, partsFor, cutTimes, partRanges, ROOM, ONE_FILE_MAX } from '../../extension/kit/room.js';
import { partSuffix } from '../../extension/kit/names.js';
import { stateOf, waitingText, watchStill } from '../../extension/kit/processing.js';

const GB = 1e9;
const MB = 1e6;
const job = (jobId, phase, est, more = {}) => ({ jobId, phase, est, mem: true, ...more });

test('a file is estimated from what its recording holds, in its share', () => {
  assert.equal(estimate(0), null);
  assert.equal(estimate(undefined), null);
  assert.equal(estimate(100 * MB), 105 * MB);
  assert.equal(estimate(100 * MB, 0.5), Math.round(52.5 * MB));
  assert.equal(copyEstimate({ size: 300 * MB }), 300 * MB);
  assert.equal(copyEstimate({ duration: 600, bandwidth: 4e6 }), Math.round(600 * 5e5 * 1.05));
  assert.equal(copyEstimate({ duration: 600 }), Math.round(600 * 1e6 * 1.05));
  assert.equal(copyEstimate({}), null);
});

test('short saves start side by side; a big one waits for room', () => {
  assert.equal(fitsNow([], 1.2 * GB), true, 'nothing building: anything starts');
  assert.equal(fitsNow([job('a', 'building', 200 * MB)], 300 * MB), true, 'two short ones fit together');
  assert.equal(fitsNow([job('a', 'building', 1.1 * GB)], 900 * MB), false, 'two 40-minute files do not');
  assert.equal(fitsNow([job('a', 'writing', 1.1 * GB)], 900 * MB), false, 'a file being written still holds its memory');
  assert.equal(fitsNow([job('a', 'saved', 1.1 * GB)], 900 * MB), true, 'a saved one holds none');
  assert.equal(fitsNow([job('a', 'building', null)], 10 * MB), false, 'one of unknown size is built on its own');
  assert.equal(fitsNow([job('a', 'building', 10 * MB, { mem: false })], 1.4 * GB), true, 'a browser download holds no memory of ours');
  assert.equal(fitsNow([job('w', 'waiting', 10 * MB, { queuedAt: 1 })], 10 * MB), false, 'none overtakes one waiting');
});

test('the queue starts what fits, oldest first, and none overtakes', () => {
  const rows = [
    job('a', 'building', 1.1 * GB),
    job('big', 'waiting', 900 * MB, { queuedAt: 1 }),
    job('small', 'waiting', 50 * MB, { queuedAt: 2 }),
  ];
  assert.deepEqual(plan(rows).start, [], 'the big one waits, and the small one behind it too');
  rows[0].phase = 'saved';
  assert.deepEqual(plan(rows).start, ['big', 'small'], 'room again: both start, in order');
  const alone = [job('huge', 'waiting', 1.8 * GB, { queuedAt: 1 })];
  assert.deepEqual(plan(alone).start, ['huge'], 'one with nothing beside it always starts');
});

test('a failed save’s kept file gives its memory up to a waiting one', () => {
  const rows = [
    job('old', 'error', 0, { held: true, heldBytes: 1 * GB, at: 1, mem: false }),
    job('next', 'waiting', 900 * MB, { queuedAt: 2 }),
  ];
  assert.deepEqual(plan(rows), { start: ['next'], release: ['old'], ahead: {} });
  const fits = [job('old', 'error', 0, { held: true, heldBytes: 100 * MB, at: 1, mem: false }), job('next', 'waiting', 200 * MB, { queuedAt: 2 })];
  assert.deepEqual(plan(fits), { start: ['next'], release: [], ahead: {} }, 'kept while there is room for both');
});

test('only a file too big even on its own is saved in parts', () => {
  assert.equal(partsFor(1.2 * GB), 1, 'a 40-minute file fits in one');
  assert.equal(partsFor(null), 1, 'unknown: tried in one');
  assert.equal(partsFor(ONE_FILE_MAX + 1), 2);
  assert.equal(partsFor(3.4 * GB), 4);
  assert.ok(ROOM < ONE_FILE_MAX && ONE_FILE_MAX < 2 * 1024 ** 3, 'within the browser’s 2 GiB');
});

test('parts are cut on key frames, so nothing is lost or repeated', () => {
  const run = { kf: [0, 2, 4, 6, 8, 10, 12, 14, 16, 18] };
  const spans = [{ run, start: 0, end: 20 }];
  assert.deepEqual(cutTimes(spans, 2), [10]);
  assert.deepEqual(cutTimes(spans, 3), [6, 14], 'nearest key frames to 6.67 and 13.3');
  const odd = [{ run: { kf: [0, 7, 15] }, start: 0, end: 20 }];
  assert.deepEqual(cutTimes(odd, 2), [7], 'never between key frames');
  // Two pieces: the cut lands in the second, on its key frame.
  const two = [
    { run: { kf: [0, 5] }, start: 0, end: 8 },
    { run: { kf: [30, 33, 36] }, start: 30, end: 40 },
  ];
  assert.deepEqual(cutTimes(two, 2), [30], 'half of 18 s is 1 s into the second piece: its opening key frame');
  assert.deepEqual(cutTimes([{ run: { kf: [0] }, start: 0, end: 20 }], 2), [], 'no key frame to cut on: built whole');
  assert.deepEqual(partRanges([10]), [{ from: null, to: 10 }, { from: 10, to: null }]);
  assert.deepEqual(partRanges([5], { from: 2, to: 9 }), [{ from: 2, to: 5 }, { from: 5, to: 9 }]);
});

test('parts are named by which they are; Trim’s by where', () => {
  assert.equal(partSuffix(null, { n: 1, of: 2 }), ' (part 1 of 2)');
  assert.equal(partSuffix({ from: 0, to: 10 }, { n: 2, of: 2 }), ' (part 2 of 2)');
  assert.match(partSuffix({ from: 0, to: 70 }), /→/);
  assert.equal(partSuffix(null), '');
});

test('a waiting save says why, and is never "not moving"', () => {
  assert.equal(stateOf({ phase: 'waiting' }, 0), 'Waiting its turn');
  assert.equal(stateOf({ phase: 'waiting', ahead: 2, waitWhy: 'busy' }), 'Waiting: 2 saves ahead');
  assert.equal(waitingText({ phase: 'waiting', ahead: 1, waitWhy: 'private' }), 'Waiting: 1 save ahead · a private window builds big files one at a time');
  assert.match(stateOf({ phase: 'waiting', group: { n: 2, of: 2 } }), /too big for one file/);
  const still = watchStill(1000);
  const w = { jobId: 'w', phase: 'waiting', pct: 0 };
  still(w, 0);
  assert.equal(still(w, 60000), 0);
});

// Anywhere (his ask, 2026-12-20): a phone's browser froze with several saves
// at once. Big ones take turns, two at a time on a computer, one on a phone;
// small ones never wait, and in a normal window go past big ones waiting.
test('big saves take turns in any window; small ones never wait', () => {
  const pc = { memory: false, heavyMax: 2 };
  const rows = [
    job('a', 'building', 400 * MB),
    job('b', 'downloading', null),
    job('c', 'waiting', 300 * MB, { queuedAt: 1 }),
    job('tiny', 'waiting', 5 * MB, { queuedAt: 2 }),
    job('d', 'waiting', 900 * MB, { queuedAt: 3 }),
  ];
  const p = plan(rows, pc);
  assert.deepEqual(p.start, ['tiny'], 'two big ones run (one of unknown size): only the small one starts');
  assert.deepEqual(p.ahead, { c: 2, d: 3 }, 'each waiting one knows how many go before it');
  rows[0].phase = 'saved';
  assert.deepEqual(plan(rows, pc).start, ['c', 'tiny'], 'a slot frees: the oldest big one, and the small one');
  assert.deepEqual(plan(rows, { memory: false, heavyMax: 1 }).start, ['tiny'], 'a phone: one big at a time');
  const none = [job('x', 'waiting', 2 * GB, { queuedAt: 1 })];
  assert.deepEqual(plan(none, pc).start, ['x'], 'nothing running: a big one starts');
  const priv = [job('a', 'building', 300 * MB), job('b', 'waiting', 300 * MB, { queuedAt: 1 }), job('tiny', 'waiting', 5 * MB, { queuedAt: 2 })];
  assert.deepEqual(plan(priv, { memory: true, heavyMax: 1 }).start, [], 'in a private window none overtakes, small or not');
});
