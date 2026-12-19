// Where a call recording looks (kit/views.js): places as parts of the tab,
// the picture part of a <video>, the picture a call page makes stand out,
// and the size of a picture's own file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { norm, contentBox, dominant, fileShape, apart, isWide, lerpRect, ease, WIDE } from '../../extension/kit/views.js';

const box = (left, top, width, height) => ({ left, top, width, height });

test('a place is cut to what is on screen, and too little of it is none', () => {
  assert.deepEqual(norm(box(100, 50, 400, 300), 1000, 500), { x: 0.1, y: 0.1, w: 0.4, h: 0.6 });
  const cut = norm(box(-200, 0, 400, 500), 1000, 500);
  assert.deepEqual(cut, { x: 0, y: 0, w: 0.2, h: 1 });
  assert.equal(norm(box(980, 0, 400, 500), 1000, 500), null, '20 px on screen is no picture');
  assert.equal(norm(box(0, 0, 0, 0), 1000, 500), null);
});

test('a contained video is its picture, without the bars', () => {
  // 16:9 inside a square box: bars above and below.
  const r = contentBox(box(0, 0, 900, 900), 1920, 1080, 'contain');
  assert.equal(r.width, 900);
  assert.ok(Math.abs(r.height - 506.25) < 0.01 && Math.abs(r.top - 196.875) < 0.01);
  assert.deepEqual(contentBox(box(0, 0, 900, 900), 1920, 1080, 'cover'), box(0, 0, 900, 900), 'cover fills the box');
  assert.deepEqual(contentBox(box(0, 0, 900, 900), 0, 0, 'contain'), box(0, 0, 900, 900), 'no size known yet');
});

test('the picture a call page makes far bigger than the rest stands out', () => {
  const vw = 1400, vh = 900;
  const share = box(0, 0, 1100, 700);
  const faces = [box(1110, 0, 280, 160), box(1110, 170, 280, 160)];
  assert.equal(dominant([faces[0], share, faces[1]], vw, vh), 1);
  assert.equal(dominant([box(0, 0, 690, 440), box(700, 0, 690, 440)], vw, vh), -1, 'a gallery of equals: none');
  assert.equal(dominant([box(0, 0, 1400, 900), faces[0]], vw, vh), -1, 'one that fills the tab is the whole call already');
  assert.equal(dominant([box(0, 0, 400, 300)], vw, vh), -1, 'too small to be a shared screen');
  assert.equal(dominant([], vw, vh), -1);
});

test('a picture’s own file: its shape, 360 to 720 lines, never past the call’s', () => {
  const main = { w: 1920, h: 1080 };
  assert.deepEqual(fileShape(320, 180, main), { w: 640, h: 360 }, 'a small face is lifted to 360');
  assert.deepEqual(fileShape(1600, 900, main), { w: 1280, h: 720 }, 'a big one is brought down to 720');
  assert.deepEqual(fileShape(500, 500, main), { w: 500, h: 500 });
  assert.deepEqual(fileShape(800, 600, { w: 854, h: 480 }), { w: 640, h: 480 }, 'a 480p call keeps its files at 480');
  for (const s of [fileShape(333, 187, main), fileShape(1001, 563, main)]) assert.ok(s.w % 2 === 0 && s.h % 2 === 0, 'even sizes for the encoder');
});

test('zoom arithmetic', () => {
  assert.ok(isWide(WIDE) && isWide(null) && !isWide({ x: 0.1, y: 0, w: 0.5, h: 1 }));
  assert.equal(apart(null, { x: 0, y: 0, w: 0.5, h: 1 }), 0.5);
  assert.deepEqual(lerpRect(WIDE, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, 0.5), { x: 0.25, y: 0.25, w: 0.75, h: 0.75 });
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  assert.ok(ease(0.5) > 0.5, 'fast first, then settles');
});
