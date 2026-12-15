// The demo site's videos, drawn by ffmpeg (fractals, cellular automata,
// gradients) so the README's pictures show RedDot on real playback without a
// real site or anyone's video. Made once into a cache folder and reused.
//
//   import { demoMedia } from './demo/media.mjs';
//   const dir = demoMedia();   // <tmp>/reddot-demo-media-v<VERSION>

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const VERSION = 2;
const SECONDS = 30;

// id, title, ffmpeg video source (1280x720, 30 fps)
export const VIDEOS = [
  ['fractal', 'Into the Mandelbrot set', 'mandelbrot=s=1280x720:rate=30:maxiter=1024:end_scale=0.0004:end_pts=900:outer=normalized_iteration_count,hue=h=95:s=0.85'],
  ['life', 'Game of Life', 'life=s=320x180:rate=30:ratio=0.12:mold=12:life_color=#34e3c8:death_color=#0b0c0f:mold_color=#1d3a5a,scale=1280:720:flags=neighbor'],
  ['rule110', 'Rule 110', 'cellauto=s=640x360:rule=110:rate=30:random_fill_ratio=0.5:scroll=1,lutrgb=r=val*0.9:g=val*0.33:b=val*0.36,scale=1280:720:flags=neighbor'],
  ['drift', 'Colour drift', 'gradients=s=1280x720:rate=30:type=spiral:n=3:c0=0x34e3c8:c1=0x6d28d9:c2=0xe5484d:speed=0.012'],
  ['carpet', 'Sierpinski carpet', 'sierpinski=s=1280x720:rate=30:type=carpet,negate,lutrgb=r=val*0.95:g=val*0.62:b=val*0.22'],
  ['seahorse', 'The other side of the set', 'mandelbrot=s=1280x720:rate=30:maxiter=1024:start_x=-0.10109636384562:start_y=0.95628651080914:end_scale=0.002:end_pts=900:outer=normalized_iteration_count,hue=h=200:s=0.8'],
];

// A soft A-major chord, so every clip has sound to record.
const AUDIO = 'aevalsrc=0.07*sin(2*PI*220*t)+0.05*sin(2*PI*277.18*t)+0.04*sin(2*PI*329.63*t):s=48000:c=stereo';

function ff(cwd, ...args) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit', cwd });
}

export function demoMedia() {
  const dir = join(tmpdir(), `reddot-demo-media-v${VERSION}`);
  if (existsSync(join(dir, 'done'))) return dir;
  mkdirSync(join(dir, 'hls'), { recursive: true });
  const enc = ['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-level', '3.1', '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', '-b:a', '128k'];
  for (const [id, , src] of VIDEOS) {
    ff(dir, '-f', 'lavfi', '-i', src, '-f', 'lavfi', '-i', AUDIO, '-t', String(SECONDS), ...enc, '-movflags', '+faststart', `${id}.mp4`);
    ff(dir, '-ss', '9', '-i', `${id}.mp4`, '-frames:v', '1', '-vf', 'scale=480:270', `${id}.jpg`);
    ff(dir, '-i', `${id}.mp4`, '-t', '10', '-vf', 'scale=640:360', ...enc, '-movflags', '+faststart', `${id}-preview.mp4`);
  }
  // A frame deep in the zoom, for the banner's backdrop.
  ff(dir, '-ss', '22', '-i', 'fractal.mp4', '-frames:v', '1', 'fractal-deep.png');
  // The stream: HLS for the direct copy to find, and the same clip as one
  // fragmented MP4 that the page plays through Media Source.
  ff(dir, '-i', 'fractal.mp4', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', 'fractal-frag.mp4');
  ff(join(dir, 'hls'), '-i', '../fractal.mp4', '-c', 'copy', '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_segment_filename', 'seg%03d.ts', 'index.m3u8');
  writeFileSync(join(dir, 'hls', 'master.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\nindex.m3u8\n');
  writeFileSync(join(dir, 'done'), String(Date.now()));
  return dir;
}
