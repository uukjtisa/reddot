// THE design tokens. The only file in the extension allowed to hold a colour,
// a font stack or a shadow literal (scripts/check-standard.mjs enforces it).
// Pages read them as CSS variables via applyTokens(); the in-page coverage
// strip reads the object directly.

export const tokens = {
  color: {
    surface: '#15171c',
    surfaceRaised: '#1d2027',
    line: '#2b303a',
    text: '#e9ebef',
    textDim: '#9aa3b1',
    rec: '#e5484d',
    covered: '#3fb37f',
    stall: '#f5a524',
    missing: '#353b46',
    button: '#272b34',
    buttonHover: '#323845',
    primary: '#e9ebef',
    onPrimary: '#15171c',
    focus: '#7aa2ff',
    danger: '#ff6b6b',
    black: '#000000',
    white: '#ffffff',
    lineStrong: '#3a4150',
    // Pills: a tint of the state colour behind text in that colour.
    recSoft: 'rgba(229, 72, 77, 0.16)',
    recText: '#ff8a8d',
    stallSoft: 'rgba(245, 165, 36, 0.15)',
    coveredSoft: 'rgba(63, 179, 127, 0.14)',
    focusSoft: 'rgba(122, 162, 255, 0.14)',
    focusWash: 'rgba(122, 162, 255, 0.04)',
    stallLine: 'rgba(245, 165, 36, 0.5)',
    scrim: 'rgba(0, 0, 0, 0.75)',
  },
  radius: { s: '6px', m: '10px', l: '14px', pill: '999px' },
  space: { 1: '4px', 2: '8px', 3: '12px', 4: '16px' },
  font: {
    family: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    mono: 'ui-monospace, "Cascadia Mono", Consolas, monospace',
    xs: '10px',
    s: '11px',
    m: '12.5px',
    l: '14px',
    regular: '400',
    medium: '550',
    bold: '650',
  },
  shadow: '0 10px 30px rgba(0, 0, 0, 0.45)',
  shadowCard: '0 6px 18px rgba(0, 0, 0, 0.35)',
  glowRec: '0 0 0 3px rgba(229, 72, 77, 0.18)',
  motion: { fast: '150ms', blink: '1.2s', slide: '1.1s' },
  dock: { width: 340, tabWidth: 64, tabHeight: 96, top: 16 },
  strip: { height: 4 },
  // Card thumbnails: drawn at w x h in the dock, captured at twice that.
  thumb: { w: 64, h: 36, capture: { w: 128, h: 72 } },
  // A save that has not moved for this long is called stuck.
  stuckMs: 20000,
  outline: { width: 3, glow: '0 0 0 9999px rgba(0, 0, 0, 0.25)' },
  z: 2147483647,
};

export function applyTokens(el = document.documentElement) {
  const set = (name, value) => el.style.setProperty(name, String(value));
  for (const [k, v] of Object.entries(tokens.color)) set(`--c-${k}`, v);
  for (const [k, v] of Object.entries(tokens.radius)) set(`--r-${k}`, v);
  for (const [k, v] of Object.entries(tokens.space)) set(`--s-${k}`, v);
  for (const [k, v] of Object.entries(tokens.font)) set(`--f-${k}`, v);
  set('--shadow', tokens.shadow);
  set('--shadow-card', tokens.shadowCard);
  set('--glow-rec', tokens.glowRec);
  for (const [k, v] of Object.entries(tokens.motion)) set(`--m-${k}`, v);
  set('--dock-width', `${tokens.dock.width}px`);
  set('--thumb-w', `${tokens.thumb.w}px`);
  set('--thumb-h', `${tokens.thumb.h}px`);
}
