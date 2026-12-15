// Round B's pure pieces: the updater's zip reader and version compare, the
// settings defaults merge, trim part names, the save-folder name.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { crc32, listZip, readEntry, stripTop } from '../../extension/kit/zip.js';
import { newer } from '../../extension/background/updates.js';
import { withDefaults, DEFAULTS, get } from '../../extension/kit/settings.js';
import { fileClock, partSuffix, outputName, safeFolder } from '../../extension/kit/names.js';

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
  assert.equal(outputName('Pasta', { format: 's', site: 'videos.example.com', folder: '' }), 'Pasta · videos.example.com.mp4');
  assert.match(outputName('Pasta', { format: 'd', date: '2026-12-15T10:00:00', folder: '' }), /^Pasta · 2026-12-15\.mp4$/);
});

test('a typed Downloads folder name is made safe', () => {
  assert.equal(safeFolder('My: Videos?'), 'My Videos');
  assert.equal(safeFolder(''), 'RedDot');
});
