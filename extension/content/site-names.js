// Names for videos on sites that say who posted a clip and what it is, in
// places the generic search cannot reach (a TikTok caption sits beside the
// player, not above it; a YouTube title is far from the player).
//
// Each rule returns { name, who } or null. Selectors are the sites' own test
// hooks (data-e2e, data-testid), element names and attributes, which change
// far less often than their generated class names. A rule that finds nothing
// falls back to the generic search in describe.js.

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const text = (el) => clean(el?.textContent);

// "Some title | Messenger" -> "Some title"; "(3) Inbox" -> "Inbox".
const SITE_SUFFIX = /\s*[|\-–—•·/]\s*(YouTube|TikTok|X|Twitter|Facebook|Instagram|Messenger|Reddit|Vimeo|Twitch|Dailymotion|Bilibili)\s*$/i;
export const stripSite = (t) => clean(String(t || '').replace(/^\(\d+\+?\)\s*/, '').replace(SITE_SUFFIX, ''));

// A caption made short enough for a file name: trailing hashtags and
// mentions go, and it is cut at a word, not mid-word.
export function shortCaption(s, max = 80) {
  let t = clean(s);
  const bare = clean(t.replace(/(\s*[#@][\p{L}\p{N}_.]+)+\s*$/u, ''));
  if (bare.length >= 4) t = bare;
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const at = cut.lastIndexOf(' ');
  return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

const handle = (s) => {
  const m = /@[\p{L}\p{N}_.]{2,}/u.exec(String(s || ''));
  return m ? m[0] : '';
};

const up = (node) => node.parentElement || (node.getRootNode?.() instanceof ShadowRoot ? node.getRootNode().host : null);
const holdsOthers = (node) => (node.querySelectorAll?.('video').length || 0) > 1;

// The nearest container around the video that holds `sel` and no other
// player: the clip's own post or feed item.
function around(v, sel, depth = 14) {
  let node = v;
  for (let i = 0; i < depth; i++) {
    node = up(node);
    if (!node || node === document.body) return null;
    if (holdsOthers(node)) return null;
    if (node.querySelector?.(sel)) return node;
  }
  return null;
}

const join = (who, what) => (who && what ? `${who} · ${what}` : what || who || '');

const RULES = [
  {
    host: /(^|\.)tiktok\.com$/,
    find(v, main) {
      const DESC = '[data-e2e="video-desc"], [data-e2e="browse-video-desc"], [data-e2e$="-video-desc"]';
      const WHO = '[data-e2e="video-author-uniqueid"], [data-e2e="browse-username"], [data-e2e$="author-uniqueid"]';
      const unit = around(v, `${DESC}, ${WHO}`);
      let what = text(unit?.querySelector(DESC));
      let who = text(unit?.querySelector(WHO));
      if (!what && main) {
        what = text(document.querySelector(DESC));
        who = who || text(document.querySelector(WHO));
      }
      if (!who) who = handle(decodeURIComponent(location.pathname));
      if (who && !who.startsWith('@')) who = `@${who}`;
      return { name: join(who, shortCaption(what)), who };
    },
  },
  {
    host: /(^|\.)(x|twitter)\.com$/,
    find(v) {
      const post = v.closest('article');
      if (!post || holdsOthers(post)) return null;
      const who = handle(text(post.querySelector('[data-testid="User-Name"]')));
      return { name: join(who, shortCaption(text(post.querySelector('[data-testid="tweetText"]')))), who };
    },
  },
  {
    host: /(^|\.)instagram\.com$/,
    find(v) {
      const post = v.closest('article') || around(v, 'h1');
      if (!post || holdsOthers(post)) return null;
      let who = '';
      for (const a of post.querySelectorAll('a[href]')) {
        const m = /^\/([A-Za-z0-9._]{2,30})\/?$/.exec(new URL(a.href, location.href).pathname);
        if (m && !['explore', 'reels', 'reel', 'p', 'stories', 'accounts'].includes(m[1])) {
          who = `@${m[1]}`;
          break;
        }
      }
      return { name: join(who, shortCaption(text(post.querySelector('h1')))), who };
    },
  },
  {
    host: /(^|\.)youtube\.com$/,
    find(v, main) {
      const reel = v.closest('ytd-reel-video-renderer') || document.querySelector('ytd-reel-video-renderer[is-active]');
      if (location.pathname.startsWith('/shorts/') && reel) {
        const what = text(reel.querySelector('yt-shorts-video-title-view-model, [class*="ShortsVideoTitle"], h2'));
        const who = handle(text(reel.querySelector('[class*="ChannelName"], ytd-channel-name, a[href^="/@"]')));
        return { name: join(who, shortCaption(what)), who };
      }
      if (!main) return null;
      const what = text(document.querySelector('ytd-watch-metadata h1, h1.ytd-watch-metadata, #title h1'));
      const who = text(document.querySelector('ytd-watch-metadata #channel-name a, #owner #channel-name a'));
      return { name: what, who };
    },
  },
  {
    host: /(^|\.)reddit\.com$/,
    find(v) {
      let node = v;
      for (let i = 0; i < 20 && node; i++) {
        if (node.tagName === 'SHREDDIT-POST') {
          const who = node.getAttribute('author') ? `u/${node.getAttribute('author')}` : '';
          return { name: shortCaption(clean(node.getAttribute('post-title'))), who };
        }
        node = up(node);
      }
      return null;
    },
  },
  {
    host: /(^|\.)facebook\.com$/,
    find(v) {
      const MSG = '[data-ad-preview="message"], [data-ad-comet-preview="message"]';
      const post = v.closest('[role="article"]') || around(v, MSG);
      if (!post || holdsOthers(post)) return null;
      const who = text(post.querySelector('[data-ad-rendering-role="profile_name"], h2 a, h3 a, strong a'));
      return { name: join(who, shortCaption(text(post.querySelector(MSG)))), who };
    },
  },
];

export function siteName(v, main) {
  const host = location.hostname;
  for (const rule of RULES) {
    if (!rule.host.test(host)) continue;
    try {
      const got = rule.find(v, main);
      if (got && (got.name || got.who)) return got;
    } catch {
      /* the site changed its page; fall back to the generic search */
    }
    return null;
  }
  return null;
}
