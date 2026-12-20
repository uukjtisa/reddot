// Inspects a recorded MP4 with ffprobe/ffmpeg:
// - streams and duration;
// - flash times (one white frame per source second) -> timeline order: in a
//   gapless copy consecutive flashes sit 1.0 s apart;
// - beep onsets -> A/V sync: median (beep - flash) offset.

import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    return `${e.stdout || ''}\n${e.stderr || ''}`;
  }
}

function runBoth(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return `${r.stdout || ''}\n${r.stderr || ''}`;
}

// streams: the file's tracks. A cover picture written into the file (ffprobe
// lists it as a one-frame video stream, attached_pic) is not a track: it is
// in `covers` instead.
export function probe(file) {
  const json = JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,nb_frames:stream_disposition=attached_pic', '-of', 'json', file]));
  const all = (json.streams || []).map((s) => ({ type: s.codec_type, codec: s.codec_name, width: s.width, height: s.height, frames: Number(s.nb_frames) || null, cover: s.disposition?.attached_pic === 1 }));
  return {
    duration: Number(json.format?.duration) || 0,
    streams: all.filter((s) => !s.cover).map(({ cover, ...s }) => s),
    covers: all.filter((s) => s.cover).map((s) => `${s.width}x${s.height}`),
  };
}

export function flashes(file) {
  const out = runBoth('ffmpeg', ['-hide_banner', '-i', file, '-an', '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-', '-f', 'null', '-']);
  const times = [];
  let t = null;
  let prevBright = false;
  for (const line of out.split(/\r?\n/)) {
    const m = /pts_time:([\d.]+)/.exec(line);
    if (m) t = Number(m[1]);
    const y = /YAVG=([\d.]+)/.exec(line);
    if (y && t != null) {
      const bright = Number(y[1]) > 200;
      if (bright && !prevBright) times.push(t);
      prevBright = bright;
    }
  }
  return times;
}

export function beeps(file) {
  const out = runBoth('ffmpeg', ['-hide_banner', '-i', file, '-vn', '-af', 'silencedetect=n=-30dB:d=0.1', '-f', 'null', '-']);
  const onsets = [];
  for (const m of out.matchAll(/silence_end: ([\d.]+)/g)) onsets.push(Number(m[1]));
  return onsets;
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// Frame pacing: the gaps between consecutive video frames. A hitch is a gap
// well over the usual one (a dropped or late frame shows as a stutter).
export function pacing(file) {
  const out = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file]);
  const pts = out.split(/\r?\n/).map(Number).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  const gaps = pts.slice(1).map((t, i) => t - pts[i]).filter((d) => d > 0);
  const usual = median(gaps) || 0;
  return {
    frameGap: usual && Math.round(usual * 1000) / 1000,
    hitches: gaps.filter((d) => d > usual * 1.6).length,
    worstGap: gaps.length ? Math.round(Math.max(...gaps) * 1000) / 1000 : null,
  };
}

// The file's own tags (lower-case keys) and whether it carries a cover.
export function tagsOf(file) {
  const json = JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'format_tags:stream=codec_type,codec_name:stream_disposition=attached_pic', '-of', 'json', file]) || '{}');
  const tags = Object.fromEntries(Object.entries(json.format?.tags || {}).map(([k, v]) => [k.toLowerCase(), v]));
  return { tags, cover: (json.streams || []).some((s) => s.disposition?.attached_pic === 1) };
}

export function analyze(file) {
  const info = probe(file);
  const f = flashes(file);
  const b = beeps(file);
  const spacing = f.slice(1).map((t, i) => t - f[i]);
  const offsets = [];
  for (const t of f) {
    let best = null;
    for (const x of b) if (best == null || Math.abs(x - t) < Math.abs(best - t)) best = x;
    if (best != null && Math.abs(best - t) < 0.4) offsets.push(best - t);
  }
  return {
    ...info,
    ...pacing(file),
    flashes: f.length,
    spacingMin: spacing.length ? Math.min(...spacing) : null,
    spacingMax: spacing.length ? Math.max(...spacing) : null,
    badSpacing: spacing.filter((d) => Math.abs(d - 1) > 0.07).length,
    // With dropped frames some flashes are missed; order is still right when
    // every gap is a whole number of seconds.
    badOrder: spacing.filter((d) => d < 0.93 || Math.abs(d - Math.round(d)) > 0.07).length,
    beeps: b.length,
    syncMedian: median(offsets),
    syncWorst: offsets.length ? offsets.reduce((w, o) => (Math.abs(o) > Math.abs(w) ? o : w), 0) : null,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2]) {
  console.log(JSON.stringify(analyze(process.argv[2]), null, 2));
}
