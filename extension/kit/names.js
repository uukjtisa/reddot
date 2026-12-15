// File names and session keys.

const ILLEGAL = /[<>:"/\\|?*\u0000-\u001f]+/g;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

export const FOLDER = 'RedDot';

export function safeTitle(title, fallback = 'video') {
  let t = String(title || '').replace(ILLEGAL, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/[. ]+$/g, '');
  if (!t || RESERVED.test(t)) t = fallback;
  if (t.length > 120) t = t.slice(0, 120).trim();
  return t;
}

// A direct copy keeps a plain file's own container; streams become MP4.
export function copyExt(candidate) {
  if (candidate?.kind !== 'file') return 'mp4';
  return (/\.(mp4|webm|m4v|mov|mkv)(\?|#|$)/i.exec(candidate.url || '')?.[1] || 'mp4').toLowerCase();
}

export function outputName(title, { partial = false, ext = 'mp4' } = {}) {
  return `${FOLDER}/${safeTitle(title)}${partial ? ' (partial)' : ''}.${ext}`;
}

// A direct copy's file name, when it reads like a title a person gave it
// ("week-3_lecture.mp4" -> "week 3 lecture"). CDN names are not titles:
// hashes, ids, numbers, and the words every stream uses are refused.
const NOT_TITLES = new Set(['video', 'videos', 'index', 'master', 'playlist', 'manifest', 'chunk', 'segment', 'media', 'stream', 'output', 'file', 'download', 'source', 'main', 'default', 'hls', 'dash', 'audio', 'init', 'mp4', 'clip', 'play']);
export function titleFromUrl(url) {
  let base = '';
  try {
    base = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
  } catch {
    return '';
  }
  const words = base
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[-_.+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = words.split(' ').filter(Boolean);
  const real = parts.filter((w) => /^[\p{L}]{2,}/u.test(w) && !/^[a-f0-9]{8,}$/i.test(w) && !NOT_TITLES.has(w.toLowerCase()));
  // Hash-like runs (long, no vowels, or mixed letters and digits) are ids.
  const idLike = (w) => w.length >= 12 || (/\d/.test(w) && /[a-z]/i.test(w) && w.length >= 6) || !/[aeiouy]/i.test(w);
  const good = real.filter((w) => !idLike(w));
  if (good.length < 2 || good.length < parts.length / 2) return '';
  return words.slice(0, 80);
}

// Which recording a video belongs to. Site + length is what survives an ad
// redirect, a reload or a reopened tab (URLs carry tracking parameters and
// redirect hops). On its own it is too weak where many clips share a length
// (reels, feeds), so two sharper hints join it when they exist:
// - srcPath: the path of a plain https source (no query: CDNs sign those);
// - link: the clip's own address (/shorts/ID, /@u/video/ID, /status/ID ...).
// Two keys only disagree on a hint both of them have.
export function videoKey(pageUrl, duration, { src = '', link = '', reel = false } = {}) {
  let host = '';
  let path = '';
  try {
    const u = new URL(pageUrl);
    host = u.hostname.replace(/^www\./, '');
    path = u.pathname;
  } catch {
    /* opaque URL */
  }
  const key = {
    host,
    path,
    url: pageUrl,
    duration: Number.isFinite(duration) ? Math.round(duration * 10) / 10 : null,
  };
  const sp = srcPathOf(src);
  if (sp) key.srcPath = sp;
  if (link && link !== pageUrl) key.link = link;
  if (reel) key.reel = true;
  return key;
}

// One stream, whatever token its address carries this time.
export function streamKey(url) {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
  } catch {
    return url;
  }
}

export function srcPathOf(src) {
  if (!/^https?:/i.test(src || '')) return null;
  try {
    const u = new URL(src);
    return `${u.hostname.split('.').slice(-2).join('.')}${u.pathname}`;
  } catch {
    return null;
  }
}

// The clip a key points at: its own link when known, else the page path.
export function clipOf(key) {
  const raw = key?.link || key?.url || '';
  try {
    const u = new URL(raw);
    const id = CLIP_QUERY.map((q) => u.searchParams.get(q)).find(Boolean);
    return `${u.hostname.replace(/^www\./, '')}${u.pathname}${id ? `?${id}` : ''}`;
  } catch {
    return key?.path || '';
  }
}
const CLIP_QUERY = ['v', 'id', 'video', 'clip'];

export function sameVideo(a, b) {
  if (!a || !b || a.host !== b.host) return false;
  if (a.duration == null || b.duration == null) {
    return a.duration == null && b.duration == null && clipOf(a) === clipOf(b);
  }
  if (Math.abs(a.duration - b.duration) > 0.5) return false;
  if (a.srcPath && b.srcPath && a.srcPath !== b.srcPath) return false;
  // Reels and feeds: many clips share a length, so the clip address must
  // match too (unless both sources already proved it).
  if ((a.reel || b.reel || a.link || b.link) && !(a.srcPath && b.srcPath) && clipOf(a) !== clipOf(b)) return false;
  return true;
}

// 64-bit difference hash of a 9x8 grey thumbnail, as 16 hex digits. Two
// frames of the same clip at the same moment differ by a few bits; different
// clips by ~half of them.
export function dHash(grey9x8) {
  let hex = '';
  for (let row = 0; row < 8; row++) {
    let nib = 0;
    let bits = 0;
    for (let col = 0; col < 8; col++) {
      nib = (nib << 1) | (grey9x8[row * 9 + col] > grey9x8[row * 9 + col + 1] ? 1 : 0);
      bits += 1;
      if (bits === 4) {
        hex += nib.toString(16);
        nib = 0;
        bits = 0;
      }
    }
  }
  return hex;
}

export function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

export function clock(seconds) {
  if (!Number.isFinite(seconds)) return '--:--';
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
