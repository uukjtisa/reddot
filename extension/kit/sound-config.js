// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// What a sound track is said to be, when it is written to a file or decoded.
//
// Many sites' players label plain AAC as HE-AAC on purpose: it stops the
// browser from tripping when the sound changes kind mid-stream. In the page
// that is harmless. In a file the browser believes it, and voices come out low
// and buzzing. The label gives itself away: real HE-AAC doubles the rate, so
// one whose second rate equals its first is plain AAC.

import { fromB64 } from './b64.js';

const bytesOf = (d) => (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer, d.byteOffset, d.byteLength) : new Uint8Array(d));

// A decoder config with the right label, or the same one when nothing is wrong.
export function trueSound(cfg) {
  if (!cfg?.description || !/^mp4a/i.test(cfg.codec || '')) return cfg;
  const b = bytesOf(cfg.description);
  if (b.length < 4) return cfg;
  const v = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  const rate = (v >>> 23) & 15;
  const channels = (v >>> 19) & 15;
  if (v >>> 27 !== 5 || rate > 12 || ((v >>> 15) & 15) !== rate || ((v >>> 10) & 31) !== 2) return cfg;
  const plain = (2 << 11) | (rate << 7) | (channels << 3);
  return { ...cfg, codec: 'mp4a.40.2', description: new Uint8Array([plain >> 8, plain & 255]) };
}

// The stored form (description as base64) -> a decoder config.
export const soundConfig = (a) =>
  trueSound({ codec: a.codec, sampleRate: a.sampleRate, numberOfChannels: a.numberOfChannels, ...(a.description ? { description: fromB64(a.description) } : {}) });
