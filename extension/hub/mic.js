// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// The one place the browser can ask for the microphone: a page of RedDot's
// own that is in sight. It lets go of it at once; the recorder takes it when
// a call records (sink/call.js).

import { applyTokens } from '../kit/tokens.js';
import { applyTheme } from '../kit/theme.js';
import { getSettings } from '../kit/settings.js';

const $ = (id) => document.getElementById(id);
const tell = (state) => chrome.runtime.sendMessage({ to: 'sw', op: 'mic-answer', state }).catch(() => {});

async function ask() {
  $('again').hidden = true;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const t of s.getTracks()) t.stop();
    await tell('granted');
    $('t').textContent = 'Allowed';
    $('p').textContent = 'This window closes by itself.';
    setTimeout(() => window.close(), 500);
  } catch (e) {
    const none = e?.name === 'NotFoundError';
    await tell(none ? 'prompt' : 'denied');
    $('t').textContent = none ? 'No microphone found' : 'Not allowed';
    $('p').textContent = none
      ? 'Plug one in, then press Ask again.'
      : 'Press Ask again. If the browser no longer asks, click the icon at the left of this window’s address and set Microphone to Allow.';
    $('again').hidden = false;
  }
}

$('again').onclick = ask;
applyTokens();
getSettings().then((s) => applyTheme(document.documentElement, s)).finally(ask);
