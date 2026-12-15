import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseM3u8 } from '../../extension/kit/m3u8.js';
import { parseMpd, isoDuration, parseXml } from '../../extension/kit/mpd.js';

test('HLS master: variants sorted best first, URLs resolved', () => {
  const pl = parseM3u8(
    [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
      'low/index.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080',
      'hi/index.m3u8',
    ].join('\n'),
    'https://cdn.example/v/master.m3u8',
  );
  assert.ok(pl.master);
  assert.equal(pl.variants[0].height, 1080);
  assert.equal(pl.variants[0].url, 'https://cdn.example/v/hi/index.m3u8');
});

test('HLS media: VOD vs live, encryption flagged', () => {
  const vod = parseM3u8('#EXTM3U\n#EXTINF:4.0,\na.ts\n#EXTINF:4.0,\nb.ts\n#EXT-X-ENDLIST', 'https://x/');
  assert.equal(vod.live, false);
  assert.equal(vod.duration, 8);
  const live = parseM3u8('#EXTM3U\n#EXTINF:4.0,\na.ts', 'https://x/');
  assert.equal(live.live, true);
  const enc = parseM3u8('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST', 'https://x/');
  assert.equal(enc.encrypted, true);
  const clear = parseM3u8('#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST', 'https://x/');
  assert.equal(clear.encrypted, false);
});

test('ISO durations', () => {
  assert.equal(isoDuration('PT1H2M3.5S'), 3723.5);
  assert.equal(isoDuration('PT30S'), 30);
  assert.equal(isoDuration('P1DT1S'), 86401);
});

test('XML reader keeps attributes and drops namespace prefixes', () => {
  const doc = parseXml('<?xml version="1.0"?><mpd:MPD a="1"><mpd:Period><BaseURL>x/</BaseURL></mpd:Period></mpd:MPD>');
  assert.equal(doc.children[0].name, 'MPD');
  assert.equal(doc.children[0].attrs.a, '1');
  assert.equal(doc.children[0].children[0].children[0].text, 'x/');
});

const TEMPLATE_MPD = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10S">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <SegmentTemplate timescale="1000" duration="4000" initialization="init-$RepresentationID$.m4s" media="chunk-$RepresentationID$-$Number%05d$.m4s" startNumber="1"/>
      <Representation id="v0" bandwidth="500000" width="640" height="360"/>
      <Representation id="v1" bandwidth="3000000" width="1920" height="1080"/>
    </AdaptationSet>
    <AdaptationSet contentType="audio" mimeType="audio/mp4">
      <SegmentTemplate timescale="48000" initialization="init-$RepresentationID$.m4s" media="chunk-$RepresentationID$-$Time$.m4s">
        <SegmentTimeline><S t="0" d="192000" r="1"/><S d="96000"/></SegmentTimeline>
      </SegmentTemplate>
      <Representation id="a0" bandwidth="128000"/>
    </AdaptationSet>
  </Period>
</MPD>`;

test('DASH SegmentTemplate: best video, numbered and timed segments', () => {
  const m = parseMpd(TEMPLATE_MPD, 'https://cdn.example/d/manifest.mpd');
  assert.equal(m.live, false);
  assert.equal(m.encrypted, false);
  assert.equal(m.duration, 10);
  assert.equal(m.video.height, 1080);
  assert.equal(m.video.init, 'https://cdn.example/d/init-v1.m4s');
  assert.equal(m.video.media.length, 3);
  assert.equal(m.video.media[2], 'https://cdn.example/d/chunk-v1-00003.m4s');
  assert.deepEqual(
    m.audio.media.map((u) => u.split('/').pop()),
    ['chunk-a0-0.m4s', 'chunk-a0-192000.m4s', 'chunk-a0-384000.m4s'],
  );
});

test('DASH: ContentProtection marks encrypted, dynamic marks live', () => {
  const enc = parseMpd(TEMPLATE_MPD.replace('<Representation id="v0"', '<ContentProtection schemeIdUri="urn:x"/><Representation id="v0"'), 'https://x/m.mpd');
  assert.equal(enc.encrypted, true);
  const live = parseMpd(TEMPLATE_MPD.replace('type="static"', 'type="dynamic"'), 'https://x/m.mpd');
  assert.equal(live.live, true);
});

test('DASH single-file representation', () => {
  const m = parseMpd(
    `<MPD mediaPresentationDuration="PT5S"><Period><AdaptationSet mimeType="video/webm"><Representation id="1" bandwidth="1" height="720"><BaseURL>v720.webm</BaseURL><SegmentBase indexRange="0-100"/></Representation></AdaptationSet></Period></MPD>`,
    'https://h/p/m.mpd',
  );
  assert.equal(m.video.single, 'https://h/p/v720.webm');
});
