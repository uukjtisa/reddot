// Design-standard checker (docs/design-standard.md).
// Fails when a colour literal or a raw font stack appears anywhere in the
// extension outside kit/tokens.js. A line may opt out with the marker
// `standard-ok: <reason>` (the reason is required). Debt baseline: zero.
// Run: node scripts/check-standard.mjs
// Self-test: node scripts/check-standard.mjs --selftest

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../extension/', import.meta.url));
const ALLOWED = new Set(['kit/tokens.js']);
const SKIP_DIRS = new Set(['vendor', 'icons']);
const RULES = [
  { name: 'colour literal', re: /#[0-9a-fA-F]{3,8}\b(?![-\w])|\brgba?\(|\bhsla?\(/g },
  { name: 'raw font stack', re: /font-family\s*:(?!\s*var\()/g },
];
// Allowed hash forms that are not colours (HTML entities, URL fragments).
const NOT_COLOUR = /&#\d+;|&#x[0-9a-f]+;|#\/|['"]#\w+['"]\s*\)/gi;

const EXCEPTION = /standard-ok:\s*[A-Za-z]/;

export function findViolations(text) {
  const clean = text.replace(NOT_COLOUR, '');
  const lines = clean.split('\n');
  const found = [];
  for (const rule of RULES) {
    for (const m of clean.matchAll(rule.re)) {
      const line = clean.slice(0, m.index).split('\n').length;
      if (EXCEPTION.test(lines[line - 1])) continue;
      found.push({ rule: rule.name, line, match: m[0] });
    }
  }
  return found;
}

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (!SKIP_DIRS.has(name)) yield* files(p);
    } else if (/\.(js|mjs|css|html)$/.test(name)) yield p;
  }
}

function selftest() {
  const bad = findViolations('.a { color: #ff0000; background: rgba(0,0,0,.5); font-family: Arial; }');
  const good = findViolations('.a { color: var(--c-text); font-family: var(--f-family); } <b>&#8250;</b>');
  const excused = findViolations('.a { color: #000; } /* standard-ok: print fallback */');
  const unexcused = findViolations('.a { color: #000; } /* standard-ok: */');
  if (bad.length !== 3 || good.length !== 0 || excused.length !== 0 || unexcused.length !== 1) {
    console.error('selftest FAILED', { bad, good, excused, unexcused });
    process.exit(1);
  }
  console.log('selftest ok');
}

if (process.argv.includes('--selftest')) selftest();
else {
  let total = 0;
  for (const file of files(ROOT)) {
    const rel = relative(ROOT, file).replace(/\\/g, '/');
    if (ALLOWED.has(rel)) continue;
    for (const v of findViolations(readFileSync(file, 'utf8'))) {
      console.error(`${rel}:${v.line}  ${v.rule}: ${v.match}`);
      total += 1;
    }
  }
  if (total) {
    console.error(`${total} design-standard violation(s)`);
    process.exit(1);
  }
  console.log('design standard: clean');
}
