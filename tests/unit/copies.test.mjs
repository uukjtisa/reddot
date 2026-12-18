// Direct copies go to the video they belong to, with their sound (the
// 2026-12-18 X feed: nine strangers' streams under one video, and saves
// without sound).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyKey, idTokens, mediaId, mediaInfo, otherClip, requestKind, wholeFile } from '../../extension/kit/media-id.js';
import { sniff } from '../../extension/kit/sniff.js';
import { foldStreams } from '../../extension/kit/streams.js';
import { assignStreams } from '../../extension/kit/match.js';
import { parseM3u8 } from '../../extension/kit/m3u8.js';

const X = (id, f) => `https://video.twimg.com/ext_tw_video/${id}/pu/pl/${f}.m3u8`;
const poster = (id) => `https://pbs.twimg.com/ext_tw_video_thumb/${id}/pu/img/abc.jpg`;

test('ids: the poster and the stream of one clip agree, on each known site', () => {
  assert.equal(mediaId(X('1284162716018413568', 'DHuul9Q2q7Djkfkv')), 'x:1284162716018413568');
  assert.equal(mediaId(poster('1284162716018413568')), 'x:1284162716018413568');
  assert.equal(mediaId('https://video.twimg.com/amplify_video/1790000000000000000/pl/a.m3u8?tag=14'), 'x:1790000000000000000');
  assert.equal(mediaId('https://v.redd.it/abcd1234efgh/HLSPlaylist.m3u8?a=1'), 'reddit:abcd1234efgh');
  const cid = 'bafkreiabcdefghijklmnopqrstuvwxyz234567';
  assert.equal(mediaId(`https://video.bsky.app/watch/did%3Aplc%3Aabc/${cid}/playlist.m3u8`), mediaId(`https://video.bsky.app/watch/did%3Aplc%3Aabc/${cid}/thumbnail.jpg`));
  assert.ok(otherClip('x:1', 'x:2') && !otherClip('x:1', 'tt:2') && !otherClip('', 'x:2'));
});

test('ids: Instagram files say which clip, which bitrate, and whether sound', () => {
  const efg = btoa(JSON.stringify({ vencode_tag: 'ig-xpvds.clips.dash_baseline_audio_v1', xpv_asset_id: 514820757849026, bitrate: 131004 }));
  const url = `https://instagram.fxyz1-1.fna.fbcdn.net/o1/v/t2/f2/a.mp4?efg=${encodeURIComponent(efg)}&oh=1&bytestart=0&byteend=821`;
  assert.deepEqual(mediaInfo(url), { mid: 'meta:514820757849026', bitrate: 131004, audio: true });
  assert.ok(!/bytestart|byteend/.test(wholeFile(url)) && /oh=1/.test(wholeFile(url)));
});

test('keys: a TikTok file keeps its key when the signed part changes', () => {
  const a = 'https://v16-webapp.tiktok.com/977c6c2e/6b27a290/video/tos/alisg/tos-pve/o8vb9MiIDEjZfQKgjCLVA/?a=1988';
  const b = 'https://v19-webapp.tiktok.com/11112222/7c38b3a1/video/tos/alisg/tos-pve/o8vb9MiIDEjZfQKgjCLVA/?a=1988';
  assert.equal(copyKey(a), copyKey(b));
  assert.equal(requestKind(a), 'media');
  assert.equal(requestKind('https://cdn.x/seg-1.m4s'), '');
  assert.equal(requestKind('https://r1.googlevideo.com/videoplayback?x=.mp4'), '');
  assert.deepEqual(idTokens('https://cdn.x/v/1280x720/ab12cd34ef56/index.m3u8'), ['ab12cd34ef56']);
});

// ---- sniffing

const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const box = (type, ...body) => {
  const b = body.flat();
  return [...u32(b.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...b];
};
const head = (scale, length) => [...u32(0), ...u32(0), ...u32(0), ...u32(scale), ...u32(length)];
const track = (kind, seconds, w = 0, h = 0) =>
  box('trak', box('tkhd', Array(76).fill(0), u32(w << 16), u32(h << 16)), box('mdia', box('mdhd', head(1000, seconds * 1000)), box('hdlr', u32(0), u32(0), [...kind].map((c) => c.charCodeAt(0)), Array(13).fill(0))));
const mp4 = (...tracks) => Uint8Array.from([...box('ftyp', Array(8).fill(0)), ...box('moov', box('mvhd', head(1000, 9000)), ...tracks)]);

test('sniff: picture, sound, length and size of an MP4', () => {
  assert.deepEqual((({ video, audio, duration, width, height }) => ({ video, audio, duration, width, height }))(sniff(mp4(track('vide', 12, 720, 1280), track('soun', 12.5)))), { video: true, audio: true, duration: 12.5, width: 720, height: 1280 });
  const silent = sniff(mp4(track('vide', 12, 720, 1280)));
  assert.ok(silent.video && !silent.audio);
  assert.ok(sniff(mp4(track('vide', 12, 720, 1280)).slice(0, 60)).need > 60, 'asks for the rest of the index');
  assert.equal(sniff(new TextEncoder().encode('<html>not media at all</html>')), null);
});

// ---- folding

const c = (key, o) => ({ key, url: key, kind: 'hls', ok: true, mid: '', ids: [], at: 1, ...o });

test('fold: the halves go under their master', () => {
  const out = foldStreams([c('m', { master: true, parts: ['v', 'a'], mid: 'x:1', height: 720, duration: 60, audio: true }), c('v', { mid: 'x:1', duration: 60, video: true, audio: false }), c('a', { mid: 'x:1', duration: 60, video: false, audio: true })]);
  assert.deepEqual(out.map((x) => [x.key, x.sound]), [['m', true]]);
});

test('fold: halves without a master are joined; a lone one is not passed off as whole', () => {
  const v = c('v', { mid: 'x:1', duration: 60, height: 720, video: true, audio: false });
  const low = c('v2', { mid: 'x:1', duration: 60, height: 360, video: true, audio: false });
  const a = c('a', { mid: 'x:1', duration: 60.02, video: false, audio: true });
  const stranger = c('b', { mid: 'x:2', duration: 60, video: false, audio: true });
  assert.deepEqual(foldStreams([low, v, a, stranger]).map((x) => [x.key, x.audioUrl, x.sound]), [['v', 'a', true]]);
  assert.deepEqual(foldStreams([v, stranger]).map((x) => [x.key, x.sound, x.sure]), [['v', false, false]]);
});

// ---- matching

const vid = (key, o) => ({ key, frameId: 0, srcKey: null, srcKind: 'stream', mid: '', ids: [], duration: 60, width: 1280, height: 720, readyAt: 0, sound: true, quiet: false, ...o });
const keys = (map) => Object.fromEntries([...map].map(([k, v]) => [k, v.map((x) => x.key)]));

test('match: a feed offers each video its own clip only', () => {
  const cands = [c('one', { mid: 'x:1', duration: 60 }), c('two', { mid: 'x:2', duration: 60 }), c('gone', { mid: 'x:3', duration: 126 }), c('bare', { mid: 'x:4', duration: 60.1 })];
  const got = keys(assignStreams([vid('A', { mid: 'x:1' }), vid('B', { mid: 'x:2' }), vid('C', { mid: 'x:9' }), vid('D', { duration: 60.1 })], cands));
  assert.deepEqual(got, { A: ['one'], B: ['two'], C: [], D: ['bare'] });
});

test('match: by length, the nearest clip, of the same shape, loaded before the video was ready', () => {
  const feed = (o) => [vid('A', { duration: 15.18, width: 720, height: 1280, ...o }), vid('Z', { duration: 300 })];
  const tall = { width: 720, height: 1280 };
  const near = c('near', { duration: 15.02, ...tall });
  assert.deepEqual(keys(assignStreams(feed(), [near, c('next', { duration: 15.4, ...tall })])).A, ['near']);
  assert.deepEqual(keys(assignStreams(feed(), [c('far', { duration: 16, ...tall })])).A, []);
  assert.deepEqual(keys(assignStreams(feed(), [c('wide', { duration: 15.18, width: 1280, height: 720 })])).A, []);
  assert.deepEqual(keys(assignStreams(feed({ readyAt: 1000 }), [{ ...near, at: 9000 }])).A, []);
});

test('match: a page with one player keeps every source of it, and no leftover of another clip', () => {
  const one = [vid('A', { duration: 600 })];
  assert.deepEqual(keys(assignStreams(one, [c('hls', { duration: 600.4, height: 720 }), c('dash', { kind: 'dash', duration: 600, height: 1080 }), c('old', { duration: 45 })])).A, ['dash', 'hls']);
  const loading = [vid('A', { duration: null })];
  assert.deepEqual(keys(assignStreams(loading, [c('hls', { duration: 600 })])).A, ['hls']);
  assert.deepEqual(keys(assignStreams(loading, [c('hls', { duration: 600 }), c('old', { duration: 45 })])).A, []);
});

test('match: what a video plays as its own address is its copy, and no stream is', () => {
  const file = vid('A', { srcKind: 'file', srcKey: 'f' });
  assert.deepEqual(keys(assignStreams([file], [c('f', { kind: 'file', own: true }), c('s', { duration: 60 })])).A, ['f']);
});

test('match: a copy without sound is not offered for a video that has it', () => {
  const half = c('v', { mid: 'x:1', sound: false, sure: false });
  assert.deepEqual(keys(assignStreams([vid('A', { mid: 'x:1' })], [half])).A, []);
  assert.deepEqual(keys(assignStreams([vid('A', { mid: 'x:1', sound: false, quiet: false })], [half])).A, [], 'not known yet');
  assert.deepEqual(keys(assignStreams([vid('A', { mid: 'x:1', sound: false, quiet: true })], [half])).A, ['v'], 'a silent clip');
});

test('playlists name their first bytes', () => {
  const pl = parseM3u8('#EXTM3U\n#EXT-X-MAP:URI="i.mp4"\n#EXTINF:3,\n#EXT-X-BYTERANGE:500@100\na.m4s\n#EXTINF:3,\nb.m4s\n#EXT-X-ENDLIST', 'https://x/v/p.m3u8');
  assert.deepEqual([pl.map.url, pl.first], ['https://x/v/i.mp4', { url: 'https://x/v/a.m4s', range: '500@100' }]);
});
