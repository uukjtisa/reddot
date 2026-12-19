// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Calls on the hub: the card of one being recorded (in a tab or an app's
// window), "Record a call in an app" from the icon's menu, and the Calls
// group in Settings.

import { askFirst, countryOf, COUNTRIES } from '../kit/consent.js';
import { callLabel } from '../kit/call-sites.js';
import { setSetting } from '../kit/settings.js';
import { getHandle, setHandle, dropHandle, folderState } from '../kit/fs-store.js';

export function createCalls(S, ui) {
  const { $, esc, clock, toSw, toast, nameOf, shotStyle, refresh, paintNow } = ui;
  const said = new Map(); // sessionId -> the recorder's last word
  let asking = false;
  let wait = null; // the mic, turned on, once the browser has been asked

  const agree = async () => {
    S.set.call.agreed = Date.now();
    paintAsk();
    await setSetting('call.agreed', S.set.call.agreed); // stored first: the worker checks it
    if (asking) choose();
  };
  const box = () => askFirst({ onAgree: agree, onCountry: (c) => setSetting('call.country', c) });
  const ask = box();
  $('appAsk').append(ask);

  // ---------------------------------------------------------- an app's window

  function paintAsk() {
    $('secApp').hidden = !asking;
    if (!asking) return;
    ask.paint(S.set);
    $('appGo').disabled = !S.set.call.agreed;
  }

  async function choose() {
    $('appSay').textContent = 'The browser asks which window to share. Tick its audio box, or the file has no sound.';
    const r = await toSw({ op: 'call-app' });
    if (r?.ok) return;
    $('appSay').textContent = r?.error === 'agree' ? '' : r?.error || 'RedDot could not ask the browser. Try again.';
  }

  function askApp() {
    asking = true;
    $('appSay').textContent = 'For a call in a desktop app, like Zoom or Discord. Start the call first.';
    paintAsk();
    if (S.set.call.agreed) choose();
  }
  $('appGo').onclick = choose;
  $('appNo').onclick = () => {
    asking = false;
    paintNow();
    paintAsk();
  };

  // ---------------------------------------------------------- one being recorded

  const title = (s) => callLabel({ name: nameOf(s), unnamed: s.unnamed, site: s.key?.host });

  function card(s, i) {
    return `<div class="lcard call" style="--i:${i}" data-id="${esc(s.id)}">
      <span class="shot${s.thumb ? '' : ' none'}" style="${shotStyle(s.thumb)}"></span>
      <div class="body"><div class="card-name"></div><div class="sub" data-f="where"></div>
      <div data-f="ask"></div>
      <div class="lv" title="Sound from the call"><i></i></div>
      <div class="sub" data-f="time"></div>
      <div class="acts">${s.app ? '' : '<button class="btn small" data-a="tab">Go to tab</button>'}<button class="btn small" data-a="mic"></button><button class="btn small" data-a="pause"></button><button class="btn small primary" data-a="done">Stop and save</button></div></div></div>`;
  }

  function update(el, s) {
    if (!el) return;
    const st = said.get(s.id);
    const put = (n, text) => n.textContent !== text && (n.textContent = text);
    const paused = st?.state === 'paused';
    const ending = st?.state === 'ending';
    el.classList.toggle('paused', paused || ending);
    put(el.querySelector('.card-name'), title(s));
    const mic = st?.mic ? 'my mic on' : 'my mic off';
    const people = st?.files?.length || 0;
    put(el.querySelector('[data-f="where"]'), [s.app ? 'app window' : s.key?.host, mic, st?.focus ? 'focused on one picture' : '', people ? `${people} ${people > 1 ? 'people' : 'person'} in files of their own` : '', st && !st.sound ? 'no sound shared' : ''].filter(Boolean).join(' · '));
    put(el.querySelector('[data-f="time"]'), `${clock(st?.recorded ?? s.recorded)} recorded${ending ? ' · stopping, then saving' : paused ? ' · paused' : ''}`);
    for (const b of el.querySelectorAll('[data-a="mic"], [data-a="pause"], [data-a="done"]')) b.disabled = ending;
    put(el.querySelector('[data-a="mic"]'), st?.mic ? 'Turn my mic off' : 'Turn my mic on');
    put(el.querySelector('[data-a="pause"]'), paused ? 'Resume' : 'Pause');
    el.querySelector('.lv i').style.width = `${paused ? 0 : Math.round((st?.call || 0) * 100)}%`;
    const slot = el.querySelector('[data-f="ask"]');
    if (!slot.firstChild) slot.append(box());
    slot.firstChild.paint(S.set);
    const shot = el.querySelector('.shot');
    if (s.thumb && shot.classList.contains('none')) {
      shot.classList.remove('none');
      shot.style.cssText = shotStyle(s.thumb).replace(/'/g, '"');
    }
  }

  function status(st) {
    const fresh = !said.has(st.sessionId);
    said.set(st.sessionId, st);
    if (fresh && st.tabId == null && asking) {
      asking = false; // the window was picked: its card takes over
      paintAsk();
    }
    if (fresh) refresh();
    if (S.tab !== 'now') return;
    const s = S.sessions.find((x) => x.id === st.sessionId);
    const el = document.querySelector(`#liveGrid [data-id="${CSS.escape(st.sessionId)}"]`);
    if (s && el) update(el, s);
  }

  // Says whether the button was one of these.
  async function press(what, s) {
    const st = said.get(s.id);
    const act = (a, on) => toSw({ op: 'call-act', sessionId: s.id, act: a, on });
    if (what === 'mic') {
      const on = !st?.mic;
      if (on && (await toSw({ op: 'mic-state' }))?.state !== 'granted') {
        wait = () => act('mic', true);
        toSw({ op: 'mic-ask' });
      } else if (!(await act('mic', on))?.ok) toast('Your microphone can’t be used right now');
      return true;
    }
    if (what === 'pause') return act('pause', st?.state !== 'paused').then(() => true);
    if (what === 'done') {
      // Shown stopping at once; the recorder says the same when it hears.
      said.set(s.id, { ...st, state: 'ending' });
      update(document.querySelector(`#liveGrid [data-id="${CSS.escape(s.id)}"]`), s);
      toast(`Stopping · ${title(s)} is saved next`);
      const r = await act('stop');
      if (r && r.ok === false && r.code !== 'gone') toast(r.error || 'That call could not be stopped');
      refresh();
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------- settings

  $('callCountry').innerHTML = COUNTRIES.map((c) => `<option>${esc(c)}</option>`).join('');
  $('callCountry').onchange = () => setSetting('call.country', $('callCountry').value);
  $('callMic').onclick = async () => {
    const on = !S.set.call.mic;
    if (on && (await toSw({ op: 'mic-state' }))?.state !== 'granted') {
      wait = () => setSetting('call.mic', true);
      toSw({ op: 'mic-ask' });
      return;
    }
    setSetting('call.mic', on);
  };
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type !== 'mic') return;
    if (msg.state === 'granted') wait?.();
    wait = null;
  });

  const allOf = () => (S.set.save.folder ? S.set.save.folder : `Downloads › ${S.set.save.phFolder || 'RedDot'}`);
  async function paintSettings() {
    const c = S.set.call;
    $('callMic').classList.toggle('on', !!c.mic);
    $('callCountry').value = countryOf(S.set);
    const state = c.folder ? await folderState('calls') : 'none';
    $('cpathT').textContent = c.folder || allOf();
    $('cpathT').parentElement.classList.toggle('warn', !!c.folder && state !== 'granted');
    $('resetCalls').hidden = !c.folder;
    $('allowCalls').hidden = !(c.folder && state === 'prompt');
    $('cpathSub').textContent = !c.folder
      ? 'The same place as everything else, unless you pick another folder. A long call is a big file.'
      : state === 'granted'
        ? 'Calls are saved straight into this folder.'
        : state === 'prompt'
          ? `The browser wants permission again (it asks after a restart). Until you allow it, calls go to Downloads › ${S.set.save.phFolder || 'RedDot'}.`
          : `RedDot lost this folder (moved or deleted). Calls go to Downloads › ${S.set.save.phFolder || 'RedDot'} until you choose again.`;
  }
  $('chooseCalls').onclick = async () => {
    try {
      const dir = await showDirectoryPicker({ id: 'reddot-calls', mode: 'readwrite', startIn: (await getHandle('calls')) || 'videos' });
      await setHandle('calls', dir);
      await setSetting('call.folder', dir.name);
      toast(`Saving calls to ${dir.name}`);
      paintSettings();
    } catch (e) {
      if (e?.name !== 'AbortError') toast(`That folder can't be used: ${e?.message || e}`);
    }
  };
  $('allowCalls').onclick = async () => {
    const st = await folderState('calls', { ask: true });
    toast(st === 'granted' ? 'Allowed · calls go straight into your folder again' : 'Not allowed · calls keep going to Downloads');
    paintSettings();
  };
  $('resetCalls').onclick = async () => {
    await dropHandle('calls').catch(() => {});
    await setSetting('call.folder', null);
    toast('Calls go where everything else goes');
  };

  return {
    get asking() {
      return asking;
    },
    askApp,
    card,
    update,
    status,
    press,
    paintSettings,
  };
}
