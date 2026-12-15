/*
 * Signature About page: renders references/contract.md from one config object.
 * Plain script: include it with <script src> (it sets globalThis.SignatureAbout) or import it
 * for that side effect. No dependencies. Pair it with signature-about.css.
 *
 *   SignatureAbout.render(container, {
 *     maker: { handle, tail, support: { url, text }, mark: { viewBox, strokeWidth, paths: [] } },
 *     app: {
 *       name, iconSvg,            // a two-tone glyph, drawn at 20 px
 *       description,              // "A <what> for people who <value>." The maker's tail is appended.
 *       report: { url, subtitle }, source: { url }, licence: { url, name },
 *       siblings: [{ name, what, url, icon }], credits: [{ name, what, licence }],
 *       version, versionSubtitle, // default "Check for updates"
 *     },
 *     theme: 'auto' | 'dark' | 'light',   // auto reads --sig-surface luminance (contract 2)
 *     derive: false,                      // true: high/accentDim derived from surface + accent
 *     reduced: false,                     // the app's own "less motion" setting
 *     onOpen(url) {}, onVersion(api) {},  // api: { set(state) } for the update panel
 *   })
 *
 * The maker block comes from the skill's maker file. Never type the handle by hand.
 */
(function () {
  'use strict';

  // Contract 6: 24-unit stroked glyphs, stroke 1.7, round caps and joins.
  const ICONS = {
    heart: ['M12 20s-7.5-4.6-7.5-9.4A4.1 4.1 0 0 1 12 8a4.1 4.1 0 0 1 7.5 2.6c0 4.8-7.5 9.4-7.5 9.4z'],
    warn: ['M12 4.5 21 19.5H3z', 'M12 10v4.4M12 17v.01'],
    code: ['m9 8-4 4 4 4M15 8l4 4-4 4'],
    file: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5'],
    download: ['M12 4v11M8 11l4 4 4-4M5 20h14'],
    cog: ['M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0', 'M12 3v2.5M12 18.5V21M4.2 7.5l2.2 1.3M17.6 15.2l2.2 1.3M4.2 16.5l2.2-1.3M17.6 8.8l2.2-1.3'],
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (k, cls = 'sig-ic') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${(ICONS[k] || ICONS.code).map((d) => `<path d="${d}"/>`).join('')}</svg>`;
  const bare = (url) => String(url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');

  // Contract 3, flourish: 210 x 14. User-space gradient: a line's own box has no height (11.3).
  let floId = 0;
  function flourish() {
    const id = 'sig-flo-' + ++floId;
    const dots = [[0.14, 0.85], [0.34, 0.85], [0.5, 0.5], [0.63, 0.32], [0.74, 0.18]]
      .map(([f, a]) => `<circle cx="${(210 * f).toFixed(1)}" cy="7" r="1.6" fill="currentColor" fill-opacity="${a}"/>`).join('');
    const cx = 210 * 0.24, d = 4.4;
    return `<svg class="sig-flo" width="210" height="14" viewBox="0 0 210 14" aria-hidden="true">
      <defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="7" x2="210" y2="7">
        <stop offset="0" stop-color="currentColor"/><stop offset=".34" stop-color="currentColor" stop-opacity=".62"/>
        <stop offset=".72" stop-color="currentColor" stop-opacity=".16"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
      <line x1="0" y1="7" x2="210" y2="7" stroke="url(#${id})" stroke-width="1.6" stroke-linecap="round"/>
      <line x1=".8" y1="3" x2=".8" y2="11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M${cx} ${7 - d}L${cx + d} 7 ${cx} ${7 + d} ${cx - d} 7z" fill="currentColor"/>${dots}</svg>`;
  }

  function mark(m) {
    const paths = (m && m.paths) || [];
    return `<svg class="sig-wm" viewBox="${esc(m.viewBox || '0 0 24 24')}" fill="none" stroke="currentColor" stroke-width="${m.strokeWidth || 1.6}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths.map((d) => `<path d="${esc(d)}"/>`).join('')}</svg>`;
  }

  const row = (ic, title, sub, url, extra = '') =>
    `<button type="button" class="sig-row"${url ? ` data-sig-url="${esc(url)}"` : ''}${extra}>${icon(ic)}<span class="sig-tx"><span class="sig-tt">${esc(title)}</span>${sub ? `<span class="sig-st">${sub}</span>` : ''}</span>${url ? '<span class="sig-go" aria-hidden="true">&#8599;</span>' : ''}</button>`;

  function isLight(el) {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--sig-surface)';
    el.append(probe);
    const m = getComputedStyle(probe).color.match(/[\d.]+/g) || [0, 0, 0];
    probe.remove();
    const [r, g, b] = m.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
  }

  function render(root, cfg) {
    const M = cfg.maker || {}, A = cfg.app || {}, S = M.support || {};
    const desc = [A.description, M.tail].filter(Boolean).join(' ');
    const support = S.url ? `<button type="button" class="sig-row sig-support" data-sig-url="${esc(S.url)}">${icon('heart')}<span class="sig-tx"><span class="sig-tt">Support ${esc(A.name)}</span><span class="sig-body">${esc(S.text)}</span><span class="sig-link">${esc(bare(S.url))}</span></span></button>` : '';
    const siblings = (A.siblings || []).filter((s) => s.name !== A.name).map((s) => row(s.icon || 'download', s.name, esc(s.what), s.url)).join('');
    const credits = (A.credits || []).concat([{ name: 'Fraunces', what: 'the name on the card', licence: 'OFL-1.1' }])
      .map((c) => `<div class="sig-cr"><span class="sig-tx"><b>${esc(c.name)}</b><span>${esc(c.what)}</span></span><span class="sig-lic">${esc(c.licence)}</span></div>`).join('');

    root.classList.add('sig-about');
    root.innerHTML = `
      <div class="sig-wrap"><div class="sig-card">${mark(M.mark || {})}
        <div class="sig-hd"><span class="sig-appicon">${A.iconSvg || ''}</span><span class="sig-by">BUILT BY</span></div>
        <span class="sig-name" title="">${esc(M.handle)}</span>
        ${flourish()}
        <p class="sig-desc">${esc(desc)}</p>
      </div></div>
      <div class="sig-label">Project</div>
      ${support}
      ${A.report ? row('warn', 'Report a problem', esc(A.report.subtitle), A.report.url) : ''}
      ${A.source ? row('code', 'Source', esc(bare(A.source.url)), A.source.url) : ''}
      ${A.licence ? row('file', 'Licence', esc(A.licence.name), A.licence.url) : ''}
      ${siblings}
      <div class="sig-label">Built on</div>
      <div class="sig-credits">${credits}</div>
      <div class="sig-label">Version</div>
      <div class="sig-version"></div>`;

    // theme (contract 2): read off the surface, not the system
    const theme = cfg.theme || 'auto';
    root.classList.toggle('sig-light', theme === 'light' || (theme === 'auto' && isLight(root)));
    root.classList.toggle('sig-derive', !!cfg.derive);
    root.classList.toggle('sig-reduced', !!cfg.reduced);

    // version row + update panel (contract 8)
    const ver = root.querySelector('.sig-version');
    const api = {
      set(st = {}) {
        const sub = st.available ? `<span class="sig-avail">New update available · v${esc(st.available)}</span>` : esc(st.subtitle || A.versionSubtitle || 'Check for updates');
        ver.innerHTML = row('cog', `v${A.version} · ${M.handle}`, sub, null, ' data-sig-version') + (st.panel ? `<div class="sig-upd">${st.panel}</div>` : '') + (st.after || '');
      },
    };
    api.set();

    // the flourish draws once per arrival; tapping the name runs one glare (contract 3)
    const card = root.querySelector('.sig-card');
    new IntersectionObserver((es, ob) => { for (const e of es) if (e.isIntersecting) { card.classList.add('sig-arrive'); ob.disconnect(); } }, { threshold: 0.3 }).observe(card);
    const name = root.querySelector('.sig-name');
    name.addEventListener('click', () => {
      if (name.classList.contains('sig-tap')) return;                  // runs to completion
      name.classList.add('sig-tap');
      name.addEventListener('animationend', () => name.classList.remove('sig-tap'), { once: true });
    });

    root.addEventListener('click', (e) => {
      const v = e.target.closest('[data-sig-version]');
      if (v) { cfg.onVersion?.(api); return; }
      const r = e.target.closest('[data-sig-url]');
      if (r) cfg.onOpen ? cfg.onOpen(r.dataset.sigUrl) : window.open(r.dataset.sigUrl, '_blank', 'noopener');
    });
    return api;
  }

  globalThis.SignatureAbout = { render, ICONS };
})();
