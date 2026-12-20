// Free up space's wording (kit/rec-status.js): Settings, the hub's
// Recordings tab and the dock's low-room note all say it from here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { heldLine, freedLine } from '../../extension/kit/rec-status.js';

test('what RedDot holds besides recordings', () => {
  assert.equal(heldLine({ kept: 3e8, leftovers: 3e6, room: 1.4e10 }), '300 MB of built files kept for Try again · 3.0 MB of leftover pieces · room for 14.0 GB more');
  assert.equal(heldLine({ kept: 0, leftovers: 0, room: 5e8, private: true }), 'No built files kept · no leftovers · room for 500 MB more in this private window');
  assert.equal(heldLine({ kept: 0, leftovers: 0, room: null }), 'No built files kept · no leftovers');
  assert.equal(heldLine(null), '');
});

test('what Free up space did', () => {
  assert.equal(freedLine({ freed: 3e8, room: 1.4e10, unfinished: 2, unfinishedBytes: 6e8 }), 'Freed 300 MB · room for 14.0 GB more');
  assert.equal(freedLine({ freed: 0, room: 5e8, unfinished: 2, unfinishedBytes: 6e8 }), 'Nothing hidden to free · room for 500 MB more · 2 unfinished recordings hold 600 MB');
  assert.equal(freedLine({ freed: 0, room: 5e8, unfinished: 1, unfinishedBytes: 0 }), 'Nothing hidden to free · room for 500 MB more · 1 unfinished recording holds the rest');
  assert.equal(freedLine(null), 'Couldn’t free up space');
});
