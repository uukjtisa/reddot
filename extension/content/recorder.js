// RedDot · Copyright (C) 2026 Niccc2007 · GPL-3.0-only with additional terms (ADDITIONAL-TERMS.md)
// Records one <video> element onto its own timeline.
//
// Video: requestVideoFrameCallback hands over every presented frame with its
// exact position in the video (mediaTime). The frame is drawn to a fixed-size
// canvas, encoded with WebCodecs, and stored against that media time.
// Audio: the element's captured audio track is read block by block, placed
// on the same media clock (audio-place.js) and encoded per run.
// Storage: every encoded chunk leaves the page within SEND_MS over a port to
// the service worker, which writes it to IndexedDB. Nothing that matters is
// kept here, which is what makes ad redirects and tab replacements survivable.

import { Timeline } from './timeline.js';
import { readable, unlock } from './unlock.js';
import { AudioPlacer, OUT_RATE, planar } from './audio-place.js';
import { toB64 } from '../kit/b64.js';
import { videoKey, sameVideo } from '../kit/names.js';
import { tokens } from '../kit/tokens.js';
import { getSettings } from '../kit/settings.js';

const SEND_MS = 250;
const META_MS = 1000;
const LINK_EVERY_MS = 5000;
const STATUS_MS = 250;
// Frames the encoder may hold before new ones are dropped: by memory, so a
// small video rides out a slow start (a phone's encoder warming up) and a 4K
// one cannot pile up gigabytes. 1.5 bytes a pixel (the encoder's YUV input).
const QUEUE_BYTES = 48e6;
const queueFor = (w, h) => Math.max(12, Math.min(60, Math.round(QUEUE_BYTES / (w * h * 1.5))));
const KEY_EVERY = 2; // seconds of media between forced key frames
const SAME_FRAME = 0.004;
// Captured audio is taken when Chrome renders it, before the output device
// plays it; currentTime and the picture follow what is heard. The gap is the
// output latency. It is measured per machine (see takeAudio) and stored; this
// is only the first guess.
const DEFAULT_LATENCY = 0.06;
// Rough parts (offered for an optional re-pass): a media second is rough when
// at least this many of its frames were never captured (and that is at least
// ROUGH_SHARE of them), or when this much of its sound had to be filled with
// silence.
const ROUGH_MISS = 3;
const ROUGH_SHARE = 0.12;
const ROUGH_AUDIO = 0.1;

const TAINTED =
  'This video comes from another site that refuses to let its picture be read, even after reloading it with permission (often a one-time address). Use Download instantly if it is offered.';

export class RecError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Output size: "source" (the default) = the video's own size, nothing
// scaled; "auto" = 1080p on the short side, more when the source has more.
// Never above 4K-class pixel counts.
export function fitSize(srcW, srcH, choice = 'source') {
  if (!srcW || !srcH) return { w: 1920, h: 1080 };
  const short = Math.min(srcW, srcH);
  let target = short;
  if (choice === 'auto') target = Math.max(1080, short);
  else if (choice !== 'source') target = Number(choice) || short;
  let scale = target / short;
  const maxArea = 3840 * 2160;
  if (srcW * srcH * scale * scale > maxArea) scale = Math.sqrt(maxArea / (srcW * srcH));
  const even = (x) => Math.max(2, Math.round(x / 2) * 2);
  return { w: even(srcW * scale), h: even(srcH * scale) };
}

function avcLevel(w, h) {
  const area = w * h;
  if (area <= 1280 * 720) return '64001F';
  if (area <= 1920 * 1088) return '64002A';
  if (area <= 2560 * 1600) return '640032';
  return '640033';
}

// Hardware first: a software encoder at 1440p and up takes the CPU (and a
// copy of every frame off the GPU) from the page's own player, which is what
// made high-quality videos stutter as soon as recording began. Above 1080p
// the encoder also runs in realtime mode, so it never holds frames back to
// look ahead. A session keeps the acceleration it started with (`accel`):
// runs from two different encoders do not belong in one track.
export async function pickVideoConfig(w, h, prefer, accel = null) {
  const bitrate = Math.round(Math.min(40e6, Math.max(1.5e6, w * h * 30 * 0.12)));
  const big = w * h > 1920 * 1088;
  const base = { width: w, height: h, bitrate, bitrateMode: 'variable', framerate: 30, latencyMode: big ? 'realtime' : 'quality' };
  const accels = accel ? [accel] : ['prefer-hardware', 'no-preference'];
  const options = [
    prefer,
    `avc1.${avcLevel(w, h)}`,
    'avc1.4D0033',
    'avc1.420033',
    'vp09.00.51.08',
    'av01.0.12M.08',
  ].filter(Boolean);
  for (const codec of options) {
    for (const hardwareAcceleration of accels) {
      const cfg = { ...base, codec, hardwareAcceleration, ...(codec.startsWith('avc1') ? { avc: { format: 'avc' } } : {}) };
      try {
        const { supported } = await VideoEncoder.isConfigSupported(cfg);
        if (supported) return cfg;
      } catch {
        /* try the next */
      }
    }
  }
  // The acceleration this session started with is not here (another machine).
  if (accel) return pickVideoConfig(w, h, prefer, null);
  throw new RecError('codec', 'This browser cannot encode video at this size.');
}

export function mbVideoCodec(codec) {
  if (codec.startsWith('avc')) return 'avc';
  if (codec.startsWith('vp09')) return 'vp9';
  if (codec.startsWith('av01')) return 'av1';
  if (codec.startsWith('hev') || codec.startsWith('hvc')) return 'hevc';
  return 'avc';
}

async function pickAudioConfig(prefer) {
  const options = [
    prefer,
    'mp4a.40.2',
    'opus',
  ].filter(Boolean);
  for (const codec of options) {
    const cfg = { codec, sampleRate: OUT_RATE, numberOfChannels: 2, bitrate: codec === 'opus' ? 128000 : 160000 };
    try {
      const { supported } = await AudioEncoder.isConfigSupported(cfg);
      if (supported) return cfg;
    } catch {
      /* next */
    }
  }
  return null;
}

const mbAudioCodec = (codec) => (codec.startsWith('mp4a') ? 'aac' : 'opus');

function waitFor(target, event, ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    target.addEventListener(event, () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}

export class Recorder {
  constructor(video, { onStatus, onEnd, keyOf, fingerprint, linkOf } = {}) {
    this.v = video;
    this.linkOf = linkOf || (() => '');
    this.linkSent = { link: null, at: 0 };
    this.onStatus = onStatus || (() => {});
    this.onEnd = onEnd || (() => {});
    this.keyOf = keyOf || ((v) => videoKey(location.href, v.duration));
    this.fingerprint = fingerprint || null;
    this.fps = {}; // whole media second -> picture hash (reels only)
    this.session = null;
    this.timeline = null;
    this.run = null;
    this.queue = [];
    this.pending = new Map();
    this.encTs = 0;
    this.lastEncM = null;
    this.wanted = false;
    this.closed = false;
    this.waiting = false;
    this.clock = null; // audio media clock: { next, calibrated, blocks, bias[] }
    this.resumePos = null;
    this.latency = DEFAULT_LATENCY;
    this.latencyKnown = false;
    this.savedRecorded = 0;
    this.metaDirty = false;
    this.stats = { presented: 0, skipped: 0, backlog: 0, lastPresented: null };
    this.listeners = [];
    this.rid = 0;
    this.requests = new Map();
    this.saving = null;
    this.autoSaved = false;
    this.error = null;
    this.prevPitch = null;
    this.aflushes = [];
    this.holdAuto = false; // Trim is open in the dock: auto-save at 100% waits
    this.autoSaveOn = true;
    this.jump = 0; // frames presented but never handed to us since the last callback
  }

  // ------------------------------------------------------------ port

  connect() {
    this.port = chrome.runtime.connect({ name: 'reddot-rec' });
    this.port.onMessage.addListener((msg) => this.onPort(msg));
    this.port.onDisconnect.addListener(() => {
      this.port = null;
      for (const answer of this.requests.values()) answer({ error: 'lost', message: 'RedDot restarted while the recording was opening. Press Record again.' });
      this.requests.clear();
      if (!this.closed && document.visibilityState !== 'hidden' && !this.pageHidden) {
        setTimeout(() => this.reconnect(), 300);
      }
    });
  }

  reconnect() {
    if (this.closed || this.port || !this.session) return;
    if (!globalThis.chrome?.runtime?.id) {
      // The extension was reloaded: this recorder belongs to nothing now.
      this.orphaned = true;
      this.shutdown('orphaned');
      return;
    }
    this.connect();
    this.post({ op: 'attach', session: this.session.id, method: this.session.method || 'rec' });
    this.flush();
  }

  post(msg) {
    if (!this.port) return false;
    try {
      this.port.postMessage(msg);
      return true;
    } catch {
      return false;
    }
  }

  request(msg) {
    const rid = ++this.rid;
    return new Promise((resolve) => {
      this.requests.set(rid, resolve);
      this.post({ ...msg, rid });
    });
  }

  onPort(msg) {
    if (msg.rid && this.requests.has(msg.rid)) {
      this.requests.get(msg.rid)(msg);
      this.requests.delete(msg.rid);
      return;
    }
    if (msg.op === 'saved') {
      this.savedRecorded = msg.recorded;
      this.saving = null;
      this.lastSaved = msg.path;
    } else if (msg.op === 'finished') {
      this.lastSaved = msg.path;
      this.saving = null;
      this.shutdown('finished');
    } else if (msg.op === 'discarded') {
      this.shutdown('discarded');
    } else if (msg.op === 'save-ended') {
      // Cancelled, failed or skipped: Save works again.
      this.saving = null;
    }
  }

  // ------------------------------------------------------------ lifecycle

  // The worker opens (or reopens) the recording this one adds to.
  async open({ sessionId = null, fresh = false, name = '', file = '', unnamed = false, seen = null, link = '', thumb = null, method }) {
    this.connect();
    const res = await this.request({
      op: 'open',
      sessionId,
      fresh,
      method,
      key: this.keyOf(this.v),
      pageTitle: document.title,
      name,
      file,
      unnamed,
      seen,
      link: link || location.href,
      thumb,
    });
    if (res.error) throw new RecError(res.error, res.message || 'Could not open the recording.');
    this.session = res.session;
    this.resumed = res.resumed;
    this.fps = { ...(this.session.fp || {}) };
    this.savedRecorded = this.session.savedRecorded || 0;
    this.timeline = new Timeline(this.session);
  }

  async start({ sessionId = null, fresh = false, size = 'source', name = '', file = '', unnamed = false, seen = null, link = '', thumb = null, repass = false } = {}) {
    const v = this.v;
    // Coming back to re-pass a finished recording: it is complete, so it must
    // not save itself again before its rough parts are cut (repass()).
    if (repass) this.autoSaved = true;
    if (v.mediaKeys) throw new RecError('drm', 'This video is DRM-protected. Chrome only lets extensions see black frames for it.');
    if (v.readyState < 1) await waitFor(v, 'loadedmetadata', 15000);
    if (!v.videoWidth) await waitFor(v, 'loadeddata', 15000);
    if (!v.videoWidth) throw new RecError('nodata', 'The video has not loaded a picture yet. Press play, then try again.');
    // Served from another site without CORS: get it readable first (a quick
    // reload at the same spot), before any recording is opened for it.
    if (!readable(v) && !(await unlock(v))) throw new RecError('tainted', TAINTED);

    this.size = size;
    await this.open({ sessionId, fresh, name, file, unnamed, seen, link, thumb, method: 'rec' });

    this.out = this.session.out || fitSize(v.videoWidth, v.videoHeight, size);
    this.canvas = new OffscreenCanvas(this.out.w, this.out.h);
    this.maxQueue = queueFor(this.out.w, this.out.h);
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    // Only a SecurityError means the picture is off limits. Right after a
    // (re)load the element can have no painted frame yet (InvalidStateError);
    // that is not a reason to refuse, the first frame callback brings one.
    const refused = (fn) => {
      try {
        fn();
        return false;
      } catch (e) {
        if (e?.name === 'SecurityError') return true;
        console.warn('[RedDot] first picture check:', e?.name, e?.message);
        return false;
      }
    };
    if (refused(() => new VideoFrame(v).close()) || refused(() => (this.draw(), new VideoFrame(this.canvas, { timestamp: 0 }).close()))) {
      this.post({ op: 'stop', session: this.session.id });
      throw new RecError('tainted', TAINTED);
    }

    const settings = await getSettings();
    this.autoSaveOn = settings.save.auto !== false;
    this.vcfg = await pickVideoConfig(this.out.w, this.out.h, this.session.video?.codec, this.session.video?.accel || null);
    this.makeEncoder(this.vcfg);
    // Record sound off (Settings): the file has no audio track at all.
    this.acfg = settings.rec.sound === false && !this.session.audio ? null : await pickAudioConfig(this.session.audio?.codec);
    const stored = await chrome.storage.local.get('avLatency').catch(() => ({}));
    if (Number.isFinite(stored.avLatency)) {
      this.latency = stored.avLatency;
      this.latencyKnown = true;
    }
    if (this.acfg) this.startAudio();

    if (!this.session.out) this.queueMeta({ out: this.out });
    this.bind();
    this.wanted = true;
    // First run on this machine while the video is already playing: a seek
    // to the same spot gives the audio clock an exact anchor and measures the
    // output latency once (stored for every later recording).
    if (!this.latencyKnown && !v.paused && this.acfg) v.currentTime = v.currentTime;
    this.frameHandle = v.requestVideoFrameCallback(this.onFrame);
    this.timers = [
      setInterval(() => this.flush(), SEND_MS),
      setInterval(() => this.sendMeta(), META_MS),
      setInterval(() => this.emitStatus(), STATUS_MS),
    ];
    this.emitStatus();
    return this;
  }

  bind() {
    const v = this.v;
    const on = (target, event, fn, opts) => {
      target.addEventListener(event, fn, opts);
      this.listeners.push(() => target.removeEventListener(event, fn, opts));
    };
    // A stall does not move the video's clock: playback carries on from the
    // exact spot it stopped at. So the run stays open across it (one audio
    // encoder, no re-priming, no hole), frames simply pause, and the first
    // sound after it is anchored at that spot. Ending the run here, and
    // anchoring again on the late 'playing' event, is what lost the sound of
    // the parts a high-quality stream had to buffer.
    on(v, 'waiting', () => {
      this.waiting = true;
      if (this.run) this.timeline.addStall(v.currentTime);
      this.resumePos = v.currentTime;
      this.clock = null;
    });
    on(v, 'playing', () => {
      this.waiting = false;
      // The first audio rendered after this starts exactly here, unless the
      // sound is already anchored (a frame ended the stall first).
      if (!this.clock) this.resumePos = v.currentTime;
    });
    on(v, 'canplay', () => {
      this.waiting = false;
    });
    on(v, 'seeking', () => this.endRun('seeking'));
    on(v, 'seeked', () => {
      this.clock = null;
      if (!v.paused) this.resumePos = v.currentTime;
    });
    on(v, 'pause', () => {
      this.endRun('paused');
      this.resumePos = null;
      this.metaDirty = true; // where it left off goes out within a second
    });
    on(v, 'ratechange', () => {
      this.clock = null;
      this.resumePos = null;
    });
    on(v, 'ended', () => this.endRun('ended'));
    on(v, 'emptied', () => this.endRun('source'));
    on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.endRun('hidden');
    });
    on(window, 'pagehide', () => {
      this.pageHidden = true;
      this.endRun('left');
      this.flush();
      this.sendMeta(true);
    });
    on(window, 'pageshow', (e) => {
      this.pageHidden = false;
      if (e.persisted) this.reconnect();
    });
  }

  shutdown(reason) {
    if (this.closed) return;
    this.endRun(reason);
    this.flush();
    this.sendMeta(true);
    this.closed = true;
    this.wanted = false;
    if (this.frameHandle) this.v.cancelVideoFrameCallback?.(this.frameHandle);
    (this.timers || []).forEach(clearInterval);
    this.listeners.forEach((off) => off());
    this.listeners = [];
    try {
      this.areader?.cancel();
    } catch {
      /* already done */
    }
    this.actx?.close?.().catch(() => {});
    if (this.prevPitch !== null) {
      this.v.preservesPitch = this.prevPitch;
      if (this.v.playbackRate !== 1) this.v.playbackRate = 1;
    }
    const enc = this.venc;
    this.venc = null;
    if (enc) {
      enc.flush().catch(() => {}).finally(() => {
        try {
          enc.close();
        } catch {
          /* closed */
        }
        this.flush();
        try {
          this.port?.disconnect();
        } catch {
          /* gone */
        }
      });
    }
    if (this.orphaned) {
      this.onEnd(reason);
      return;
    }
    this.emitStatus(reason);
    this.onEnd(reason);
  }

  // Stop: keep everything stored; the dock offers Save until it is saved.
  // Encoders drain first so their last chunks land before the stop does.
  async stop() {
    if (!this.session || this.closed || this.stopping) return;
    this.stopping = true;
    this.wanted = false;
    this.endRun('stopped');
    await Promise.allSettled([...this.aflushes, this.venc?.flush()]);
    this.flush();
    this.sendMeta(true);
    this.post({ op: 'stop', session: this.session.id });
    this.shutdown('stopped');
  }

  // range: Trim's Save part, [from, to] in media seconds. A part never
  // finishes the recording.
  save({ finish = false, auto = false, range = null } = {}) {
    if (!this.session || this.saving) return;
    this.saving = { at: Date.now() };
    if (this.run) this.judge(this.run, false);
    this.flush();
    this.sendMeta(true);
    this.post({ op: 'save', session: this.session.id, finish: range ? false : finish, auto, range });
  }

  fail(err) {
    this.error = String(err?.message || err);
    console.error('[RedDot]', err);
    this.shutdown('error');
  }

  // Re-pass (optional): cut the rough stretches out of the recording, back to
  // the key frames around them, and play the first one again so the holes are
  // recorded cleanly. Plays at normal speed. Returns the holes, or null.
  repass() {
    if (!this.timeline || this.closed) return null;
    const rough = this.timeline.rough();
    if (!rough.length) return null;
    this.endRun('repass');
    const holes = [];
    for (const [s, e] of rough) holes.push(...this.timeline.cut(s, e));
    holes.sort((a, b) => a[0] - b[0]);
    this.autoSaved = false;
    this.metaDirty = true;
    this.sendMeta(true);
    if (this.v.playbackRate !== 1) this.setRate(1);
    if (holes.length) {
      this.v.currentTime = Math.max(0, holes[0][0] - 0.3);
      this.v.play().catch(() => {});
    }
    this.emitStatus();
    return holes;
  }

  // ------------------------------------------------------------ controls

  setRate(rate) {
    if (rate === 'max') return; // only what is caught can go faster than it is drawn
    if (this.prevPitch === null) this.prevPitch = this.v.preservesPitch;
    // Unpitched speed-up keeps the samples intact, so they can be stretched
    // back to normal speed exactly (minus the top octave at 2x).
    this.v.preservesPitch = rate === 1 ? this.prevPitch : false;
    this.v.playbackRate = rate;
    this.clock = null;
  }

  seek(t) {
    this.v.currentTime = Math.max(0, t + 0.05);
    if (this.v.paused) this.v.play().catch(() => {});
  }

  // Trim's handles: show that moment in the page's player, playing or not.
  peek(t) {
    this.v.currentTime = Math.max(0, Math.min(t, Number.isFinite(this.v.duration) ? this.v.duration : t));
  }

  // ------------------------------------------------------------ encoder

  // A hardware encoder can still fail when it starts (some drivers). Before
  // its first frame comes out, that falls back to software instead of ending
  // the recording.
  makeEncoder(cfg) {
    const enc = new VideoEncoder({
      output: (chunk, meta) => {
        this.encoded = true;
        this.onVideoChunk(chunk, meta);
      },
      error: (e) => {
        if (this.venc !== enc) return;
        if (cfg.hardwareAcceleration === 'prefer-hardware' && !this.encoded && !this.session?.video) {
          console.warn('[RedDot] hardware encoder failed, using software', e);
          this.pending.clear();
          const soft = { ...cfg, hardwareAcceleration: 'no-preference' };
          this.vcfg = soft;
          this.makeEncoder(soft);
          if (this.run) this.run.needKey = true;
          return;
        }
        this.fail(e);
      },
    });
    enc.configure(cfg);
    this.venc = enc;
  }

  // ------------------------------------------------------------ video

  // Is the element still showing the clip this recording is of? Ads swapped
  // into the same element and reels that reuse one element both fail this.
  sameSource() {
    const key = this.session?.key;
    if (!key || key.duration == null) return true;
    if (!Number.isFinite(this.v.duration)) return false;
    return sameVideo(this.keyOf(this.v, { reel: !!key.reel }), key);
  }

  pauseReason() {
    const v = this.v;
    if (!this.wanted) return 'stopped';
    if (this.pageHidden) return 'left';
    if (document.visibilityState === 'hidden') return 'hidden';
    if (!this.sameSource()) return 'other';
    if (v.ended) return 'ended';
    if (v.seeking) return 'seeking';
    if (v.paused) return 'paused';
    if (this.waiting) return 'buffering';
    return null;
  }

  draw(src) {
    const { w, h } = this.out;
    const v = this.v;
    const s = Math.min(w / v.videoWidth, h / v.videoHeight);
    const dw = v.videoWidth * s;
    const dh = v.videoHeight * s;
    const dx = (w - dw) / 2;
    const dy = (h - dh) / 2;
    if (dx > 0.5 || dy > 0.5) {
      this.ctx.fillStyle = tokens.color.black;
      this.ctx.fillRect(0, 0, w, h);
    }
    this.ctx.drawImage(src || v, dx, dy, dw, dh);
  }

  // Encoder timestamps follow the content's own frame spacing, so rate
  // control sees the real frame rate even at 2x playback.
  nextEncTs(m) {
    const step = this.lastEncM == null ? 1 / 30 : Math.min(0.1, Math.max(0.001, m - this.lastEncM));
    this.lastEncM = m;
    this.encTs += Math.round(step * 1e6);
    return this.encTs;
  }

  // Snapshot of the frame the element shows right now, with its own media
  // time. At 2x the element can move on before the callback runs, so
  // md.mediaTime may name the previous frame; the snapshot's timestamp is the
  // truth for the picture actually taken.
  grab(md) {
    try {
      const f = new VideoFrame(this.v);
      const ts = f.timestamp / 1e6;
      return { f, m: Math.abs(ts - md.mediaTime) < 0.25 ? ts : md.mediaTime };
    } catch {
      return { f: null, m: md.mediaTime };
    }
  }

  // After a stall the element is playing again as soon as its readyState is
  // back up; the 'playing' event is queued after that, and under load frame
  // callbacks run in between. Trusting the event lost the first frame after
  // every stall. Frames only: a presented frame proves playback moved, but
  // readyState rises before the sound comes back, so an audio callback that
  // settled here anchored a block of stall silence at the resume spot and
  // shifted all later sound by that block (44 ms on the stall e2e).
  settleWaiting() {
    if (this.waiting && !this.v.paused && this.v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) this.waiting = false;
  }

  onFrame = (now, md) => {
    if (this.closed) return;
    this.frameHandle = this.v.requestVideoFrameCallback(this.onFrame);
    const st = this.stats;
    this.jump = 0;
    if (st.lastPresented != null && md.presentedFrames > st.lastPresented + 1) {
      this.jump = md.presentedFrames - st.lastPresented - 1;
      st.skipped += this.jump;
    }
    st.lastPresented = md.presentedFrames;
    st.presented += 1;
    this.settleWaiting();

    const reason = this.pauseReason();
    if (reason) {
      // Buffering keeps the run open (see bind): frames just pause.
      if (reason !== 'buffering') this.endRun(reason);
      return;
    }
    const snap = this.grab(md);
    try {
      this.take(snap);
      this.sample(snap);
    } finally {
      snap.f?.close();
    }
  };

  // Reels: one picture hash per recorded second, so a returning clip can be
  // told apart from another clip of the same length (main.js checks it).
  sample({ f, m }) {
    if (!this.session?.key?.reel || !this.fingerprint) return;
    const sec = Math.floor(m);
    if (sec in this.fps) return;
    const hash = this.fingerprint(f || this.v);
    if (!hash) return;
    this.fps[sec] = hash;
    const extra = this.extraMeta?.fpAdd || {};
    this.queueMeta({ fpAdd: { ...extra, [sec]: hash } });
  }

  take({ f, m }) {
    const st = this.stats;
    if (this.run && Math.abs(m - this.run.last) <= SAME_FRAME && this.run.vseq > 0) return;
    if (this.timeline.covers(m)) {
      if (this.run) this.endRun('covered');
      return;
    }
    if (this.run && (m < this.run.last || m - this.run.last > 0.5)) this.endRun('jump');
    const fresh = !this.run;
    if (fresh) this.beginRun(m);
    const run = this.run;
    // Frames the page showed that never reached us, inside a run that was
    // already going: the recording misses them (a rough stretch).
    if (!fresh && this.jump > 0) this.quality(run, m).miss += this.jump;
    if (!this.venc || this.venc.encodeQueueSize > this.maxQueue) {
      st.backlog += 1;
      this.quality(run, m).miss += 1;
      return;
    }
    let frame;
    try {
      // At the source's own size the snapshot goes to the encoder as it is:
      // no drawing, no copy. Any other size (or a stream that switched
      // quality mid-way) is drawn to the output canvas first.
      const ts = this.nextEncTs(m);
      if (f && f.displayWidth === this.out.w && f.displayHeight === this.out.h) {
        frame = new VideoFrame(f, { timestamp: ts });
      } else {
        this.draw(f);
        frame = new VideoFrame(this.canvas, { timestamp: ts });
      }
    } catch (e) {
      this.fail(e);
      return;
    }
    const key = run.needKey || m - run.lastKey >= KEY_EVERY;
    if (key) {
      run.needKey = false;
      run.lastKey = m;
      this.timeline.addKey(run, m);
    }
    this.pending.set(frame.timestamp, { run, m });
    this.venc.encode(frame, { keyFrame: key });
    frame.close();
    this.timeline.extend(run, m);
    this.quality(run, m).ok += 1;
    this.metaDirty = true;
  }

  // ------------------------------------------------------------ rough parts

  quality(run, t) {
    const sec = Math.floor(t);
    if (!run.q) run.q = new Map();
    let b = run.q.get(sec);
    if (!b) {
      b = { ok: 0, miss: 0, afill: 0 };
      run.q.set(sec, b);
    }
    return b;
  }

  // Seconds that are over are judged and the rough ones marked on the
  // timeline (all of them when the run ends).
  judge(run, all = false) {
    if (!run?.q) return;
    const now = Math.floor(run.last);
    for (const [sec, b] of run.q) {
      if (!all && sec >= now) continue;
      run.q.delete(sec);
      const video = b.miss >= ROUGH_MISS && b.miss >= ROUGH_SHARE * (b.ok + b.miss);
      const audio = b.afill >= ROUGH_AUDIO;
      if (video || audio) {
        this.timeline.markRough(run, Math.max(sec, run.start), Math.min(sec + 1, run.last + this.timeline.frameDur(run)));
        this.metaDirty = true;
      }
    }
  }

  onVideoChunk(chunk, meta) {
    const p = this.pending.get(chunk.timestamp);
    this.pending.delete(chunk.timestamp);
    if (!p) return;
    if (meta?.decoderConfig) this.noteVideoConfig(meta.decoderConfig);
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.queue.push({ r: p.run.id, k: 'v', q: p.run.vseq++, t: p.m, d: 0, key: chunk.type === 'key', b64: toB64(data) });
  }

  noteVideoConfig(cfg) {
    const description = cfg.description ? toB64(new Uint8Array(cfg.description instanceof ArrayBuffer ? cfg.description : cfg.description.buffer.slice(cfg.description.byteOffset, cfg.description.byteOffset + cfg.description.byteLength))) : null;
    if (this.session.video) {
      if (this.session.video.description !== description) console.warn('[RedDot] encoder parameters changed between runs');
      return;
    }
    this.session.video = {
      accel: this.vcfg?.hardwareAcceleration || 'no-preference',
      codec: cfg.codec,
      mb: mbVideoCodec(cfg.codec),
      codedWidth: cfg.codedWidth || this.out.w,
      codedHeight: cfg.codedHeight || this.out.h,
      description,
    };
    this.queueMeta({ video: this.session.video });
  }

  // ------------------------------------------------------------ runs

  beginRun(m) {
    const run = this.timeline.begin(m);
    run.vseq = 0;
    run.aseq = 0;
    run.needKey = true;
    run.lastKey = -Infinity;
    this.lastEncM = null;
    if (this.acfg && this.atrack) {
      run.placer = new AudioPlacer(m);
      try {
        run.aenc = new AudioEncoder({
          output: (chunk, meta) => this.onAudioChunk(run, chunk, meta),
          error: (e) => {
            console.warn('[RedDot] audio encoder', e);
            run.aenc = null;
          },
        });
        run.aenc.configure(this.acfg);
      } catch (e) {
        console.warn('[RedDot] audio encoder', e);
        run.aenc = null;
      }
    }
    this.run = run;
    this.metaDirty = true;
  }

  endRun(reason) {
    const run = this.run;
    if (!run) return;
    this.judge(run, true);
    this.run = null;
    this.timeline.close(run);
    this.lastEnd = reason;
    const enc = run.aenc;
    run.aenc = null;
    if (enc && enc.state === 'configured') {
      const p = enc.flush().catch(() => {}).finally(() => {
        try {
          enc.close();
        } catch {
          /* closed */
        }
        this.aflushes = this.aflushes.filter((x) => x !== p);
      });
      this.aflushes.push(p);
    }
    this.metaDirty = true;
  }

  // ------------------------------------------------------------ audio

  startAudio() {
    let stream;
    try {
      stream = this.v.captureStream();
    } catch {
      this.audioNote = 'no-capture';
      return;
    }
    this.stream = stream;
    const attach = () => {
      const t = stream.getAudioTracks()[0];
      if (t && t !== this.atrack) {
        this.atrack = t;
        this.readAudio(t);
      }
    };
    stream.addEventListener('addtrack', attach);
    attach();
  }

  async readAudio(track) {
    if (typeof MediaStreamTrackProcessor === 'function') {
      const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      this.areader = reader;
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ done: true }));
        if (done) break;
        if (this.closed) {
          value.close();
          break;
        }
        this.onAudioData(value);
      }
      return;
    }
    // Fallback for builds without MediaStreamTrackProcessor on window.
    const ctx = new AudioContext({ sampleRate: OUT_RATE });
    this.actx = ctx;
    const src = ctx.createMediaStreamSource(new MediaStream([track]));
    const node = ctx.createScriptProcessor(2048, 2, 2);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    src.connect(node);
    node.connect(mute);
    mute.connect(ctx.destination);
    node.onaudioprocess = (e) => {
      const b = e.inputBuffer;
      const left = Float32Array.from(b.getChannelData(0));
      const right = b.numberOfChannels > 1 ? Float32Array.from(b.getChannelData(1)) : left;
      if (this.pauseReason()) {
        this.clock = null;
        return;
      }
      this.takeAudio([left, right], b.sampleRate);
    };
    ctx.resume().catch(() => {});
  }

  onAudioData(ad) {
    try {
      if (this.pauseReason()) {
        this.clock = null;
        return;
      }
      const n = ad.numberOfFrames;
      const planes = [];
      for (let c = 0; c < Math.min(ad.numberOfChannels, 2); c++) {
        const f = new Float32Array(n);
        ad.copyTo(f, { planeIndex: c, format: 'f32-planar' });
        planes.push(f);
      }
      if (planes.length === 1) planes.push(planes[0]);
      this.takeAudio(planes, ad.sampleRate);
    } finally {
      ad.close();
    }
  }

  // Media time of a captured block. Right after a play / seek / resume the
  // first block starts exactly at the resume position; from there samples
  // are counted, which is exact. Without such an anchor (recording started
  // mid-playback, rate change) the position is currentTime minus the block,
  // plus the output latency. Every counted stretch measures that latency, and
  // the measurement is kept for next time (per machine, in storage).
  mediaTimeOf(n, sampleRate) {
    const v = this.v;
    const rate = v.playbackRate;
    const media = (n / sampleRate) * rate;
    const raw = v.currentTime - media;
    let t0;
    if (this.clock) {
      t0 = this.clock.next;
      if (Math.abs(t0 - (raw + this.latency)) > 0.25) {
        // Lost track (dropped audio): fall back to the estimate.
        t0 = raw + this.latency;
        this.clock = { calibrated: false, blocks: 0, bias: [] };
      } else if (this.clock.calibrated) {
        this.clock.blocks += 1;
        if (this.clock.blocks > 15 && this.clock.bias.length < 50) {
          this.clock.bias.push(t0 - raw);
          if (this.clock.bias.length === 50) this.learnLatency(this.clock.bias);
        }
      }
    } else if (this.resumePos != null) {
      t0 = this.resumePos;
      this.resumePos = null;
      this.clock = { calibrated: true, blocks: 0, bias: [] };
    } else {
      t0 = raw + this.latency;
      this.clock = { calibrated: false, blocks: 0, bias: [] };
    }
    this.clock.next = t0 + media;
    return { t0, rate };
  }

  learnLatency(samples) {
    const s = [...samples].sort((a, b) => a - b);
    const median = s[Math.floor(s.length / 2)];
    if (!(median > -0.02 && median < 0.6)) return;
    this.latency = median;
    this.latencyKnown = true;
    chrome.storage.local.set({ avLatency: median }).catch(() => {});
  }

  takeAudio(planes, sampleRate) {
    const { t0, rate } = this.mediaTimeOf(planes[0].length, sampleRate);
    const run = this.run;
    if (!run?.aenc) return;
    for (const blk of run.placer.push(planes, sampleRate, rate, t0)) {
      const n = blk.planes[0].length;
      if (!n || !run.aenc) continue;
      // Silence put in for sound that never arrived: a rough stretch.
      if (blk.fill) this.quality(run, blk.t).afill += n / OUT_RATE;
      const data = new AudioData({
        format: 'f32-planar',
        sampleRate: OUT_RATE,
        numberOfFrames: n,
        numberOfChannels: 2,
        timestamp: Math.round(blk.t * 1e6),
        data: planar(blk.planes),
      });
      run.aenc.encode(data);
      data.close();
    }
  }

  onAudioChunk(run, chunk, meta) {
    if (meta?.decoderConfig && !this.session.audio) {
      const d = meta.decoderConfig.description;
      this.session.audio = {
        codec: meta.decoderConfig.codec,
        mb: mbAudioCodec(meta.decoderConfig.codec),
        sampleRate: meta.decoderConfig.sampleRate,
        numberOfChannels: meta.decoderConfig.numberOfChannels,
        description: d ? toB64(new Uint8Array(d instanceof ArrayBuffer ? d : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength))) : null,
      };
      this.queueMeta({ audio: this.session.audio });
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.queue.push({ r: run.id, k: 'a', q: run.aseq++, t: chunk.timestamp / 1e6, d: (chunk.duration || 0) / 1e6, key: true, b64: toB64(data) });
  }

  // ------------------------------------------------------------ outbound

  flush() {
    if (!this.queue.length || !this.session) return;
    if (this.post({ op: 'chunks', session: this.session.id, items: this.queue })) this.queue = [];
  }

  queueMeta(patch) {
    this.extraMeta = { ...(this.extraMeta || {}), ...patch };
    this.metaDirty = true;
  }

  sendMeta(force = false) {
    if (!this.session || (!this.metaDirty && !force)) return;
    const patch = { ...this.timeline.serialize(), leftAt: Math.round(this.v.currentTime * 10) / 10, ...(this.extraMeta || {}) };
    // Where it can be found again: the video's own link when it changes, and
    // every few seconds anyway so the worker notes the tab's address as the
    // user moves on (kit/links.js).
    const link = this.linkOf(this.v) || '';
    if (link !== this.linkSent.link || Date.now() - this.linkSent.at > LINK_EVERY_MS) {
      patch.link = link;
      this.linkSent = { link, at: Date.now() };
    }
    if (this.post({ op: 'meta', session: this.session.id, patch })) {
      this.metaDirty = false;
      this.extraMeta = null;
    }
  }

  // Every second is in, but saving by itself should wait (see catcher.js).
  notYet() {
    return false;
  }

  statusExtra() {
    return { method: 'rec', size: this.size };
  }

  summary() {
    return this.timeline ? this.timeline.summary(this.session?.key?.duration ?? null) : null;
  }

  emitStatus(endReason) {
    // Media Source players often report an infinite duration until the whole
    // stream is known; adopt the real length once it appears.
    const key = this.session?.key;
    if (key && key.duration == null && Number.isFinite(this.v.duration) && this.v.duration > 0 && !this.closed) {
      this.session.key = { ...key, duration: Math.round(this.v.duration * 10) / 10 };
      this.queueMeta({ key: this.session.key });
    }
    const sum = this.summary();
    const reason = this.closed ? endReason || 'stopped' : this.pauseReason();
    if (this.run) this.judge(this.run, false);
    if (!this.closed && sum?.complete && !this.autoSaved && !this.saving && !this.holdAuto && !this.notYet() && this.autoSaveOn) {
      this.autoSaved = true;
      this.save({ finish: true, auto: true });
    }
    const st = this.stats;
    this.onStatus({
      sessionId: this.session?.id || null,
      title: this.session?.title || document.title,
      name: this.session?.name || '',
      unnamed: !!this.session?.unnamed,
      at: this.v.currentTime,
      state: this.closed ? 'stopped' : reason ? 'paused' : 'recording',
      reason,
      resumed: !!this.resumed,
      rate: this.v.playbackRate,
      out: this.out,
      codec: this.vcfg?.codec || null,
      hw: this.vcfg?.hardwareAcceleration === 'prefer-hardware',
      holdAuto: this.holdAuto,
      audio: this.acfg ? (this.atrack ? 'on' : 'waiting') : 'off',
      summary: sum,
      unsaved: sum ? sum.recorded - this.savedRecorded > 0.5 : false,
      saving: !!this.saving,
      lastSaved: this.lastSaved || null,
      skippedRatio: st.presented ? st.skipped / (st.presented + st.skipped) : 0,
      skipped: st.skipped,
      presented: st.presented,
      backlog: st.backlog,
      error: this.error,
      ...this.statusExtra(),
    });
  }
}
