// Direct copies go to the video they belong to, with their sound (the
// 2026-12-18 X feed: nine strangers' streams under one video, and saves
// without sound).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyKey, idTokens, mediaId, mediaInfo, otherClip, requestKind, wholeFile } from '../../extension/kit/media-id.js';
import { isPart, sniff } from '../../extension/kit/sniff.js';
import { foldStreams, looseEnds } from '../../extension/kit/streams.js';
import { holds, playedBy, printKey } from '../../extension/kit/print.js';
import { assignStreams, leftOver } from '../../extension/kit/match.js';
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

// ---- what no video was given

test('a part of a stream is told from a video, though it is named .mp4', () => {
  const junk = Uint8Array.from({ length: 300 }, (_, i) => (i * 73) % 256);
  assert.ok(isPart(Uint8Array.from([...box('moof', Array(40).fill(1)), ...box('mdat', Array(90).fill(1))])));
  const header = mp4(track('vide', 0, 720, 1280));
  assert.ok(isPart(header, true), 'a header with no media after it');
  assert.ok(!isPart(header, false), 'the start of a longer file');
  assert.ok(!isPart(Uint8Array.from([...header, ...box('mdat', Array(90).fill(1))]), true));
  assert.ok(!isPart(junk, true));
});

const piece = (key, o) => c(key, { kind: 'file', ok: false, why: 'piece', ...o });

test('loose ends: sound without a picture and unreadable files, not the parts of what is offered', () => {
  const list = [
    c('m', { master: true, parts: ['v', 'a'], mid: 'x:1', height: 720, duration: 60, audio: true }),
    c('a', { mid: 'x:1', duration: 60, video: false, audio: true }),
    c('lone', { mid: 'x:2', duration: 31, video: false, audio: true }),
    piece('https://cdn.x/one/1.mp4', { at: 1 }),
    piece('https://cdn.x/one/2.mp4', { at: 2 }),
    piece('https://cdn.x/two/2.mp4', { at: 1 }),
    piece('https://cdn.x/words.mp4', { why: 'text' }),
    piece('https://cdn.x/p/9.mp4', { why: 'part' }),
    piece('https://cdn.x/gone/3.mp4', { why: 'HTTP 403' }),
    c('locked', { ok: false, why: 'encrypted' }),
  ];
  assert.deepEqual(looseEnds(list, foldStreams(list)).map((x) => [x.key, x.loose, x.ok]), [['lone', 'sound', false], ['https://cdn.x/one/2.mp4', 'maybe', false]]);
});

test('left over: every copy not given to a video, readable ones first, newest first', () => {
  const v = { key: 'v1', frameId: 0, srcKind: 'stream', mid: 'x:1', ids: [], duration: 60, width: 1280, height: 720, readyAt: 0, sound: true };
  const own = { ...v, key: 'v2', mid: '', srcKind: 'file', srcKey: 'played.mp4', duration: 12 };
  const cands = [
    c('its', { mid: 'x:1', duration: 60, sound: true }),
    c('its-small', { mid: 'x:1', duration: 60, height: 360, sound: true }),
    c('played.mp4', { kind: 'file', own: true }),
    c('old', { duration: 33, at: 1, sound: true }),
    c('new', { duration: 44, at: 9, sound: false }),
    c('odd', { ok: false, loose: 'maybe', at: 20 }),
    c('live', { ok: false, why: 'live' }),
  ];
  assert.deepEqual(leftOver([v, own], cands, assignStreams([v, own], cands)).map((x) => x.key), ['new', 'old', 'odd']);
});

test('left over: a silent copy of a video with sound is shown there, not lost', () => {
  const v = { key: 'v1', frameId: 0, srcKind: 'stream', mid: '', ids: [], duration: 60, width: 1280, height: 720, readyAt: 0, sound: true };
  const cands = [c('silent', { duration: 60, sound: false, sure: false })];
  const found = assignStreams([v], cands);
  assert.deepEqual([found.get('v1'), leftOver([v], cands, found).map((x) => x.key)], [[], ['silent']]);
});

// ---- which file a player was given

const PRINT = [57452, 8451, 2318, 1190, 436, 1205, 440, 2290, 1177, 431, 1300, 452];
const PK = printKey(PRINT);

test('print: the run of frame sizes is found in its own file only, wherever it starts', () => {
  assert.ok(holds([9, 8, ...PRINT, 7], PRINT));
  assert.ok(holds(Uint32Array.from([...PRINT, 7, 7]), PRINT));
  assert.ok(!holds([...PRINT.slice(0, -1), 453], PRINT));
  assert.ok(!holds(null, PRINT));
  assert.ok(!holds(Array(90).fill(12), Array(12).fill(12)), 'a still picture proves nothing');
});

test('sniff: every frame size of a plain file, and those of a fragmented one’s first part', () => {
  const sized = (sizes) => {
    const t = box('trak', box('tkhd', Array(76).fill(0), u32(720 << 16), u32(1280 << 16)), box('mdia', box('mdhd', head(1000, 12000)), box('hdlr', u32(0), u32(0), [...'vide'].map((x) => x.charCodeAt(0)), Array(13).fill(0)), box('minf', box('stbl', box('stsz', u32(0), u32(0), u32(sizes.length), sizes.flatMap(u32))))));
    return Uint8Array.from([...box('ftyp', Array(8).fill(0)), ...box('moov', box('mvhd', head(1000, 12000)), t)]);
  };
  const plain = sniff(sized(PRINT));
  assert.deepEqual([[...plain.frames], plain.counted], [PRINT, true]);
  const trun = box('trun', u32(0x301), u32(PRINT.length), u32(0), PRINT.flatMap((z) => [...u32(512), ...u32(z)]));
  const parts = sniff(Uint8Array.from([...sized([]), ...box('moof', box('mfhd', u32(0), u32(1)), box('traf', box('tfhd', u32(0x20000), u32(0)), trun))]));
  assert.deepEqual([[...parts.frames], parts.counted], [PRINT, false]);
});

test('match: near twins of a feed on a page with one player (14.33 and 14.53 s, 2026-12-18)', () => {
  const tall = { width: 1080, height: 1920 };
  const file = (key, duration, o) => c(key, { kind: 'file', counted: true, played: [], duration, ...tall, ...o });
  const girl = file('z-right', 14.333, { mid: 'tt:a', played: [PK] });
  const ward = file('a-wrong', 14.534, { mid: 'tt:b' });
  const other = file('other', 60, { mid: 'tt:c' });
  const at = (o) => [vid('A', { duration: 14.5, ...tall, ...o })];
  const A = (videos, cands) => keys(assignStreams(videos, cands)).A;
  assert.deepEqual(A(at({ prints: [PRINT] }), [ward, girl]), ['z-right'], 'the file it was given, though the other is nearer in length');
  assert.deepEqual(A(at({ prints: [PRINT] }), [ward, other]), [], 'its own file not seen: no other is offered');
  assert.deepEqual(leftOver(at({ prints: [PRINT] }), [ward, girl], assignStreams(at({ prints: [PRINT] }), [ward, girl])).map((x) => x.key), ['a-wrong']);
  const bare = at({ duration: 14.333 });
  assert.deepEqual(A(bare, [ward, { ...girl, played: [] }]), ['z-right'], 'a player not read: the nearest only');
  assert.deepEqual(A(bare, [ward, other]), [], 'not read, and several clips about: not guessed');
  assert.deepEqual(A([vid('A', { duration: 12, ...tall })], [file('sole', 12, {})]), ['sole'], 'the only clip there is');
});

test('fold: what is known to be playing stays known when its halves are joined', () => {
  const list = [
    c('pic', { kind: 'file', mid: 'tt:1', duration: 20, height: 720, video: true, audio: false, played: [PK] }),
    c('snd', { kind: 'file', mid: 'tt:1', duration: 20.1, video: false, audio: true }),
    c('big', { kind: 'file', mid: 'tt:1', duration: 20, height: 1080, video: true, audio: false }),
  ];
  assert.deepEqual(foldStreams(list).map((x) => [x.key, x.played]), [['big', [PK]]]);
});

test('played by: a player on the page, one that has gone, or none', () => {
  const OTHER = [9000, 812, 77, 3100, 640, 1290, 88, 2400, 610, 1200, 95, 2210];
  const frames = [5, ...PRINT, 6];
  const now = new Map([[PK, PRINT]]);
  const before = new Map([[PK, PRINT]]);
  assert.deepEqual(playedBy(frames, now, new Map()), { played: [PK], gone: false });
  assert.deepEqual(playedBy(frames, new Map([[printKey(OTHER), OTHER]]), before), { played: [], gone: true });
  assert.deepEqual(playedBy(frames, new Map(), new Map()), { played: [], gone: false });
});

test('left over: the files of clips scrolled past are not listed as unknown', () => {
  const v = { key: 'v1', frameId: 0, srcKind: 'stream', mid: '', ids: [], prints: [PRINT], duration: 30, width: 720, height: 1280, readyAt: 0, sound: true };
  const cands = [c('past', { kind: 'file', counted: true, duration: 12, gone: true }), c('unknown', { kind: 'file', counted: true, duration: 50 })];
  assert.deepEqual(leftOver([v], cands, assignStreams([v], cands)).map((x) => x.key), ['unknown']);
});

// SoundCloud's way: the song is an HLS stream of sound alone, the length of
// the <audio> playing it. A sound player takes it as its copy (it was once
// left under Also found); a video never does, and it stays apart there.
test('a stream of sound alone is a sound player’s copy, never a video’s', () => {
  const song = c('https://cdn/song.m3u8', { video: false, audio: true, loose: 'sound', ok: false, sound: true, duration: 194.2 });
  const player = vid('v:0:a', { audio: true, width: 0, height: 0, duration: 194.18 });
  const got = assignStreams([player], [song]);
  assert.equal(got.get('v:0:a').length, 1);
  assert.equal(got.get('v:0:a')[0].ok, true, 'offered as a copy');
  assert.deepEqual(leftOver([player], [song], got), [], 'no longer under Also found');
  const film = vid('v:0:b', { duration: 194.18 });
  const none = assignStreams([film], [song]);
  assert.equal(none.get('v:0:b').length, 0, 'a video is never given sound alone');
  assert.equal(leftOver([film], [song], none).length, 1, 'it stays under Also found');
  // Another song's stream (another length) is not this player's.
  const other = c('https://cdn/next.m3u8', { video: false, audio: true, loose: 'sound', ok: false, sound: true, duration: 221.5 });
  assert.equal(assignStreams([player], [other]).get('v:0:a').length, 0);
});
