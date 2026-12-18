// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Which video a direct copy belongs to. A feed loads the streams of every
// clip you scroll past, so "some stream of this page" says nothing: each
// copy has to prove it belongs to the video it is offered under, and one
// that cannot is not offered at all. From the strongest proof down:
//
//   3  it is the address the video is playing
//   2  the video's own addresses (poster, link, player) carry the clip's id
//   1  same length, same picture shape, and loaded before the video was
//      ready; the nearest length wins
//   0  the page has one video and nothing speaks against it

import { otherClip } from './media-id.js';
import { sameMedia } from './streams.js';

// How far a stream's own length may be from what the video reports.
// Measured on real pages: X 0.00, Pinterest 0.00, Instagram 0.04, TikTok
// 0.13 to 0.16. Feeds are full of clips of nearly one length, so there it is
// tight; a page with a single player can afford more.
const FIT = 0.25;
const FIT_ONE = 1.5;
const SAME_LENGTH = 0.002; // two qualities of one clip agree to the millisecond
const READY_SLACK = 500; // ms

const gap = (v, c) => (v.duration && c.duration ? Math.abs(v.duration - c.duration) : null);

// The picture's shape rules a stream out; its size cannot (the player may
// show any quality).
function shapeDiffers(v, c) {
  const sizes = c.sizes?.length ? c.sizes : c.width && c.height ? [[c.width, c.height]] : [];
  if (!v.width || !v.height || !sizes.length) return false;
  const is = v.width / v.height;
  return sizes.every(([w, h]) => Math.abs(w / h / is - 1) > 0.04);
}

// A video that already has its length has loaded its playlist, so a stream
// first asked for after that is another clip's.
const tooLate = (v, c) => !!v.readyAt && !!c.at && c.at > v.readyAt + READY_SLACK;

function proof(v, c, one) {
  if (c.key === v.srcKey) return { level: 3, off: 0 };
  if (otherClip(v.mid, c.mid)) return null;
  const d = gap(v, c);
  const limit = one ? Math.max(FIT_ONE, (v.duration || 0) * 0.005) : FIT;
  if (c.mid && v.mid === c.mid) return { level: 2, off: 0 };
  const shared = (c.ids || []).filter((t) => v.ids?.includes(t)).length;
  if (shared && (d == null || d <= FIT_ONE)) return { level: 2, off: 0, shared };
  // From here on it is the player's own stream (a blob: address); a video
  // playing a plain address has told us what it plays.
  if (v.srcKind === 'file') return null;
  if (d != null) return d <= limit && !shapeDiffers(v, c) && !tooLate(v, c) ? { level: 1, off: d } : null;
  return one && !shapeDiffers(v, c) && (v.srcKind === 'stream' || !c.ok) ? { level: 0, off: 0 } : null;
}

// A copy known to have no sound is only offered when that is how the video
// is: the site's own manifest says so, or it has played without any.
const silentTrap = (v, c) => c.sound === false && (v.sound || !(c.sure || v.quiet));

// videos: every real video of the page, not only the ones with a card, so a
// clip just off screen claims its own stream. { key, frameId, srcKey,
// srcKind, mid, ids, duration, width, height, readyAt, sound, quiet }.
// Returns a Map: video key -> its copies, best first.
export function assignStreams(videos, cands) {
  const out = new Map(videos.map((v) => [v.key, []]));
  const one = videos.length === 1;
  for (const c of cands) {
    if (!c.ok && c.why !== 'encrypted' && c.why !== 'live') continue;
    const inFrame = videos.filter((v) => c.frameId == null || v.frameId === c.frameId);
    let fits = (inFrame.length ? inFrame : videos).map((v) => ({ v, p: proof(v, c, one) })).filter((x) => x.p);
    if (!fits.length) continue;
    const best = Math.max(...fits.map((x) => x.p.level));
    fits = fits.filter((x) => x.p.level === best);
    // An id many clips of the page share (an author's) names none of them:
    // the most in common wins.
    const most = Math.max(...fits.map((x) => x.p.shared || 0));
    if (best === 2) fits = fits.filter((x) => (x.p.shared || 0) === most || (c.mid && x.v.mid === c.mid));
    if (best === 1) fits = [fits.sort((a, b) => a.p.off - b.p.off)[0]];
    for (const { v, p } of fits) if (!silentTrap(v, c)) out.get(v.key).push({ c, ...p });
  }
  for (const [key, list] of out) {
    let keep = list;
    if (list.some((x) => x.level >= 2)) {
      keep = list.filter((x) => x.level >= 2);
      const most = Math.max(...keep.map((x) => x.shared || 0));
      keep = keep.filter((x) => x.level === 3 || !x.shared || x.shared === most);
    } else if (!list.some((x) => x.level === 1)) {
      // Nothing to tell them apart by: offered only when they all agree.
      const lengths = list.filter((x) => x.c.ok && x.c.duration).map((x) => x.c.duration);
      if (lengths.length && Math.max(...lengths) - Math.min(...lengths) > FIT_ONE) keep = list.filter((x) => !x.c.ok);
    } else {
      keep = list.filter((x) => x.level === 1).sort((a, b) => a.off - b.off);
      const first = keep[0];
      // On a page with one player every close fit is another source of it;
      // elsewhere only the nearest clip, in whatever qualities it came.
      keep = keep.filter((x) => (one ? x.off <= Math.max(1, first.off) : Math.abs((x.c.duration || 0) - (first.c.duration || 0)) <= SAME_LENGTH || sameMedia(x.c, first.c)));
    }
    out.set(
      key,
      keep
        .map((x) => x.c)
        .sort((a, b) => Number(b.ok) - Number(a.ok) || (b.height || 0) - (a.height || 0) || a.key.localeCompare(b.key)),
    );
  }
  return out;
}
