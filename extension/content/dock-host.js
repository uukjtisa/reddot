// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Hosts the dock in the top frame: a closed shadow root holding an iframe of
// dock/dock.html. Being an extension page, the dock is immune to the site's
// CSS and scripts.
//
// The dock is a floating window (or its minimised pill). The window logic
// (geometry, drag, resize, snap, the profile of the screen) lives in the dock
// itself (dock/window.js), which knows the settings and keeps the position;
// this host only does what has to happen on the page's side:
//   - tells the dock the page's viewport size (and when it changes),
//   - places the frame where the dock asks (page CSS px),
//   - draws the snap guides along the screen's edges,
//   - carries the window's surface: background, glass blur, corners and
//     shadow. A frame cannot blur the page behind it, so the frame itself is
//     transparent and the blur is this element's.

import { tokens } from '../kit/tokens.js';

const GUIDE = 'position:fixed;pointer-events:none;opacity:0;border-radius:2px;transition:opacity 150ms;';

export class DockHost {
  constructor(tabId) {
    this.tabId = tabId;
    this.host = document.createElement('reddot-dock');
    this.host.style.cssText = [
      'all: initial',
      'position: fixed',
      `top: ${tokens.dock.margin}px`,
      `right: ${tokens.dock.margin}px`,
      `width: ${tokens.dock.width}px`,
      'height: 120px',
      `z-index: ${tokens.z}`,
      'display: block',
      'overflow: hidden',
      `border-radius: 14px`,
      // Hidden until the dock has painted and placed itself: never a blank sheet.
      'visibility: hidden',
      // The frame and its host must agree, or Chrome paints an opaque
      // backdrop behind a frame whose colour scheme differs.
      'color-scheme: dark',
    ].join(';');
    this.ready = false;
    const root = this.host.attachShadow({ mode: 'closed' });
    this.frame = document.createElement('iframe');
    this.frame.src = `${chrome.runtime.getURL('dock/dock.html')}?tab=${tabId}`;
    this.frame.setAttribute('allowtransparency', 'true');
    this.frame.style.cssText = 'all: initial; display: block; width: 100%; height: 100%; border: 0; background: transparent; color-scheme: dark;';
    root.append(this.frame);
    // The guides live outside the host (it clips): in their own fixed layer.
    this.guideLayer = document.createElement('reddot-guides');
    this.guideLayer.style.cssText = `all: initial; position: fixed; inset: 0; pointer-events: none; z-index: ${tokens.z}; display: block;`;
    const groot = this.guideLayer.attachShadow({ mode: 'closed' });
    this.guides = {};
    for (const k of ['l', 'r', 't', 'b']) {
      const g = document.createElement('div');
      g.style.cssText = GUIDE;
      groot.append(g);
      this.guides[k] = g;
    }
    this.onMessage = (e) => {
      if (e.source !== this.frame.contentWindow || !e.data || !e.data.reddot) return;
      const d = e.data;
      if (d.reddot === 'ready') {
        this.ready = true;
        this.host.style.visibility = 'visible';
        this.sendViewport();
      } else if (d.reddot === 'place') {
        this.placeAt(d);
      } else if (d.reddot === 'look') {
        this.look(d);
      } else if (d.reddot === 'guides') {
        this.showGuides(d);
      } else if (d.reddot === 'want-viewport') {
        this.sendViewport();
      } else if (d.reddot === 'close') {
        this.destroy();
      }
    };
    window.addEventListener('message', this.onMessage);
    this.onFs = () => {
      this.place();
      this.sendViewport();
    };
    document.addEventListener('fullscreenchange', this.onFs);
    let raf = 0;
    this.onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => this.sendViewport());
    };
    window.addEventListener('resize', this.onResize);
    // Never left invisible: if the dock cannot say it is ready, show it anyway.
    this.fallback = setTimeout(() => {
      this.ready = true;
      this.host.style.visibility = 'visible';
    }, 1500);
    this.place();
  }

  // The frame's own window: told the page's viewport (page CSS px).
  sendViewport() {
    const vv = window.visualViewport;
    this.frame.contentWindow?.postMessage(
      { reddot: 'viewport', w: document.documentElement.clientWidth || innerWidth, h: innerHeight, vvh: vv ? vv.height : innerHeight, fs: !!document.fullscreenElement },
      '*',
    );
  }

  // The frame takes its new place and size at once; only transform and
  // opacity animate (on the compositor). Animating width/height resized the
  // cross-site frame every frame, which stalled the page's own painting: the
  // video jerked and a recording came out rough on every minimise/restore.
  // A move slides from where it was; a new size (window <-> pill) grows in.
  placeAt(d) {
    const s = this.host.style;
    const ms = d.ms || 320;
    const was = d.anim ? this.host.getBoundingClientRect() : null;
    s.transition = 'none';
    s.right = 'auto';
    s.left = `${d.x}px`;
    s.top = `${d.y}px`;
    s.width = `${d.w}px`;
    s.height = `${d.h}px`;
    if (d.radius != null) s.borderRadius = d.radius;
    if (!was || !was.width) return;
    const moved = Math.abs(was.width - d.w) < 1 && Math.abs(was.height - d.h) < 1;
    this.host.animate(
      moved ? [{ transform: `translate(${was.left - d.x}px, ${was.top - d.y}px)` }, { transform: 'none' }] : [{ transform: 'scale(.92)', opacity: 0 }, { transform: 'none', opacity: 1 }],
      { duration: moved ? ms : 200, easing: moved ? tokens.ease.spring : tokens.ease.out },
    );
  }

  // Background, blur, corners and shadow of the window or pill.
  look(d) {
    const s = this.host.style;
    s.background = d.bg || 'transparent';
    s.backdropFilter = d.blur ? `blur(${d.blur}px) saturate(1.4)` : 'none';
    s.webkitBackdropFilter = s.backdropFilter;
    s.boxShadow = d.shadow || 'none';
    s.borderRadius = d.radius || '14px';
    s.colorScheme = d.scheme || 'dark';
    this.frame.style.colorScheme = d.scheme || 'dark';
    for (const g of Object.values(this.guides)) {
      g.style.background = d.accent || tokens.color.focus;
      g.style.boxShadow = `0 0 12px ${d.accent || tokens.color.focus}`;
    }
  }

  showGuides(d) {
    if (!this.guideLayer.isConnected) (document.fullscreenElement && !(document.fullscreenElement instanceof HTMLMediaElement) ? document.fullscreenElement : document.documentElement).append(this.guideLayer);
    const m = d.m ?? 4;
    const set = (g, css, on) => {
      Object.assign(g.style, css);
      g.style.opacity = on ? '0.75' : '0';
    };
    set(this.guides.l, { left: `${m}px`, top: `${m + 4}px`, bottom: `${m + 4}px`, width: '3px', height: 'auto' }, !!d.l);
    set(this.guides.r, { right: `${m}px`, top: `${m + 4}px`, bottom: `${m + 4}px`, width: '3px', height: 'auto' }, !!d.r);
    set(this.guides.t, { top: `${m}px`, left: `${m + 4}px`, right: `${m + 4}px`, height: '3px', width: 'auto' }, !!d.t);
    set(this.guides.b, { bottom: `${m}px`, left: `${m + 4}px`, right: `${m + 4}px`, height: '3px', width: 'auto' }, !!d.b);
  }

  place() {
    const fs = document.fullscreenElement;
    const parent = fs && !(fs instanceof HTMLMediaElement) ? fs : document.documentElement;
    if (this.host.parentNode !== parent) parent.append(this.host);
    if (this.guideLayer.isConnected && this.guideLayer.parentNode !== parent) parent.append(this.guideLayer);
  }

  // Where the dock is on the page (page CSS px): a phone's held entry
  // scrolls its video clear of it.
  rect() {
    return this.host.getBoundingClientRect();
  }

  get open() {
    return this.host.isConnected;
  }

  destroy() {
    clearTimeout(this.fallback);
    window.removeEventListener('message', this.onMessage);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('fullscreenchange', this.onFs);
    this.host.remove();
    this.guideLayer.remove();
    this.onClose?.();
  }
}
