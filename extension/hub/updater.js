// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Update now (About > Version, on a computer): writes the new release into
// the folder RedDot was loaded from, then reloads RedDot.
//
//   1. The folder: asked for once with the folder picker, kept in IndexedDB
//      (kit/fs-store.js, "reddot"), and checked: its manifest.json must carry
//      RedDot's own key (the one that pins the extension's ID).
//   2. RedDot.zip from the release, every file CRC-checked; its manifest must
//      carry the same key and a newer version.
//   3. Every file written, manifest.json last: a half-written update still
//      loads as the old version.
//   4. chrome.runtime.reload().
// Files the new version no longer has are left in place; they are not loaded.

import { listZip, readEntry, stripTop } from '../kit/zip.js';
import { getHandle, setHandle } from '../kit/fs-store.js';
import { newer } from '../background/updates.js';

const KEY = 'reddot';

async function readText(dir, name) {
  const fh = await dir.getFileHandle(name);
  return (await fh.getFile()).text();
}

function sameKey(manifest) {
  const mine = chrome.runtime.getManifest().key;
  return !!mine && manifest?.key === mine;
}

// The folder RedDot runs from, asked for (and checked) when needed.
export async function reddotFolder({ ask = true } = {}) {
  let dir = await getHandle(KEY).catch(() => null);
  if (dir) {
    let perm = await dir.queryPermission({ mode: 'readwrite' });
    if (perm === 'prompt' && ask) perm = await dir.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') dir = null;
  }
  if (!dir) {
    if (!ask) return null;
    dir = await showDirectoryPicker({ id: 'reddot-folder', mode: 'readwrite' });
  }
  let manifest = null;
  try {
    manifest = JSON.parse(await readText(dir, 'manifest.json'));
  } catch {
    throw new Error('That folder has no manifest.json. Pick the folder you loaded RedDot from (the one with manifest.json in it).');
  }
  if (!sameKey(manifest)) throw new Error('That folder holds a different extension. Pick the folder you loaded RedDot from.');
  await setHandle(KEY, dir);
  return dir;
}

export const hasFolder = async () => !!(await getHandle(KEY).catch(() => null));

async function writeFile(root, path, bytes) {
  const parts = path.split('/');
  let dir = root;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
  const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
}

// step(text, share 0..1) reports progress.
export async function updateNow(info, step = () => {}) {
  if (!info?.zip) throw new Error('This release has no RedDot.zip to install. Use the release page.');
  const dir = await reddotFolder();
  step('Downloading RedDot.zip…', 0.1);
  const res = await fetch(info.zip, { cache: 'no-store' });
  if (!res.ok) throw new Error(`The download failed (${res.status}).`);
  const buf = new Uint8Array(await res.arrayBuffer());
  const files = stripTop(listZip(buf));
  const man = files.find((f) => f.path === 'manifest.json');
  if (!man) throw new Error('The release zip has no manifest.json.');
  step(`Checking ${files.length} files against the release…`, 0.3);
  const data = new Map();
  for (const f of files) data.set(f.path, await readEntry(buf, f));
  const manifest = JSON.parse(new TextDecoder().decode(data.get('manifest.json')));
  if (!sameKey(manifest)) throw new Error('The release is for a different extension ID; not installed.');
  if (!newer(manifest.version, chrome.runtime.getManifest().version)) throw new Error(`The release (v${manifest.version}) is not newer than this one.`);
  const order = files.map((f) => f.path).filter((p) => p !== 'manifest.json');
  let i = 0;
  for (const p of order) {
    await writeFile(dir, p, data.get(p));
    i += 1;
    if (i % 5 === 0) step(`Writing the files into RedDot (manifest last)… ${i}/${order.length}`, 0.35 + (0.55 * i) / order.length);
  }
  await writeFile(dir, 'manifest.json', data.get('manifest.json'));
  step('Reloading RedDot…', 1);
  setTimeout(() => chrome.runtime.reload(), 400);
  return { version: manifest.version, files: files.length };
}
