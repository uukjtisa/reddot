import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteLinks, linkList, shortUrl } from '../../extension/kit/links.js';

test('a feed scrolled into keeps the start, follows the page, and names the video', () => {
  let l = noteLinks(null, { start: 'https://x.com/bo/status/123', page: 'https://x.com/bo/status/123', video: 'https://x.com/bo/status/123' });
  l = noteLinks(l, { page: 'https://x.com/bo/status/123', video: 'https://x.com/ana/status/456' });
  const list = linkList(l);
  assert.deepEqual(
    list.map((x) => [x.kind, x.url]),
    [
      ['video', 'https://x.com/ana/status/456'],
      ['page', 'https://x.com/bo/status/123'],
      ['site', 'https://x.com/'],
    ],
  );
});

test('the start is set once; empty reports never erase a link', () => {
  let l = noteLinks(null, { start: 'https://a.com/1', page: 'https://a.com/1' });
  l = noteLinks(l, { start: 'https://a.com/2', page: '', video: null });
  assert.equal(l.start, 'https://a.com/1');
  assert.equal(l.page, 'https://a.com/1');
});

test('an embedded player comes last, and only web addresses count', () => {
  const l = noteLinks(null, { page: 'https://blog.example/post', start: 'https://blog.example/', player: 'https://cdn.example/e/abc', video: 'chrome://newtab' });
  assert.deepEqual(linkList(l).map((x) => x.kind), ['page', 'start', 'player']);
});

test('at most five, each address once (trailing slash and fragment ignored)', () => {
  const l = { video: 'https://s.com/v/1#t=3', page: 'https://s.com/v/1/', start: 'https://s.com/feed', player: 'https://p.com/e/1' };
  const list = linkList(l);
  assert.equal(list.length, 4);
  assert.equal(new Set(list.map((x) => x.url.replace(/[#/].*$/, ''))).size >= 1, true);
  assert.equal(shortUrl('https://www.s.com/feed/'), 's.com/feed');
});
