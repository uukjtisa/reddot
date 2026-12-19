// Recorded pieces are stored in packs (background/store.js): what goes in
// comes back out the same, in order, split by run, kind and size.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packsOf, unpack } from '../../extension/background/store.js';
import { tooSmall } from '../../extension/kit/sniff.js';

const piece = (r, k, q, n, key = false) => ({ r, k, q, t: q / 30, d: 1 / 30, key, data: new Uint8Array(n).fill(q % 251).buffer });

test('pieces come back out of their packs as they went in', () => {
  const items = [piece(0, 'v', 0, 900, true), piece(0, 'v', 1, 40), piece(0, 'a', 0, 12), piece(0, 'a', 1, 12), piece(1, 'v', 0, 700, true)];
  // a view into a larger buffer, as the call recorder hands them over
  const big = new Uint8Array(64).fill(7);
  items.push({ r: 1, k: 'v', q: 1, t: 1 / 30, d: 0, key: false, data: big.subarray(8, 24) });
  const packs = packsOf(items);
  assert.deepEqual(packs.map((p) => p.key), [[0, 'v', 0], [0, 'a', 0], [1, 'v', 0]]);
  const out = packs.flatMap(({ key, pack }) => [...unpack(key[2], pack)].map((c) => ({ ...c, r: key[0], k: key[1] })));
  assert.equal(out.length, items.length);
  const sorted = [...items].sort((a, b) => a.r - b.r || (a.k === b.k ? 0 : a.k === 'v' ? -1 : 1) || a.q - b.q);
  for (const [i, c] of out.entries()) {
    const it = items.find((x) => x.r === c.r && x.k === c.k && x.q === c.seq);
    assert.ok(it, `piece ${i}`);
    assert.equal(c.t, it.t);
    assert.equal(c.key, it.key);
    const want = ArrayBuffer.isView(it.data) ? it.data : new Uint8Array(it.data);
    assert.deepEqual(new Uint8Array(c.data), new Uint8Array(want));
  }
  assert.equal(sorted.length, out.length);
});

test('a pack holds about a megabyte, never splitting a piece', () => {
  const items = Array.from({ length: 10 }, (_, q) => piece(0, 'v', q, 300 * 1024, q === 0));
  const packs = packsOf(items);
  assert.ok(packs.length >= 3, `${packs.length} packs`);
  for (const { pack } of packs) assert.ok(pack.data.byteLength <= 1024 * 1024);
  assert.deepEqual(packs.flatMap(({ key, pack }) => [...unpack(key[2], pack)].map((c) => c.seq)), [...Array(10).keys()]);
  // the row key is its first piece's seq
  for (const { key, pack } of packs) assert.equal(key[2], pack.q[0]);
});

test('a piece stored by itself (before v1.3.0) still reads', () => {
  const [c] = [...unpack(5, { t: 1, d: 0.5, key: true, data: new ArrayBuffer(3) })];
  assert.deepEqual({ seq: c.seq, t: c.t, key: c.key, n: c.data.byteLength }, { seq: 5, t: 1, key: true, n: 3 });
});

test('a direct copy far too small for its length is refused, saying why', () => {
  assert.match(tooSmall(1210, 8499), /^the site sent only 1\.2 KB for a 2:21:39 video/);
  assert.equal(tooSmall(30 * 1024 * 1024, 8499), '');
  assert.equal(tooSmall(9000, 15), ''); // too short to judge
  assert.equal(tooSmall(0, null), '');
  assert.match(tooSmall(20000, 60), /1:00 video/);
});
