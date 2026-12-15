// Packs the extension for a release: dist/RedDot.zip, holding one folder
// named RedDot (what a user unzips and loads unpacked, and what About >
// Update now writes over an installed copy). Deflated entries with
// forward-slash paths; the same input always gives the same bytes.
//
//   node scripts/pack.mjs
//
// Checks the result with the extension's own zip reader (kit/zip.js), the
// one Update now uses.

import { deflateRawSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, listZip, readEntry, stripTop } from '../extension/kit/zip.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXT = join(ROOT, 'extension');
const OUT = join(ROOT, 'dist', 'RedDot.zip');
const TOP = 'RedDot';
const SKIP = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

// 1980-01-01 00:00: a fixed date, so the zip only changes when a file does.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

// The licence and its additional terms travel with every copy (GPL-3.0
// sections 4 and 7), beside the manifest.
const LEGAL = ['LICENSE', 'ADDITIONAL-TERMS.md'].map((n) => ({ p: join(ROOT, n), name: `${TOP}/${n}` }));
const files = walk(EXT)
  .map((p) => ({ p, name: `${TOP}/${relative(EXT, p).split('\\').join('/')}` }))
  .filter((f) => !SKIP.test(f.name))
  .concat(LEGAL);
const enc = new TextEncoder();
const locals = [];
const central = [];
let offset = 0;
for (const f of files) {
  const data = readFileSync(f.p);
  const packed = deflateRawSync(data, { level: 9 });
  const stored = packed.length >= data.length;
  const body = stored ? data : packed;
  const nb = enc.encode(f.name);
  const crc = crc32(data);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(0x0800, 6); // names are UTF-8
  lh.writeUInt16LE(stored ? 0 : 8, 8);
  lh.writeUInt16LE(DOS_TIME, 10);
  lh.writeUInt16LE(DOS_DATE, 12);
  lh.writeUInt32LE(crc, 14);
  lh.writeUInt32LE(body.length, 18);
  lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(nb.length, 26);
  const ch = Buffer.alloc(46);
  ch.writeUInt32LE(0x02014b50, 0);
  ch.writeUInt16LE(20, 4);
  ch.writeUInt16LE(20, 6);
  ch.writeUInt16LE(0x0800, 8);
  ch.writeUInt16LE(stored ? 0 : 8, 10);
  ch.writeUInt16LE(DOS_TIME, 12);
  ch.writeUInt16LE(DOS_DATE, 14);
  ch.writeUInt32LE(crc, 16);
  ch.writeUInt32LE(body.length, 20);
  ch.writeUInt32LE(data.length, 24);
  ch.writeUInt16LE(nb.length, 28);
  ch.writeUInt32LE(offset, 42);
  locals.push(lh, nb, body);
  central.push(ch, nb);
  offset += 30 + nb.length + body.length;
}
const cdSize = central.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(files.length, 8);
end.writeUInt16LE(files.length, 10);
end.writeUInt32LE(cdSize, 12);
end.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...locals, ...central, end]);
mkdirSync(join(ROOT, 'dist'), { recursive: true });
writeFileSync(OUT, zip);

// Read it back the way Update now does.
const entries = stripTop(listZip(new Uint8Array(zip)));
let bytes = 0;
for (const e of entries) bytes += (await readEntry(new Uint8Array(zip), e)).length;
const manifest = JSON.parse(new TextDecoder().decode(await readEntry(new Uint8Array(zip), entries.find((e) => e.path === 'manifest.json'))));
if (!manifest.key) throw new Error('the packed manifest has no key: the extension ID would change');
console.log(`dist/RedDot.zip: ${entries.length} files, ${(zip.length / 1024).toFixed(0)} KB (${(bytes / 1024).toFixed(0)} KB unpacked), v${manifest.version}`);
