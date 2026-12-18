// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// What a piece of media holds, read from its first bytes: picture, sound,
// how long, how big. Enough to know a copy would come out silent before it
// is offered. Reads MP4 (plain and fragmented), MPEG-TS and bare audio.

const AUDIO_TS = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87, 0xc1, 0xc2]);
const VIDEO_TS = new Set([0x01, 0x02, 0x10, 0x1b, 0x24, 0x33]);

// { video, audio, duration, width, height, need }. need > 0: the file's
// index (moov) starts at `from` and ends at `need`, past these bytes.
// null: not media this reader knows, or only a piece with no index.
export function sniff(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 8) return null;
  const tag = String.fromCharCode(b[4], b[5], b[6], b[7]);
  if (/^(ftyp|styp|moov|free|skip|mdat|sidx|moof|wide)$/.test(tag)) return sniffMp4(b);
  if (b[0] === 0x47 && (b.length < 189 || b[188] === 0x47)) return sniffTs(b);
  const id3 = b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33;
  if (id3 || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { video: false, audio: true, duration: 0, width: 0, height: 0, need: 0 };
  return null;
}

// Text where a video should be: the page or message a site refuses with,
// sometimes with a success code, or subtitles sent as video/mp4 (TikTok).
// Every video format has control bytes right at its start; text has none.
export function isText(bytes) {
  const b = (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).subarray(0, 64);
  return b.length > 0 && b.every((x) => x > 31 || (x > 8 && x < 14));
}

function* boxes(dv, start, end) {
  let at = start;
  while (at + 8 <= end) {
    let size = dv.getUint32(at);
    const type = String.fromCharCode(dv.getUint8(at + 4), dv.getUint8(at + 5), dv.getUint8(at + 6), dv.getUint8(at + 7));
    let head = 8;
    if (size === 1 && at + 16 <= end) {
      size = Number(dv.getBigUint64(at + 8));
      head = 16;
    } else if (size === 0) size = Infinity; // to the end of the file
    if (size < head) return;
    yield { type, at, body: at + head, end: at + size };
    at += size;
  }
}

// timescale and duration share one layout in mvhd and mdhd.
function times(dv, box) {
  const long = dv.getUint8(box.body) === 1;
  const scale = dv.getUint32(box.body + (long ? 20 : 12));
  const raw = long ? Number(dv.getBigUint64(box.body + 24)) : dv.getUint32(box.body + 16);
  const unknown = raw === 0xffffffff || raw > Number.MAX_SAFE_INTEGER;
  return { scale, seconds: scale && !unknown ? raw / scale : 0 };
}

function sniffMp4(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = { video: false, audio: false, duration: 0, width: 0, height: 0, from: 0, need: 0 };
  let found = false;
  let sidx = 0;
  let next = 0;
  for (const box of boxes(dv, 0, b.length)) {
    next = box.end;
    if (box.type === 'moov') {
      if (box.end > b.length) return { ...out, from: box.at, need: box.end };
      found = true;
      readMoov(dv, box, out);
    } else if (box.type === 'sidx' && box.end <= b.length) sidx += readSidx(dv, box);
    else if (box.type === 'moof') break;
  }
  if (!found) {
    // The index can stand after the media: say where to look.
    return Number.isFinite(next) && next > b.length ? { ...out, from: next, need: next + 1 } : null;
  }
  if (!out.duration) out.duration = sidx;
  return out;
}

function readMoov(dv, moov, out) {
  let scale = 0;
  let movie = 0;
  let tracks = 0;
  let fragments = 0;
  for (const box of boxes(dv, moov.body, moov.end)) {
    if (box.type === 'mvhd') ({ scale, seconds: movie } = times(dv, box));
    else if (box.type === 'mvex') {
      for (const x of boxes(dv, box.body, box.end)) {
        if (x.type === 'mehd' && scale) fragments = (dv.getUint8(x.body) === 1 ? Number(dv.getBigUint64(x.body + 4)) : dv.getUint32(x.body + 4)) / scale;
      }
    } else if (box.type === 'trak') {
      let kind = '';
      let length = 0;
      let w = 0;
      let h = 0;
      for (const x of boxes(dv, box.body, box.end)) {
        if (x.type === 'tkhd') {
          w = dv.getUint32(x.end - 8) >>> 16;
          h = dv.getUint32(x.end - 4) >>> 16;
        } else if (x.type === 'mdia') {
          for (const y of boxes(dv, x.body, x.end)) {
            if (y.type === 'mdhd') length = times(dv, y).seconds;
            else if (y.type === 'hdlr') kind = String.fromCharCode(...[8, 9, 10, 11].map((i) => dv.getUint8(y.body + i)));
          }
        }
      }
      if (kind === 'vide') Object.assign(out, { video: true, width: w, height: h });
      else if (kind === 'soun') out.audio = true;
      else continue;
      tracks = Math.max(tracks, length);
    }
  }
  out.duration = fragments || tracks || movie;
}

function readSidx(dv, box) {
  const long = dv.getUint8(box.body) === 1;
  const scale = dv.getUint32(box.body + 8);
  let at = box.body + 12 + (long ? 16 : 8) + 2;
  const count = dv.getUint16(at);
  at += 2;
  let sum = 0;
  for (let i = 0; i < count && at + 12 <= box.end; i++, at += 12) sum += dv.getUint32(at + 4);
  return scale ? sum / scale : 0;
}

// MPEG-TS lists its streams in a table (PMT) near the start.
function sniffTs(b) {
  let pmt = -1;
  for (let at = 0; at + 188 <= b.length; at += 188) {
    if (b[at] !== 0x47) return null;
    if (!(b[at + 1] & 0x40)) continue; // a table starts in a packet with this flag
    const pid = ((b[at + 1] & 0x1f) << 8) | b[at + 2];
    if (pid !== 0 && pid !== pmt) continue;
    let p = at + 4;
    if (b[at + 3] & 0x20) p += 1 + b[p];
    p += 1 + b[p];
    const end = Math.min(at + 188, p + 3 + (((b[p + 1] & 0x0f) << 8) | b[p + 2]) - 4);
    if (pid === 0) {
      for (let q = p + 8; q + 4 <= end; q += 4) if ((b[q] << 8) | b[q + 1]) pmt = ((b[q + 2] & 0x1f) << 8) | b[q + 3];
      continue;
    }
    const out = { video: false, audio: false, duration: 0, width: 0, height: 0, need: 0 };
    let q = p + 12 + (((b[p + 10] & 0x0f) << 8) | b[p + 11]);
    while (q + 5 <= end) {
      if (VIDEO_TS.has(b[q])) out.video = true;
      if (AUDIO_TS.has(b[q])) out.audio = true;
      q += 5 + (((b[q + 3] & 0x0f) << 8) | b[q + 4]);
    }
    return out;
  }
  return null;
}
