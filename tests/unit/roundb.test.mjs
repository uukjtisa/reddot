// Round B's pure pieces: the updater's zip reader and version compare, the
// settings defaults merge, trim part names, the save-folder name.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { crc32, listZip, readEntry, stripTop } from '../../extension/kit/zip.js';
import { newer } from '../../extension/background/updates.js';
import { withDefaults, DEFAULTS, get } from '../../extension/kit/settings.js';
import { fileClock, partSuffix, outputName, safeFolder, fileBase, cleanParts, lengthText } from '../../extension/kit/names.js';
import { processing, stateOf, shareOf, watchStill } from '../../extension/kit/processing.js';

// A zip built the way zip tools write one: local headers, data, central
// directory, end record. deflate=false stores the bytes as they are.
function makeZip(files, { deflate = true, badCrc = null } = {}) {
  const enc = new TextEncoder();
  const locals = [];
  const cents = [];
  let off = 0;
  for (const [name, text] of files) {
    const data = enc.encode(text);
    const body = deflate ? new Uint8Array(deflateRawSync(data)) : data;
    const nb = enc.encode(name);
    const crc = name === badCrc ? (crc32(data) ^ 1) >>> 0 : crc32(data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(8, deflate ? 8 : 0, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, body.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nb.length, true);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(10, deflate ? 8 : 0, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, body.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nb.length, true);
    ch.setUint32(42, off, true);
    locals.push(new Uint8Array(lh.buffer), nb, body);
    cents.push(new Uint8Array(ch.buffer), nb);
    off += 30 + nb.length + body.length;
  }
  const cdSize = cents.reduce((n, b) => n + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, off, true);
  const parts = [...locals, ...cents, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let p = 0;
  for (const b of parts) {
    out.set(b, p);
    p += b.length;
  }
  return out;
}

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('the zip reader lists, inflates and checks every file', async () => {
  for (const deflate of [true, false]) {
    const zip = makeZip(
      [
        ['RedDot/manifest.json', '{"version":"1.3.0"}'],
        ['RedDot/dock/dock.js', 'console.log(1);'.repeat(50)],
        ['RedDot/dock/', ''],
      ],
      { deflate },
    );
    const files = stripTop(listZip(zip));
    assert.deepEqual(files.map((f) => f.path).sort(), ['dock/dock.js', 'manifest.json']);
    const man = files.find((f) => f.path === 'manifest.json');
    assert.equal(new TextDecoder().decode(await readEntry(zip, man)), '{"version":"1.3.0"}');
    const js = files.find((f) => f.path === 'dock/dock.js');
    assert.equal((await readEntry(zip, js)).length, 'console.log(1);'.length * 50);
  }
});

test('a damaged file in the zip is refused', async () => {
  const zip = makeZip([['manifest.json', '{}'], ['a.js', 'x']], { badCrc: 'a.js' });
  const files = stripTop(listZip(zip));
  assert.deepEqual(files.map((f) => f.path).sort(), ['a.js', 'manifest.json']);
  await assert.rejects(readEntry(zip, files.find((f) => f.path === 'a.js')), /Damaged/);
  assert.throws(() => listZip(new Uint8Array(40)), /Not a zip/);
});

test('paths that climb out of the folder are dropped', () => {
  const files = stripTop([{ name: 'RedDot/../evil.js' }, { name: 'RedDot/ok.js' }]);
  assert.deepEqual(files.map((f) => f.path), ['ok.js']);
});

test('newer() compares versions number by number', () => {
  assert.equal(newer('1.3.0', '1.2.0'), true);
  assert.equal(newer('1.10.0', '1.9.9'), true);
  assert.equal(newer('1.2.0', '1.2.0'), false);
  assert.equal(newer('1.2', '1.2.1'), false);
  assert.equal(newer('v2.0.0'.replace(/^v/, ''), '1.99.0'), true);
  assert.equal(newer('', '1.2.0'), false);
});

test('settings: stored values win, unknown keys are dropped, defaults fill the rest', () => {
  const s = withDefaults({ rec: { mute: 'all' }, look: { palette: 'ember' }, bogus: 1, hl: { thick: 5, nope: 1 } });
  assert.equal(s.rec.mute, 'all');
  assert.equal(s.rec.sound, DEFAULTS.rec.sound);
  assert.equal(s.look.palette, 'ember');
  assert.equal(s.hl.thick, 5);
  assert.equal(s.hl.dash, true);
  assert.equal('bogus' in s, false);
  assert.equal('nope' in s.hl, false);
  assert.equal(get(s, 'dock.motion'), 'full');
  assert.equal(withDefaults(null).save.phFolder, 'RedDot');
});

test('trim parts are named with dots and an arrow (no ":" or ">" in Windows names)', () => {
  assert.equal(fileClock(12), '0.12');
  assert.equal(fileClock(75.4), '1.15');
  assert.equal(fileClock(3725), '1.02.05');
  assert.equal(partSuffix({ from: 12, to: 40 }), ' (0.12 → 0.40)');
  assert.equal(partSuffix(null), '');
  assert.equal(outputName('Pasta', { suffix: partSuffix({ from: 12, to: 40 }) }), 'RedDot/Pasta (0.12 → 0.40).mp4');
  assert.equal(outputName(fileBase(['name', 'site'], { name: 'Pasta', site: 'videos.example.com' }), { folder: '' }), 'Pasta · videos.example.com.mp4');
  assert.equal(fileBase(['name', 'date'], { name: 'Pasta', at: new Date('2026-12-15T10:00:00').getTime() }), 'Pasta · 2026-12-15');
});

test('a typed Downloads folder name is made safe', () => {
  assert.equal(safeFolder('My: Videos?'), 'My Videos');
  assert.equal(safeFolder(''), 'RedDot');
});

test('file names from parts: order kept, empty and repeated parts left out', () => {
  const at = new Date('2026-12-19T14:32:05.123').getTime();
  const info = { site: 'x.com', at, duration: 7.2, width: 720, height: 1280, who: '@someone', page: 'Home / X' };
  assert.equal(fileBase(['site', 'date', 'time', 'length'], info), 'x.com · 2026-12-19 · 14.32.05.123 · 7s');
  assert.equal(fileBase(['length', 'quality', 'site'], info), '7s · 720p · x.com');
  assert.equal(fileBase(['name', 'who', 'page'], { ...info, name: 'Home / X' }), 'Home X · @someone');
  assert.equal(fileBase(['site', 'length'], { at }), 'video');
  assert.equal(lengthText(72), '1m12s');
  assert.equal(lengthText(3725), '1h02m05s');
  assert.equal(lengthText(null), '');
});

test('a name too long for a file gives way before the date and time do', () => {
  const at = new Date('2026-12-19T14:32:05.123').getTime();
  const long = fileBase(['name', 'site', 'date', 'time'], { name: 'A very long caption '.repeat(12), site: 'x.com', at });
  assert.ok(long.length <= 120, `${long.length} characters`);
  assert.ok(long.startsWith('A very long caption'));
  assert.ok(long.endsWith(' · x.com · 2026-12-19 · 14.32.05.123'), long);
});

test('the old File name switch carries over to the named list', () => {
  assert.deepEqual(withDefaults({ save: { fileName: 's' } }).save.named, ['name', 'site']);
  assert.deepEqual(withDefaults({ save: { fileName: 'd' } }).save.named, ['name', 'date']);
  assert.deepEqual(withDefaults({ save: { fileName: 'n' } }).save.named, ['name']);
  assert.deepEqual(withDefaults({ save: { fileName: 's', named: ['date', 'name'] } }).save.named, ['date', 'name']);
  assert.deepEqual(withDefaults(null).save.unnamed, ['site', 'date', 'time', 'length']);
});

test('the Processing list: running first, failed until dismissed, saved for a minute', () => {
  const now = 1e12;
  const jobs = [
    { jobId: 'old', phase: 'saved', at: now - 61000, started: 1 },
    { jobId: 'done', phase: 'saved', at: now - 5000, started: 2, bytes: 1.2e6 },
    { jobId: 'bad', phase: 'error', at: now - 3600000, started: 3, message: 'HTTP 403' },
    { jobId: 'b', phase: 'building', pct: 0.41, started: 5 },
    { jobId: 'a', phase: 'downloading', direct: true, pct: 0.624, started: 4 },
    { jobId: 'no', phase: 'cancelled', at: now, started: 6 },
    { jobId: 'skip', phase: 'skipped', at: now, started: 7 },
  ];
  assert.deepEqual(processing(jobs, now).map((j) => j.jobId), ['a', 'b', 'bad', 'done']);
  assert.equal(stateOf(jobs[4]), 'Downloading');
  assert.equal(stateOf(jobs[3]), 'Building MP4');
  assert.equal(stateOf(jobs[3], 25), 'Not moving for 25 s');
  assert.equal(stateOf(jobs[2]), 'Failed: HTTP 403');
  assert.equal(stateOf(jobs[1]), '✓ Saved · 1.2 MB');
  assert.equal(shareOf(jobs[4]), 0.624);
  assert.equal(shareOf({ phase: 'writing', pct: 1 }), null);
  assert.equal(shareOf({ phase: 'writing', pct: 1, wpct: 0.5 }), 0.5);
});

test('a save whose progress stands still is said to, and only while it runs', () => {
  const still = watchStill(20000);
  const j = { jobId: 'x', phase: 'downloading', pct: 0.3 };
  assert.equal(still(j, 1000), 0);
  assert.equal(still(j, 20000), 0);
  assert.equal(still(j, 26000), 25);
  assert.equal(still({ ...j, pct: 0.31 }, 27000), 0);
  assert.equal(still({ ...j, phase: 'writing' }, 90000), 0);
  assert.equal(still({ ...j, phase: 'error' }, 90000), 0);
});

test('name part lists are kept valid', () => {
  assert.deepEqual(cleanParts(['site', 'bogus', 'site'], true), ['name', 'site']);
  assert.deepEqual(cleanParts(['name', 'date'], false), ['date']);
  assert.deepEqual(cleanParts([], false), ['site', 'date', 'time', 'length']);
});
