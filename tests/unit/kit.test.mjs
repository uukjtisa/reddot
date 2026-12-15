import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlobWriter } from '../../extension/kit/blob-writer.js';
import { safeTitle, outputName, videoKey, sameVideo, clock } from '../../extension/kit/names.js';
import { toB64, fromB64 } from '../../extension/kit/b64.js';
import { fitSize } from '../../extension/content/recorder.js';

test('blob writer appends and applies back-patches', async () => {
  const w = new BlobWriter(4);
  w.write(new Uint8Array([1, 2, 3]), 0);
  w.write(new Uint8Array([4, 5, 6]), 3);
  w.write(new Uint8Array([9, 9]), 1);
  const bytes = new Uint8Array(await w.toBlob().arrayBuffer());
  assert.deepEqual([...bytes], [1, 9, 9, 4, 5, 6]);
});

test('file names are safe on Windows', () => {
  assert.equal(safeTitle('a/b:c*?"<>|d. '), 'a b c d');
  assert.equal(safeTitle('CON'), 'video');
  assert.equal(outputName('My Show', { partial: true }), 'RedDot/My Show (partial).mp4');
});

test('the same video is recognised across redirects by site and length', () => {
  const a = videoKey('https://www.example.com/watch?v=1&utm=x', 600.04);
  const b = videoKey('https://example.com/watch?v=1', 600.2);
  const c = videoKey('https://example.com/watch?v=2', 30);
  const d = videoKey('https://other.com/watch?v=1', 600);
  assert.ok(sameVideo(a, b));
  assert.ok(!sameVideo(a, c));
  assert.ok(!sameVideo(a, d));
});

test('base64 round trip', () => {
  const data = new Uint8Array(70000).map((_, i) => i % 256);
  assert.deepEqual(fromB64(toB64(data)), data);
});

test('clock format', () => {
  assert.equal(clock(65), '1:05');
  assert.equal(clock(3725), '1:02:05');
});

test('output size: auto is 1080p or the source, never above 4K', () => {
  assert.deepEqual(fitSize(1920, 1080, 'auto'), { w: 1920, h: 1080 });
  assert.deepEqual(fitSize(640, 360, 'auto'), { w: 1920, h: 1080 });
  assert.deepEqual(fitSize(3840, 2160, 'auto'), { w: 3840, h: 2160 });
  assert.deepEqual(fitSize(1080, 1920, 'auto'), { w: 1080, h: 1920 });
  assert.deepEqual(fitSize(1920, 1080, '720'), { w: 1280, h: 720 });
  const huge = fitSize(7680, 4320, 'source');
  assert.ok(huge.w * huge.h <= 3840 * 2160);
});
