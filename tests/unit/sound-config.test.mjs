// The sound's label: sites' players call plain AAC "HE-AAC", and a file that
// keeps that label plays low and buzzing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trueSound, soundConfig } from '../../extension/kit/sound-config.js';
import { toB64 } from '../../extension/kit/b64.js';

const cfg = (bytes, codec = 'mp4a.40.5') => ({ codec, sampleRate: 44100, numberOfChannels: 2, description: new Uint8Array(bytes) });

test('plain AAC labelled HE-AAC at one rate is written as plain AAC', () => {
  const out = trueSound(cfg([0x2a, 0x12, 0x08, 0x00])); // 44.1 kHz stereo, as a player made it
  assert.deepEqual([...out.description], [0x12, 0x10]);
  assert.equal(out.codec, 'mp4a.40.2');
  assert.equal(out.sampleRate, 44100);
});

test('the rate and the channels are kept', () => {
  // 48 kHz (3), mono (1)
  assert.deepEqual([...trueSound(cfg([0x29, 0x89, 0x88, 0x00])).description], [0x11, 0x88]);
});

test('real HE-AAC, plain AAC and other sound are left alone', () => {
  const he = cfg([0x2b, 0x92, 0x08, 0x00]); // 22.05 kHz, doubled to 44.1
  const lc = cfg([0x12, 0x10], 'mp4a.40.2');
  const opus = cfg([0x2a, 0x12, 0x08, 0x00], 'opus');
  for (const c of [he, lc, opus]) assert.equal(trueSound(c), c);
  assert.equal(trueSound(null), null);
  const bare = { codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2 };
  assert.equal(trueSound(bare), bare);
});

test('a stored catch gets the right label when it is saved', () => {
  const out = soundConfig({ codec: 'mp4a.40.5', mb: 'aac', sampleRate: 44100, numberOfChannels: 2, description: toB64(new Uint8Array([0x2a, 0x12, 0x08, 0x00])) });
  assert.deepEqual([...out.description], [0x12, 0x10]);
  assert.equal(out.mb, undefined);
});
