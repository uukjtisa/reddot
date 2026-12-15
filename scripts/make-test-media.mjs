// Generates the end-to-end test media with ffmpeg into tests/e2e/media/.
// Every clip flashes white for one frame and beeps for 50 ms at each whole
// second, so a recording can be checked for timeline order (flash spacing)
// and A/V sync (flash vs beep onset).
// Run: node scripts/make-test-media.mjs

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../tests/e2e/media/', import.meta.url));
mkdirSync(OUT, { recursive: true });

function ff(args, cwd = OUT) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit', cwd });
}

// half: flash and beep at every x.5 s instead (and a different picture), so
// a stretch of this clip inside a recording of another same-length clip
// shows up as flashes off the whole-second grid.
function sources(seconds, size = '1280x720', { half = false } = {}) {
  const ph = half ? '+0.5' : '';
  const pattern = half ? 'testsrc' : 'testsrc2';
  const video = `${pattern}=size=${size}:rate=30:duration=${seconds},drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='lt(mod(t${ph}\\,1)\\,0.033)'`;
  const beep = `if(lt(mod(t${ph}\\,1)\\,0.05)\\,0.6*sin(2*PI*880*t)\\,0)`;
  const audio = `aevalsrc='${beep}|${beep}':s=48000:d=${seconds}`;
  return ['-f', 'lavfi', '-i', video, '-f', 'lavfi', '-i', audio];
}

const H264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0'];
const AAC = ['-c:a', 'aac', '-b:a', '128k'];

function clip(name, seconds, extra = [], opts = {}) {
  const file = join(OUT, name);
  if (existsSync(file)) return;
  ff([...sources(seconds, '1280x720', opts), ...H264, ...AAC, ...extra, file]);
  console.log('made', name);
}

clip('sync30.mp4', 30, ['-movflags', '+faststart']);
clip('sync20.mp4', 20, ['-movflags', '+faststart']);
clip('sync25.mp4', 25, ['-movflags', '+faststart']);
// A second 20 s clip for the reel test: same length, different clip.
clip('half20.mp4', 20, ['-movflags', '+faststart'], { half: true });
// No B-frames: with a composition delay, Chrome and ffmpeg disagree about
// where fragmented audio starts (46 ms), which would muddy the sync reference.
clip('frag24.mp4', 24, ['-bf', '0', '-movflags', 'frag_keyframe+empty_moov+default_base_moof']);

const hlsDir = join(OUT, 'hls');
if (!existsSync(join(hlsDir, 'master.m3u8'))) {
  mkdirSync(hlsDir, { recursive: true });
  ff([...sources(16), ...H264, ...AAC, '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_filename', join(hlsDir, 'seg%03d.ts'), join(hlsDir, 'index.m3u8')]);
  writeFileSync(join(hlsDir, 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\nindex.m3u8\n');
  console.log('made hls/');
}

const dashDir = join(OUT, 'dash');
if (!existsSync(join(dashDir, 'manifest.mpd'))) {
  mkdirSync(dashDir, { recursive: true });
  ff([...sources(16), ...H264, ...AAC, '-map', '0:v', '-map', '1:a', '-f', 'dash', '-seg_duration', '4', '-use_template', '1', '-use_timeline', '1', 'manifest.mpd'], dashDir);
  console.log('made dash/');
}
console.log('media ready in', OUT);
