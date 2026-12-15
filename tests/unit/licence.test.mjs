// Every file RedDot's author wrote names its licence and the additional
// terms (GPL-3.0 section 7 wants the notice in the source files), and the
// release zip carries both texts. vendor/ keeps its own licences.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const walk = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'vendor' ? [] : walk(join(d, e.name))) : [join(d, e.name)],
  );

test('every authored extension file carries the licence notice', () => {
  const missing = walk(join(ROOT, 'extension'))
    .filter((f) => ['.js', '.css', '.html'].includes(extname(f)))
    .filter((f) => {
      const head = readFileSync(f, 'utf8').split(/\r?\n/, 3).join('\n');
      return !(head.includes('GPL-3.0-only') && head.includes('ADDITIONAL-TERMS.md'));
    });
  assert.deepEqual(missing, [], 'add the one-line notice from any other file to the top of these');
});

test('the licence texts exist and the packer ships them', () => {
  assert.ok(existsSync(join(ROOT, 'LICENSE')));
  assert.ok(existsSync(join(ROOT, 'ADDITIONAL-TERMS.md')));
  const pack = readFileSync(join(ROOT, 'scripts', 'pack.mjs'), 'utf8');
  assert.match(pack, /'LICENSE', 'ADDITIONAL-TERMS\.md'/);
});
