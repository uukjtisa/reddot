// Design-standard checker (docs/design-standard.md).
// Fails when a colour literal or a raw font stack appears anywhere in the
// extension outside kit/tokens.js, or when one class name means two parts
// (below). A line may opt out with the marker `standard-ok: <reason>` (the
// reason is required). Debt baseline: zero.
// Run: node scripts/check-standard.mjs
// Self-test: node scripts/check-standard.mjs --selftest

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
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

// One class, one part. A class with a rule of its own at the top of a
// stylesheet (`.info { ... }`) styles everything that carries it. When that
// class is the first class of one part and an extra class on another part
// (`sub info`), the second part takes the first one's look: an Unfinished
// row once became a 15 px circle that way. A class meant to go on anything
// (`.ph-only`, `.sub`) says so with the marker on its rule's line.
const CLASS_LIST = /class(?:Name)?\s*[=:]\s*["'`]([^"'`$]+)["'`]/g;

export function findCollisions(css, markup) {
  const own = new Set();
  for (const line of css.split('\n')) {
    const m = line.match(/^\.([\w-]+)(?=[\s{:,.[])/);
    if (m && !EXCEPTION.test(line)) own.add(m[1]);
  }
  const uses = [];
  for (const { name, text } of markup) {
    for (const m of text.matchAll(CLASS_LIST)) uses.push({ name, line: text.slice(0, m.index).split('\n').length, cls: m[1].trim().split(/\s+/) });
  }
  const parts = new Map();
  for (const u of uses) if (own.has(u.cls[0]) && !parts.has(u.cls[0])) parts.set(u.cls[0], u);
  const found = [];
  for (const u of uses) {
    for (const c of u.cls.slice(1)) {
      const part = parts.get(c);
      if (part && part.cls[0] !== u.cls[0]) found.push({ cls: c, part, other: u });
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
  const page = [{ name: 'p.html', text: '<b class="info">i</b><p class="sub info">x</p><p class="sub only">y</p>' }];
  const clash = findCollisions('.info { width: 15px; }\n.sub { color: var(--c-textDim); }', page);
  const allowed = findCollisions('.info { width: 15px; }\n.only { display: none; } /* standard-ok: goes on any part */', page);
  if (bad.length !== 3 || good.length !== 0 || excused.length !== 0 || unexcused.length !== 1 || clash.length !== 1 || clash[0].cls !== 'info' || allowed.length !== 1) {
    console.error('selftest FAILED', { bad, good, excused, unexcused, clash, allowed });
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
  const all = [...files(ROOT)];
  for (const css of all.filter((f) => f.endsWith('.css'))) {
    const markup = all.filter((f) => dirname(f) === dirname(css) && /\.(js|html)$/.test(f)).map((f) => ({ name: basename(f), text: readFileSync(f, 'utf8') }));
    for (const { cls, part, other } of findCollisions(readFileSync(css, 'utf8'), markup)) {
      console.error(`${relative(ROOT, css).replace(/\\/g, '/')}  one class, two parts: .${cls} is "${part.cls.join(' ')}" (${part.name}:${part.line}) and also on "${other.cls.join(' ')}" (${other.name}:${other.line})`);
      total += 1;
    }
  }
  if (total) {
    console.error(`${total} design-standard violation(s)`);
    process.exit(1);
  }
  console.log('design standard: clean');
}
