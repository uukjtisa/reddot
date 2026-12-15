// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// What kind of page the dock is looking at, read from the videos it reports.
// The dock never asks; it re-reads the page every second.
//
//   single  one real player                       one open card, as before
//   multi   a few players (course page, article)  one card each
//   reel    one full-view clip you swipe          the card follows the clip
//   feed    many small autoplaying players        on-screen ones only, "+N more"

// Addresses that name one clip. Used for a clip's own link and for reels.
export const CLIP_PATH = /\/(shorts|reels?|video|videos|status|clip|clips|watch|v|embed)\/[^/?#]+|\/watch\?(?:.*&)?v=/i;
const REEL_PAGE = /\/(shorts|reels?)(\/|$)|tiktok\.com\/(@[^/]+\/video\/|foryou|following|$)|tiktok\.com\/?$/i;

// A video counts when it is on screen at a usable size, has a picture, or is
// being recorded. Invisible 0x0 and tracker-sized elements never do.
export function meaningful(v) {
  if (v.sessionId) return true;
  if (v.area < 120 * 68) return false;
  return v.width > 0 || v.vis > 0;
}

export function classify(videos, pageUrl = '') {
  const real = videos.filter(meaningful);
  const onScreen = real.filter((v) => v.vis >= 0.3);
  if (real.length > 3) {
    const big = onScreen.find((v) => v.portrait && v.vis >= 0.6 && v.rect && v.viewH && v.rect.h >= v.viewH * 0.5);
    if (big && (REEL_PAGE.test(pageUrl) || onScreen.length === 1)) return 'reel';
    return 'feed';
  }
  if (REEL_PAGE.test(pageUrl) && onScreen.length >= 1) return 'reel';
  if (onScreen.length === 1 && onScreen[0].portrait && onScreen[0].rect && onScreen[0].viewH && onScreen[0].rect.h >= onScreen[0].viewH * 0.6 && real.length > 1) return 'reel';
  if (real.length >= 2) return 'multi';
  return 'single';
}

// Which videos get a card. Recording ones always do. On feeds and reels only
// what is on screen (or playing) is listed; the rest is counted.
export function listed(videos, shape) {
  const real = videos.filter(meaningful);
  if (shape === 'single' || shape === 'multi') return { cards: real, more: 0 };
  const show = real.filter((v) => v.sessionId || v.vis >= 0.3 || (shape === 'feed' && !v.paused && v.vis > 0));
  return { cards: show, more: real.length - show.length };
}
