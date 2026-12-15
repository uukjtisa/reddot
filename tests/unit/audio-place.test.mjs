import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AudioPlacer, OUT_RATE } from '../../extension/content/audio-place.js';

const block = (n, v = 0.5) => [new Float32Array(n).fill(v), new Float32Array(n).fill(v)];
const total = (blocks) => blocks.reduce((s, b) => s + b.planes[0].length, 0);

test('1x at 48 kHz is a straight copy, continuous across blocks', () => {
  const p = new AudioPlacer(0);
  const a = p.push(block(480), 48000, 1, 0);
  const b = p.push(block(480), 48000, 1, 0.01);
  assert.equal(total(a) + total(b), 960);
  assert.ok(Math.abs(b[0].t - 0.01) < 1e-9);
});

test('2x unpitched input is stretched back to media time', () => {
  const p = new AudioPlacer(0);
  // 0.1 s of wall-clock audio at 2x covers 0.2 s of media.
  const out = p.push(block(4800), 48000, 2, 0);
  const n = total(out);
  assert.ok(Math.abs(n / OUT_RATE - 0.2) < 0.002, `got ${n / OUT_RATE}s`);
});

test('a late block gets silence in front, an early one loses its overlap', () => {
  const p = new AudioPlacer(0);
  p.push(block(4800), 48000, 1, 0); // cursor -> 0.1
  const late = p.push(block(480), 48000, 1, 0.2);
  assert.equal(late.length, 2);
  assert.ok(Math.abs(late[0].planes[0].length / OUT_RATE - 0.1) < 1e-3);
  assert.equal(late[0].planes[0][0], 0);
  const cursor = p.cursor;
  const early = p.push(block(4800), 48000, 1, cursor - 0.05);
  assert.ok(Math.abs(early[0].t - cursor) < 1e-9);
  assert.ok(Math.abs(total(early) / OUT_RATE - 0.05) < 0.002);
});

test('audio from before the run start is dropped', () => {
  const p = new AudioPlacer(5);
  const out = p.push(block(4800), 48000, 1, 4.95);
  assert.ok(Math.abs(out[0].t - 5) < 1e-9);
  assert.ok(Math.abs(total(out) / OUT_RATE - 0.05) < 0.002);
});

test('44.1 kHz input is resampled to 48 kHz', () => {
  const p = new AudioPlacer(0);
  const out = p.push(block(44100), 44100, 1, 0);
  assert.ok(Math.abs(total(out) - 48000) <= 2);
});
