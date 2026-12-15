import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleFromUrl, outputName } from '../../extension/kit/names.js';
import { stripSite, shortCaption } from '../../extension/content/site-names.js';
import { fitSize } from '../../extension/content/recorder.js';

test('a file name that reads like a title is one; CDN ids and stream words are not', () => {
  assert.equal(titleFromUrl('https://h/videos/how_to_fold_paper_cranes.webm'), 'how to fold paper cranes');
  assert.equal(titleFromUrl('https://x.com/a/week-3_lecture.mp4'), 'week 3 lecture');
  assert.equal(titleFromUrl('https://cdn.x/v/1a2b3c4d5e6f7a8b.mp4'), '');
  assert.equal(titleFromUrl('https://scontent.fmnl8-4.fna.fbcdn.net/v/t42.3356-2/470144882_57793_n.mp4?x=1'), '');
  assert.equal(titleFromUrl('https://h/master.m3u8'), '');
  assert.equal(titleFromUrl('https://h/hls/stream_index.m3u8'), '');
  assert.equal(titleFromUrl('not a url'), '');
});

test("a site's name is taken off the page title; unread counts too", () => {
  assert.equal(stripSite('Study group | Messenger'), 'Study group');
  assert.equal(stripSite('(3) Some video - YouTube'), 'Some video');
  assert.equal(stripSite('Pasta night / X'), 'Pasta night');
  assert.equal(stripSite('Plain title'), 'Plain title');
});

test('captions lose trailing tags and are cut at a word', () => {
  assert.equal(shortCaption('cooking pasta in 30 seconds #food #fyp @ana'), 'cooking pasta in 30 seconds');
  assert.equal(shortCaption('#fyp #viral'), '#fyp #viral');
  const long = shortCaption('one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen', 40);
  assert.ok(long.length <= 41 && long.endsWith('…') && !/\s…$/.test(long), long);
});

test('output size: the source is the default', () => {
  assert.deepEqual(fitSize(576, 1024), { w: 576, h: 1024 });
  assert.deepEqual(fitSize(1280, 720), { w: 1280, h: 720 });
  assert.deepEqual(fitSize(575, 1023), { w: 576, h: 1024 });
  assert.deepEqual(fitSize(7680, 4320), { w: 3840, h: 2160 });
});

test('a typed name becomes the file name', () => {
  assert.equal(outputName('My test name'), 'RedDot/My test name.mp4');
});
