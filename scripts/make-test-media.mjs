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
// What stream.html plays: as long as the streams it asks for (hls/, dash/),
// since a copy is only offered for a video of its own length.
clip('frag16.mp4', 16, ['-bf', '0', '-movflags', 'frag_keyframe+empty_moov+default_base_moof']);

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
// What player.html plays, in pieces: one clip in two sizes with its sound
// apart, as MP4 (H.264 with B-frames) and as WebM (VP9 + Opus), and a short
// clip with the other picture that stands in for an ad. 'mid' is cut every
// 0.7 s wherever that falls, as TikTok does: most parts then start with
// frames shown before the last one of the part before.
const H264_B = [...H264, '-bf', '2'];
const VP9 = ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-row-mt', '1', '-b:v', '1500k', '-g', '30', '-keyint_min', '30'];
for (const [name, seconds, codecs, type, opts, cut = []] of [
  ['mp4', 40, [...H264_B, ...AAC], 'mp4', {}],
  ['webm', 40, [...VP9, '-c:a', 'libopus', '-b:a', '128k'], 'webm', {}],
  ['ad', 8, [...H264_B, ...AAC], 'mp4', { half: true }],
  ['mid', 40, [...H264_B, ...AAC], 'mp4', {}, ['-frag_type', 'duration', '-frag_duration', '0.7']],
]) {
  const dir = join(OUT, 'pieces', name);
  if (existsSync(join(dir, 'manifest.mpd'))) continue;
  mkdirSync(dir, { recursive: true });
  ff([...sources(seconds, '1280x720', opts), ...codecs, '-map', '0:v', '-map', '0:v', '-map', '1:a', '-s:v:1', '640x360', '-f', 'dash', '-dash_segment_type', type, '-seg_duration', '4', '-use_template', '1', '-use_timeline', '0', ...cut, 'manifest.mpd'], dir);
  console.log(`made pieces/${name}/`);
}

// A feed like X's: each clip has a master playlist, and its picture and its
// sound as separate playlists, all under the clip's id. Lengths are close on
// purpose (10.0, 10.1 and 14 s): a length alone must not decide. Clip 4004
// has no master, as when the page asked for it before RedDot was listening.
// 5001/5002 are TikTok's way: one clip as two plain files, one as a single
// file. One frame rate and one 'half' picture tell the clips apart.
for (const [id, seconds, opts] of [
  ['40010000001', 10, {}],
  ['40020000002', 10.1, { half: true }],
  ['40030000003', 14, {}],
  ['40040000004', 12, { half: true }],
]) {
  const dir = join(OUT, 'ext_tw_video', id, 'pu', 'pl');
  if (existsSync(join(dir, 'video.m3u8'))) continue;
  mkdirSync(dir, { recursive: true });
  const hls = (name) => ['-f', 'hls', '-hls_time', '3', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', `${name}-init.mp4`, '-hls_segment_filename', join(dir, `${name}%03d.m4s`), join(dir, `${name}.m3u8`)];
  ff([...sources(seconds, '1280x720', opts), '-map', '0:v', ...H264, '-bf', '0', ...hls('video'), '-map', '1:a', ...AAC, ...hls('audio')], dir);
  if (id !== '40040000004') {
    writeFileSync(
      join(dir, 'master.m3u8'),
      '#EXTM3U\n#EXT-X-MEDIA:NAME="Audio",TYPE=AUDIO,GROUP-ID="a",AUTOSELECT=YES,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="mp4a.40.2,avc1.64001f",AUDIO="a"\nvideo.m3u8\n',
    );
  }
  // What the page plays: the whole clip, fragmented, for Media Source.
  ff([...sources(seconds, '1280x720', opts), ...H264, '-bf', '0', ...AAC, '-movflags', 'frag_keyframe+empty_moov+default_base_moof', join(OUT, `feed-${id}.m4s.mp4`)]);
  console.log('made feed clip', id);
}
const tos = join(OUT, 'video', 'tos', 'eu', 'bucket');
if (!existsSync(join(tos, 'pairClipAAAAAA5001', 'media-video-avc1.mp4'))) {
  for (const id of ['pairClipAAAAAA5001', 'wholeClipBBBBB5002']) mkdirSync(join(tos, id), { recursive: true });
  ff([...sources(11), '-map', '0:v', ...H264, '-movflags', '+faststart', join(tos, 'pairClipAAAAAA5001', 'media-video-avc1.mp4'), '-map', '1:a', ...AAC, '-movflags', '+faststart', join(tos, 'pairClipAAAAAA5001', 'media-audio-und-mp4a.mp4')]);
  ff([...sources(13, '1280x720', { half: true }), ...H264, ...AAC, '-movflags', '+faststart', join(tos, 'wholeClipBBBBB5002', 'clip.mp4')]);
  console.log('made tos/');
}
// A near twin: the same size, a fraction longer, another clip. Two feed clips
// like this were once taken for one (14.33 and 14.53 s).
const twin = join(tos, 'aaaNearTwinCC5003');
if (!existsSync(twin)) {
  mkdirSync(twin, { recursive: true });
  ff([...sources(13.2), ...H264, ...AAC, '-movflags', '+faststart', join(twin, 'clip.mp4')]);
  // TikTok's player repacks the very file it loaded, frames untouched.
  const REPACK = ['-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+default_base_moof'];
  ff(['-i', join(tos, 'pairClipAAAAAA5001', 'media-video-avc1.mp4'), '-i', join(tos, 'pairClipAAAAAA5001', 'media-audio-und-mp4a.mp4'), ...REPACK, join(OUT, 'feed-5001.m4s.mp4')]);
  ff(['-i', join(tos, 'wholeClipBBBBB5002', 'clip.mp4'), ...REPACK, join(OUT, 'feed-5002.m4s.mp4')]);
  console.log('made the near twin and what plays 5001 and 5002');
}
// Sound only (v1.4): the same beep each second, no picture. A 40 s song as
// MP3, AAC (M4A, and fragmented for Media Source) and Opus; a 2 s blip that
// must never get a card; a wide cover (cropped square when saved).
const soundDir = join(OUT, 'sound');
mkdirSync(soundDir, { recursive: true });
function sound(name, seconds, codec) {
  const file = join(soundDir, name);
  if (existsSync(file)) return;
  ff([...sources(seconds).slice(4), '-map', '0:a', ...codec, file]);
  console.log('made sound', name);
}
sound('song.mp3', 40, ['-c:a', 'libmp3lame', '-b:a', '192k', '-id3v2_version', '0', '-write_xing', '0']);
sound('song.m4a', 40, [...AAC, '-movflags', '+faststart']);
sound('song.opus', 40, ['-c:a', 'libopus', '-b:a', '96k']);
sound('frag40.m4a', 40, [...AAC, '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-frag_duration', '1000000']);
sound('blip.mp3', 2, ['-c:a', 'libmp3lame', '-b:a', '128k']);
// SoundCloud's way: a song is an HLS stream of sound alone (no picture
// anywhere), which the page's <audio> plays through Media Source.
const soundHls = join(soundDir, 'hls');
if (!existsSync(join(soundHls, 'song.m3u8'))) {
  mkdirSync(soundHls, { recursive: true });
  ff([...sources(40).slice(4), '-map', '0:a', ...AAC, '-f', 'hls', '-hls_time', '4', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'song-init.mp4', '-hls_segment_filename', join(soundHls, 'song%03d.m4s'), join(soundHls, 'song.m3u8')], soundHls);
  console.log('made sound hls');
}

// Images (v1.4): a photo shown small with its full size in srcset, one shown
// small behind a link to the full file, one only named in data-src (lazy),
// a background, a WebP, and icons under 150 px. Each has a pattern, so a
// saved file can be told from the one shown.
const imgDir = join(OUT, 'img');
mkdirSync(imgDir, { recursive: true });
function image(name, size, pattern = 'testsrc2', extra = []) {
  const file = join(imgDir, name);
  if (existsSync(file)) return;
  ff(['-f', 'lavfi', '-i', `${pattern}=size=${size}:rate=1:duration=1`, '-frames:v', '1', ...extra, file]);
  console.log('made image', name);
}
image('cover.jpg', '1280x720', 'smptebars');
image('photo-1600.jpg', '1600x1000');
image('photo-400.jpg', '400x250');
image('linked-1800.jpg', '1800x1200', 'testsrc');
image('linked-thumb.jpg', '360x240', 'testsrc');
image('lazy-1200.jpg', '1200x800', 'rgbtestsrc');
image('bg-1400.png', '1400x700', 'smptehdbars');
image('pic.webp', '900x600', 'testsrc2', ['-c:v', 'libwebp', '-lossless', '0', '-q:v', '80']);
for (const n of [1, 2, 3]) image(`icon${n}.png`, '64x64', ['testsrc', 'rgbtestsrc', 'smptebars'][n - 1]);

console.log('media ready in', OUT);
