// Hosts the dock in the top frame: a closed shadow root holding an iframe of
// dock/dock.html. Being an extension page, the dock is immune to the site's
// CSS and scripts; the host only sizes it as the dock asks.

import { tokens } from '../kit/tokens.js';

export class DockHost {
  constructor(tabId) {
    this.tabId = tabId;
    this.host = document.createElement('reddot-dock');
    this.host.style.cssText = [
      'all: initial',
      'position: fixed',
      `top: ${tokens.dock.top}px`,
      'right: 0',
      `width: ${tokens.dock.width + 8}px`,
      'height: 120px',
      `z-index: ${tokens.z}`,
      'display: block',
      // Hidden until the dock has painted: never a blank or opaque sheet.
      'visibility: hidden',
      // The dock is dark; the frame and its page must agree, or Chrome paints
      // an opaque backdrop behind a frame whose colour scheme differs.
      'color-scheme: dark',
    ].join(';');
    this.ready = false;
    const root = this.host.attachShadow({ mode: 'closed' });
    this.frame = document.createElement('iframe');
    this.frame.src = `${chrome.runtime.getURL('dock/dock.html')}?tab=${tabId}`;
    this.frame.setAttribute('allowtransparency', 'true');
    this.frame.style.cssText = 'all: initial; display: block; width: 100%; height: 100%; border: 0; background: transparent; color-scheme: dark;';
    root.append(this.frame);
    this.onMessage = (e) => {
      if (e.source !== this.frame.contentWindow || !e.data || !e.data.reddot) return;
      if (e.data.reddot === 'ready') {
        this.ready = true;
        this.host.style.visibility = 'visible';
      } else if (e.data.reddot === 'size') {
        this.host.style.width = `${Math.ceil(Math.min(e.data.w, innerWidth))}px`;
        this.host.style.height = `${Math.ceil(Math.min(e.data.h, innerHeight - tokens.dock.top * 2))}px`;
      } else if (e.data.reddot === 'close') {
        this.destroy();
      }
    };
    window.addEventListener('message', this.onMessage);
    this.onFs = () => this.place();
    document.addEventListener('fullscreenchange', this.onFs);
    // Never left invisible: if the dock cannot say it is ready, show it anyway.
    this.fallback = setTimeout(() => {
      this.ready = true;
      this.host.style.visibility = 'visible';
    }, 1500);
    this.place();
  }

  place() {
    const fs = document.fullscreenElement;
    const parent = fs && !(fs instanceof HTMLMediaElement) ? fs : document.documentElement;
    if (this.host.parentNode !== parent) parent.append(this.host);
  }

  get open() {
    return this.host.isConnected;
  }

  destroy() {
    clearTimeout(this.fallback);
    window.removeEventListener('message', this.onMessage);
    document.removeEventListener('fullscreenchange', this.onFs);
    this.host.remove();
    this.onClose?.();
  }
}
