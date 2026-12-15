// Clip identity (reels, feeds) and page shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { videoKey, sameVideo, clipOf, srcPathOf, dHash, hamming } from '../../extension/kit/names.js';
import { classify, listed } from '../../extension/kit/shapes.js';

test('plain pages still match on site + length across redirects', () => {
  const a = videoKey('https://example.com/watch?v=1&utm=x', 600);
  const b = videoKey('https://example.com/landing?ref=ad', 600.3);
  assert.ok(sameVideo(a, b));
});

test('reels need the same clip, not just the same length', () => {
  const a = videoKey('https://youtube.com/shorts/AAA', 30, { reel: true });
  const b = videoKey('https://youtube.com/shorts/BBB', 30, { reel: true });
  const c = videoKey('https://youtube.com/shorts/AAA?feature=share', 30.2, { reel: true });
  assert.ok(!sameVideo(a, b));
  assert.ok(sameVideo(a, c));
});

test('a reel clip link from the nearest anchor names the clip', () => {
  const a = videoKey('https://x.com/home', 12, { reel: true, link: 'https://x.com/u/status/1' });
  const b = videoKey('https://x.com/home', 12, { reel: true, link: 'https://x.com/v/status/2' });
  assert.ok(!sameVideo(a, b));
  assert.equal(clipOf(a), 'x.com/u/status/1');
});

test('the same plain source file is the same clip even without links', () => {
  const a = videoKey('https://www.tiktok.com/foryou', 15.2, { reel: true, src: 'https://v16.cdn.com/a/clip1.mp4?sig=1' });
  const b = videoKey('https://www.tiktok.com/foryou', 15.1, { reel: true, src: 'https://v19.cdn.com/a/clip1.mp4?sig=2' });
  assert.ok(sameVideo(a, b));
  assert.equal(srcPathOf('blob:https://x/y'), null);
});

test('picture hashes: same picture 0 bits apart, inverted 64', () => {
  const grey = Array.from({ length: 72 }, (_, i) => (i * 37) % 255);
  const h = dHash(grey);
  assert.equal(h.length, 16);
  assert.equal(hamming(h, h), 0);
  assert.equal(hamming(h, dHash(grey.map((g) => 255 - g))) > 40, true);
  assert.equal(hamming(h, null), 64);
});

const vid = (over) => ({ area: 640 * 360, width: 640, vis: 1, paused: false, portrait: false, rect: { h: 360 }, viewH: 900, ...over });

test('page shapes', () => {
  assert.equal(classify([vid()], 'https://a.com/watch?v=1'), 'single');
  assert.equal(classify([vid(), vid({ vis: 0 })], 'https://a.com/course'), 'multi');
  assert.equal(classify([vid({ portrait: true, rect: { h: 800 } })], 'https://youtube.com/shorts/A'), 'reel');
  const feed = [vid(), vid({ vis: 0.4 }), vid({ vis: 0 }), vid({ vis: 0 }), vid({ vis: 0 })];
  assert.equal(classify(feed, 'https://x.com/home'), 'feed');
  const { cards, more } = listed(feed, 'feed');
  assert.equal(cards.length, 2);
  assert.equal(more, 3);
});

test('tracker-sized and invisible videos never get a card; recordings always do', () => {
  const tiny = vid({ area: 1, width: 0, vis: 0 });
  const recording = vid({ area: 0, width: 0, vis: 0, sessionId: 's1' });
  const { cards } = listed([tiny, recording, vid()], 'multi');
  assert.equal(cards.length, 2);
});

test('one stream is one entry, whatever token its address carries', async () => {
  const { streamKey } = await import('../../extension/kit/names.js');
  assert.equal(streamKey('https://cdn.example.com/v/master.m3u8?token=1'), streamKey('https://cdn.example.com/v/master.m3u8?token=2'));
  assert.notEqual(streamKey('https://cdn.example.com/v/a.m3u8'), streamKey('https://cdn.example.com/v/b.m3u8'));
  assert.equal(streamKey('not a url'), 'not a url');
});
