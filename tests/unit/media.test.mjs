// v1.4 universal media: sound and image naming, the sound rules for a card,
// the kinds a file's first bytes say, ID3 tags on an untouched MP3, page
// links written into images, and where an image's original is found.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { soundBase, cleanParts, copyExt, fileBase, titleFromUrl, outputName, SOUND_SEP, NAME_PARTS, typeFor, typedAs } from '../../extension/kit/names.js';
import { withDefaults } from '../../extension/kit/settings.js';
import { meaningful, listed, classify, SOUND_MIN, SOUND_PLAYED } from '../../extension/kit/shapes.js';
import { soundKind } from '../../extension/kit/sniff.js';
import { id3Tag, id3Length, tagMp3 } from '../../extension/kit/id3.js';
import { imageKind, tagImage } from '../../extension/kit/image-tags.js';
import { parseSrcset, largest, knownOriginal, candidates, bestSize, imageName } from '../../extension/kit/originals.js';

const AT = new Date(2026, 11, 20, 4, 48, 17, 459).getTime();

// ------------------------------------------------------------ names

test('sound is named Artist - Title by default, with its own list', () => {
  const save = withDefaults({}).save;
  assert.deepEqual(save.audio, ['artist', 'name']);
  assert.deepEqual(save.image, ['name']);
  assert.equal(soundBase(save, { name: 'Night Drive', artist: 'Kaleo Vance', site: 'music.example.com', at: AT }), 'Kaleo Vance - Night Drive');
  // Only one of them known: no dangling separator.
  assert.equal(soundBase(save, { name: 'Night Drive', site: 'x', at: AT }), 'Night Drive');
  assert.equal(soundBase({ ...save, audio: ['artist', 'name', 'album'] }, { name: 'Night Drive', artist: 'Kaleo Vance', album: 'Lanterns', at: AT }), 'Kaleo Vance - Night Drive - Lanterns');
});

test('sound with no artist, title or album falls back to the list for a video without a name', () => {
  const save = withDefaults({}).save;
  const base = soundBase(save, { site: 'radio.example.com', at: AT, duration: 222 });
  assert.equal(base, fileBase(cleanParts(save.unnamed, 'unnamed'), { site: 'radio.example.com', at: AT, duration: 222 }));
  assert.ok(base.startsWith('radio.example.com'), base);
  assert.ok(!base.includes(SOUND_SEP), base);
});

test('the name lists are cleaned per kind', () => {
  assert.deepEqual(cleanParts(['site', 'bogus'], 'image'), ['name', 'site']);
  assert.deepEqual(cleanParts([], 'audio'), ['artist', 'name']);
  assert.deepEqual(cleanParts(['album', 'album', 'name'], 'audio'), ['album', 'name']);
  assert.deepEqual(cleanParts(['name', 'site'], 'unnamed'), ['site']);
  // The old true/false still mean named and unnamed.
  assert.deepEqual(cleanParts(['site'], true), ['name', 'site']);
  assert.deepEqual(cleanParts(['name', 'site'], false), ['site']);
  const parts = NAME_PARTS.map(([k]) => k);
  assert.ok(parts.includes('artist') && parts.includes('album'));
});

test('a long sound name gives way in its words, album first', () => {
  const long = 'x'.repeat(150);
  const base = fileBase(['artist', 'name', 'album'], { artist: 'Kaleo Vance', name: 'Night Drive', album: long }, SOUND_SEP);
  assert.ok(base.startsWith('Kaleo Vance - Night Drive - '), base);
  assert.ok(base.length <= 160, String(base.length));
});

test("a copy keeps a sound file's own kind; sound alone is M4A", () => {
  assert.equal(copyExt({ kind: 'file', url: 'https://h/a/song.mp3?x=1' }), 'mp3');
  assert.equal(copyExt({ kind: 'file', url: 'https://h/a/track.oga' }), 'ogg');
  assert.equal(copyExt({ kind: 'file', url: 'https://h/a/track.opus' }), 'opus');
  assert.equal(copyExt({ kind: 'file', url: 'https://h/stream', ext: 'mp3' }), 'mp3');
  assert.equal(copyExt({ kind: 'hls', loose: 'sound' }), 'm4a');
  assert.equal(copyExt({ kind: 'dash', video: false }), 'm4a');
  // A stream that has sound is still a video.
  assert.equal(copyExt({ kind: 'hls', sound: true }), 'mp4');
  assert.equal(copyExt({ kind: 'file', url: 'https://h/v/clip.webm' }), 'webm');
});

test('sound and images go into the same folder as videos, with their own extension', () => {
  assert.equal(outputName('Kaleo Vance - Night Drive', { ext: 'm4a', folder: 'RedDot' }), 'RedDot/Kaleo Vance - Night Drive.m4a');
  assert.equal(outputName('Beach at sunset', { ext: 'jpg', folder: 'RedDot', sub: 'example.com 2026-12-20' }), 'RedDot/example.com 2026-12-20/Beach at sunset.jpg');
});

test('settings: Audio & images defaults, all on, sound and images as sent', () => {
  const m = withDefaults({}).media;
  // coverFile: off, one file with everything in it (changed 2026-12-20).
  assert.deepEqual(m, { sound: 'src', cover: true, coverFile: false, square: true, tags: true, videoTags: true, image: 'original', imageTags: true });
  assert.equal(withDefaults({ media: { sound: 'mp3' } }).media.sound, 'mp3');
  assert.equal(withDefaults({ media: { sound: 'mp3' } }).media.cover, true);
});

// ------------------------------------------------------------ which sounds get a card

test('a sound gets a card when it is long, or still playing after 5 s; blips never', () => {
  const s = (o) => ({ audio: true, src: 'https://h/a.mp3', srcKind: 'file', duration: 0, played: 0, ...o });
  assert.equal(SOUND_MIN, 30);
  assert.equal(SOUND_PLAYED, 5);
  assert.equal(meaningful(s({ duration: 31 })), true);
  assert.equal(meaningful(s({ duration: 2, played: 2 })), false);
  assert.equal(meaningful(s({ duration: 20, played: 5 })), true);
  assert.equal(meaningful(s({ live: true })), true);
  assert.equal(meaningful(s({ src: '', srcKind: 'none', duration: 200 })), false);
  assert.equal(meaningful(s({ duration: 2, sessionId: 'x' })), true);
});

test('sound players never change the page shape, and are listed after the videos', () => {
  const video = { id: 'v', area: 640 * 360, width: 640, vis: 1 };
  const song = { id: 'a', audio: true, src: 'x', srcKind: 'file', duration: 200 };
  assert.equal(classify([video, song, { ...song, id: 'b' }]), 'single');
  assert.deepEqual(listed([song, video], 'single').cards.map((x) => x.id), ['v', 'a']);
  assert.deepEqual(listed([song], 'feed').cards.map((x) => x.id), ['a']);
});

// ------------------------------------------------------------ what a file is

test("a sound file's first bytes say its kind", () => {
  const head = (s, n = 16) => {
    const b = new Uint8Array(Math.max(n, 40));
    for (let i = 0; i < s.length; i++) b[i] = typeof s[i] === 'number' ? s[i] : s.charCodeAt(i);
    return b;
  };
  assert.equal(soundKind(head('ID3')), 'mp3');
  assert.equal(soundKind(head([0xff, 0xfb, 0x90])), 'mp3');
  assert.equal(soundKind(head([0xff, 0xf1, 0x50])), 'aac');
  const ogg = head('OggS');
  'OpusHead'.split('').forEach((c, i) => (ogg[28 + i] = c.charCodeAt(0)));
  assert.equal(soundKind(ogg), 'opus');
  assert.equal(soundKind(head('OggS')), 'ogg');
  assert.equal(soundKind(head('fLaC')), 'flac');
  assert.equal(soundKind(head('RIFF....WAVE')), 'wav');
  assert.equal(soundKind(head('....ftypM4A ')), 'm4a');
  assert.equal(soundKind(head('....ftypisom'), true), 'mp4');
  assert.equal(soundKind(head([0x1a, 0x45, 0xdf, 0xa3]), false), 'weba');
  assert.equal(soundKind(head('<html>')), '');
});

// ------------------------------------------------------------ ID3

function readId3(bytes) {
  const out = {};
  let i = 10;
  const end = id3Length(bytes);
  while (i + 10 <= end) {
    const id = String.fromCharCode(...bytes.subarray(i, i + 4));
    const size = (bytes[i + 4] << 24) | (bytes[i + 5] << 16) | (bytes[i + 6] << 8) | bytes[i + 7];
    if (!size) break;
    const body = bytes.subarray(i + 10, i + 10 + size);
    if (id[0] === 'T') out[id] = new TextDecoder('utf-16le').decode(body.subarray(3, body.length - 2));
    else out[id] = body;
    i += 10 + size;
  }
  return out;
}

test('an ID3v2.3 tag carries title, artist, album, link and cover', () => {
  const cover = Uint8Array.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const tag = id3Tag({ title: 'Night Drive', artist: 'Kaleo Vánce 🌙', album: 'Lanterns', comment: 'https://music.example.com/t/1', images: [{ data: cover, mimeType: 'image/jpeg' }] });
  assert.equal(String.fromCharCode(...tag.subarray(0, 3)), 'ID3');
  assert.equal(tag[3], 3);
  assert.equal(id3Length(tag), tag.length);
  const f = readId3(tag);
  assert.equal(f.TIT2, 'Night Drive');
  assert.equal(f.TPE1, 'Kaleo Vánce 🌙');
  assert.equal(f.TALB, 'Lanterns');
  assert.ok(f.COMM && f.WXXX && f.APIC);
  // COMM: encoding, language, an empty description, the text, each string with its BOM.
  const comm = Buffer.from(f.COMM);
  assert.equal(comm.toString('latin1', 1, 4), 'eng');
  assert.equal(new TextDecoder('utf-16').decode(comm.subarray(8, comm.length - 2)), 'https://music.example.com/t/1');
  assert.ok(Buffer.from(f.APIC).includes(Buffer.from(cover)));
  assert.equal(id3Tag({}).length, 0);
});

test("tagging an MP3 keeps its sound bytes and replaces the site's own tag", async () => {
  const sound = Uint8Array.from({ length: 4000 }, (_, i) => (i * 7) & 255);
  sound[0] = 0xff;
  sound[1] = 0xfb;
  const old = id3Tag({ title: 'old' });
  const blob = new Blob([old, sound]);
  const out = new Uint8Array(await (await tagMp3(blob, { title: 'Night Drive', artist: 'Kaleo Vance' })).arrayBuffer());
  const n = id3Length(out);
  assert.deepEqual(out.subarray(n), sound);
  assert.equal(readId3(out).TIT2, 'Night Drive');
  // No tags: the very same file.
  assert.equal(await tagMp3(blob, {}), blob);
});

// ------------------------------------------------------------ image tags

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const t = Buffer.from(type, 'latin1');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, c]);
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])), chunk('IDAT', Buffer.from([1, 2, 3])), chunk('IEND', Buffer.alloc(0))]);

function pngChunks(b) {
  const out = [];
  for (let i = 8; i + 12 <= b.length; ) {
    const len = b.readUInt32BE(i);
    const type = b.toString('latin1', i + 4, i + 8);
    const data = b.subarray(i + 8, i + 8 + len);
    out.push({ type, data, ok: b.readUInt32BE(i + 8 + len) === crc(b.subarray(i + 4, i + 8 + len)) });
    i += 12 + len;
  }
  return out;
}

test('a PNG gets Title and Source as iTXt right after IHDR, every CRC right', () => {
  const out = Buffer.from(tagImage(new Uint8Array(PNG), { title: 'Beach at sunset', link: 'https://example.com/p/1' }));
  assert.equal(imageKind(out), 'png');
  const c = pngChunks(out);
  assert.deepEqual(c.map((x) => x.type), ['IHDR', 'iTXt', 'iTXt', 'IDAT', 'IEND']);
  assert.ok(c.every((x) => x.ok));
  const text = c.filter((x) => x.type === 'iTXt').map((x) => x.data.toString('utf8'));
  assert.ok(text.some((t) => t.startsWith('Title') && t.endsWith('Beach at sunset')));
  assert.ok(text.some((t) => t.startsWith('Source') && t.endsWith('https://example.com/p/1')));
  // The picture's own chunks are untouched.
  assert.deepEqual(c.find((x) => x.type === 'IDAT').data, Buffer.from([1, 2, 3]));
});

test('a JPEG gets XMP and a comment after its first header; the picture is untouched', () => {
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const scan = Buffer.from([0xff, 0xda, 0x00, 0x04, 9, 9, 0x11, 0x22, 0xff, 0xd9]);
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), app0, scan]);
  const out = Buffer.from(tagImage(new Uint8Array(jpg), { title: 'Beach', link: 'https://example.com/p/1' }));
  assert.equal(imageKind(out), 'jpg');
  assert.deepEqual(out.subarray(0, 2 + app0.length), jpg.subarray(0, 2 + app0.length));
  assert.ok(out.includes(Buffer.from('http://ns.adobe.com/xap/1.0/\0')));
  assert.ok(out.includes(Buffer.from('https://example.com/p/1')));
  assert.deepEqual(out.subarray(out.length - scan.length), scan);
});

test('a simple WebP has no room for tags and stays as sent; SVG gets a comment', () => {
  const vp8 = Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.from([8, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8])]);
  assert.equal(imageKind(vp8), 'webp');
  assert.deepEqual(Buffer.from(tagImage(new Uint8Array(vp8), { title: 't', link: 'https://e/x' })), vp8);
  const svg = Buffer.from('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const out = Buffer.from(tagImage(new Uint8Array(svg), { title: 'Dot -- art', link: 'https://e/x' })).toString();
  assert.ok(out.startsWith('<?xml version="1.0"?>\n<!-- Dot - - art'), out);
  assert.ok(out.endsWith('</svg>'));
  // Nothing to write: the same bytes.
  assert.deepEqual(Buffer.from(tagImage(new Uint8Array(PNG), {})), PNG);
});

// ------------------------------------------------------------ originals

test('srcset: the biggest candidate, by width or density', () => {
  const list = parseSrcset('a.jpg 400w, b.jpg 1600w, c.jpg 800w', 'https://h/p/');
  assert.equal(list.length, 3);
  assert.equal(largest(['a.jpg 400w, b.jpg 1600w, c.jpg 800w'], 'https://h/p/').url, 'https://h/p/b.jpg');
  assert.equal(largest(['x1.jpg 1x, x3.jpg 3x, x2.jpg 2x'], 'https://h/p/').url, 'https://h/p/x3.jpg');
  // Commas inside an address are part of it.
  assert.equal(largest(['https://h/i/w_400,h_300/a.jpg 400w, https://h/i/w_1600,h_1200/a.jpg 1600w']).url, 'https://h/i/w_1600,h_1200/a.jpg');
});

test("known sites' originals", () => {
  assert.equal(knownOriginal('https://pbs.twimg.com/media/AbC123?format=jpg&name=small'), 'https://pbs.twimg.com/media/AbC123?format=jpg&name=orig');
  assert.equal(knownOriginal('https://i.pinimg.com/236x/aa/bb/cc/aabbcc.jpg'), 'https://i.pinimg.com/originals/aa/bb/cc/aabbcc.jpg');
  assert.equal(knownOriginal('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Beach.jpg/320px-Beach.jpg'), 'https://upload.wikimedia.org/wikipedia/commons/a/ab/Beach.jpg');
  assert.equal(knownOriginal('https://example.com/a.jpg'), null);
  assert.equal(knownOriginal('not a url'), null);
});

test('where an original is looked for: site, link, srcset, lazy, then what is shown', () => {
  const tries = candidates({ shown: 'https://h/t.jpg', link: 'https://h/full.jpg', srcset: ['https://h/m.jpg 800w, https://h/l.jpg 1600w'], lazy: ['https://h/lazy.jpg'] }).map((c) => [c.why, c.url]);
  assert.deepEqual(tries, [
    ['link', 'https://h/full.jpg'],
    ['srcset', 'https://h/l.jpg'],
    ['lazy', 'https://h/lazy.jpg'],
    ['shown', 'https://h/t.jpg'],
  ]);
  // A link to a page is not an image.
  assert.ok(!candidates({ shown: 'https://h/t.jpg', link: 'https://h/post/12' }).some((c) => c.why === 'link'));
  assert.deepEqual(bestSize({ shown: 'https://h/t.jpg', srcset: ['a.jpg 400w, b.jpg 1600w'], w: 400, h: 250 }), { w: 1600, h: 1000 });
});

test("an image's name: its alt text, a title-like file name, never a code", () => {
  assert.equal(imageName({ alt: '  Beach   at sunset ' }, titleFromUrl), 'Beach at sunset');
  assert.equal(imageName({ alt: 'image', shown: 'https://h/i/harbour-lights.jpg' }, titleFromUrl), 'harbour lights');
  assert.equal(imageName({ alt: '', shown: 'https://cdn.h/i/a8f3c2e1b7d94f60.jpg' }, titleFromUrl), '');
});

// Chrome names a download by its type: an MP3 typed video/mp4 is saved as
// .mp4. Every file is typed by its ending just before it is saved.
test('a saved file is typed by its ending', async () => {
  assert.equal(typeFor('mp3'), 'audio/mpeg');
  assert.equal(typeFor('M4A'), 'audio/mp4');
  assert.equal(typeFor('opus'), 'audio/ogg');
  assert.equal(typeFor('jpg'), 'image/jpeg');
  assert.equal(typeFor('xyz'), '');
  const mp4 = new Blob([new Uint8Array([1, 2, 3])], { type: 'video/mp4' });
  const mp3 = typedAs(mp4, 'mp3');
  assert.equal(mp3.type, 'audio/mpeg');
  assert.deepEqual([...new Uint8Array(await mp3.arrayBuffer())], [1, 2, 3]);
  assert.equal(typedAs(mp4, 'mp4'), mp4, 'already right: the same blob');
  assert.equal(typedAs(mp4, 'xyz'), mp4, 'an unknown ending is left alone');
});
