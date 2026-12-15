// The outline drawn around a player while the pointer is over its card in
// the dock, so a card can be matched to the player it points at. It never
// takes clicks and disappears on its own if the dock stops asking.

import { tokens } from '../kit/tokens.js';

const LINGER_MS = 4000;

export class Outline {
  show(v) {
    if (!this.host) {
      this.host = document.createElement('reddot-outline');
      this.host.style.cssText = `all: initial; position: fixed; z-index: ${tokens.z}; pointer-events: none; display: none;`;
      const root = this.host.attachShadow({ mode: 'closed' });
      const box = document.createElement('div');
      box.style.cssText = `position: absolute; inset: 0; border: ${tokens.outline.width}px solid ${tokens.color.focus}; border-radius: ${tokens.radius.s}; box-shadow: ${tokens.outline.glow};`;
      root.append(box);
    }
    this.v = v;
    this.until = Date.now() + LINGER_MS;
    const fs = document.fullscreenElement;
    const parent = fs && fs !== v && fs.contains(v) ? fs : document.documentElement;
    if (this.host.parentNode !== parent) parent.append(this.host);
    if (!this.timer) this.timer = setInterval(() => this.place(), 100);
    this.place();
  }

  place() {
    if (!this.v || !this.v.isConnected || Date.now() > this.until) {
      this.hide();
      return;
    }
    const r = this.v.getBoundingClientRect();
    const pad = tokens.outline.width;
    Object.assign(this.host.style, {
      display: 'block',
      left: `${r.left - pad}px`,
      top: `${r.top - pad}px`,
      width: `${r.width + pad * 2}px`,
      height: `${r.height + pad * 2}px`,
    });
  }

  hide() {
    clearInterval(this.timer);
    this.timer = null;
    this.v = null;
    if (this.host) this.host.style.display = 'none';
  }
}
