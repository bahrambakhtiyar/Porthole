import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ZOOM, KEY_ZOOM, contentRect, clampView, zoomAt, panBy, keepPlace, pictureSpot, actualSizeScale, viewForKey } from '../../web/zoom.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 0.01, `${msg}: ${a} != ${b}`);
const stage = { w: 1000, h: 500 };
const content = contentRect(1000, 500, 1920, 1080);

test('contentRect fits a wide video into a wider stage by height', () => {
  near(content.h, 500, 'h');
  near(content.w, 888.89, 'w');
  near(content.x, 55.56, 'x');
  near(content.y, 0, 'y');
});

test('contentRect fits a wide video into a tall stage by width', () => {
  const r = contentRect(400, 800, 1920, 1080);
  near(r.w, 400, 'w');
  near(r.h, 225, 'h');
  near(r.y, 287.5, 'y');
});

test('contentRect uses the whole stage before the video size is known', () => {
  assert.deepEqual(contentRect(400, 800, 0, 0), { x: 0, y: 0, w: 400, h: 800 });
});

test('zoomAt keeps the point under the fingers in place', () => {
  const view = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 500, 250, stage, content);
  near(view.scale, 2, 'scale');
  near(view.x, -500, 'x');
  near(view.y, -250, 'y');
  near((500 - view.x) / view.scale, 500, 'anchor x');
});

test('zoom is limited to fit and the maximum', () => {
  assert.equal(MAX_ZOOM, 5);
  assert.equal(zoomAt({ scale: 1, x: 0, y: 0 }, 100, 500, 250, stage, content).scale, 5);
  assert.deepEqual(zoomAt({ scale: 2, x: -500, y: -250 }, 0.1, 500, 250, stage, content), { scale: 1, x: 0, y: 0 });
});

test('panBy stops at the picture edges', () => {
  const view = { scale: 2, x: -500, y: -250 };
  near(panBy(view, 10000, 0, stage, content).x, -111.11, 'left edge');
  near(panBy(view, -10000, 0, stage, content).x, -888.89, 'right edge');
  near(panBy(view, 0, 10000, stage, content).y, 0, 'top edge');
  near(panBy(view, 0, -10000, stage, content).y, -500, 'bottom edge');
});

test('clampView re-centres at fit', () => {
  assert.deepEqual(clampView({ scale: 1, x: 30, y: -20 }, stage, content), { scale: 1, x: 0, y: 0 });
});

test('actual size: one video pixel per device pixel', () => {
  // A 1920 px wide picture shown 400 css px wide on a 3x phone screen (1200 device px): zoom 1.6.
  near(actualSizeScale(1920, 400, 3), 1.6, '3x phone');
  // The same picture 960 css px wide on a 1x screen: zoom 2.
  near(actualSizeScale(1920, 960, 1), 2, '1x PC');
});

test('actual size never shrinks below fit and never passes the maximum', () => {
  assert.equal(actualSizeScale(1280, 1280, 2), 1); // already more device pixels than video pixels
  assert.equal(actualSizeScale(3840, 100, 1), MAX_ZOOM);
});

test('actual size falls back to fit while sizes are unknown or odd', () => {
  for (const [w, c, d] of [[0, 400, 2], [1920, 0, 2], [1920, 400, 0], [NaN, 400, 2], [1920, -5, 2], [1920, 400, undefined]]) {
    const scale = actualSizeScale(w, c, d);
    assert.ok(Number.isFinite(scale) && scale >= 1 && scale <= MAX_ZOOM, `${w} ${c} ${d}: ${scale}`);
  }
  assert.equal(actualSizeScale(0, 400, 2), 1);
  near(actualSizeScale(1920, 960, undefined), 2, 'no devicePixelRatio means 1');
});

// ---------- keys, for people without a mouse or a touch screen ----------

test('+ and - zoom around the middle of the window', () => {
  const zoomedIn = viewForKey('+', { scale: 1, x: 0, y: 0 }, stage, content);
  near(zoomedIn.scale, KEY_ZOOM, 'scale');
  near((stage.w / 2 - zoomedIn.x) / zoomedIn.scale, stage.w / 2, 'the middle stays put (x)');
  near((stage.h / 2 - zoomedIn.y) / zoomedIn.scale, stage.h / 2, 'the middle stays put (y)');
  assert.deepEqual(viewForKey('=', { scale: 1, x: 0, y: 0 }, stage, content), zoomedIn, '= is + without Shift');
  const back = viewForKey('-', zoomedIn, stage, content);
  assert.deepEqual(back, { scale: 1, x: 0, y: 0 });
});

test('zoom keys stop at fit and at the maximum, and still count as used', () => {
  assert.deepEqual(viewForKey('-', { scale: 1, x: 0, y: 0 }, stage, content), { scale: 1, x: 0, y: 0 });
  assert.equal(viewForKey('+', { scale: MAX_ZOOM, x: -2000, y: -1000 }, stage, content).scale, MAX_ZOOM);
});

test('the arrow keys move a zoomed picture a tenth of the window, like scrolling', () => {
  const view = { scale: 2, x: -500, y: -250 };
  // Right shows more of the right-hand side: the picture moves left.
  near(viewForKey('ArrowRight', view, stage, content).x, -500 - stage.w / 10, 'right');
  near(viewForKey('ArrowLeft', view, stage, content).x, -500 + stage.w / 10, 'left');
  near(viewForKey('ArrowDown', view, stage, content).y, -250 - stage.h / 10, 'down');
  near(viewForKey('ArrowUp', view, stage, content).y, -250 + stage.h / 10, 'up');
  assert.equal(viewForKey('ArrowRight', view, stage, content).scale, 2);
});

test('the arrow keys stop at the edges of the picture', () => {
  let view = { scale: 2, x: -500, y: -250 };
  for (let i = 0; i < 50; i += 1) view = viewForKey('ArrowLeft', view, stage, content);
  near(view.x, -111.11, 'left edge');
  for (let i = 0; i < 50; i += 1) view = viewForKey('ArrowUp', view, stage, content);
  near(view.y, 0, 'top edge');
});

test('at fit the arrow keys are left alone, and so is every other key', () => {
  const fitted = { scale: 1, x: 0, y: 0 };
  for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) assert.equal(viewForKey(key, fitted, stage, content), null, key);
  for (const key of ['Tab', 'Enter', ' ', 'a', 'Escape', 'Home', 'PageDown']) {
    assert.equal(viewForKey(key, { scale: 2, x: -500, y: -250 }, stage, content), null, key);
  }
});

// The part of the picture (0 to 1 across and down) that a view shows on the stage.
function shown(view, stageSize, rect) {
  const at = (px, py) => [((px - view.x) / view.scale - rect.x) / rect.w, ((py - view.y) / view.scale - rect.y) / rect.h];
  const [x0, y0] = at(0, 0);
  const [x1, y1] = at(stageSize.w, stageSize.h);
  return { x0, y0, x1, y1 };
}

const portrait = { w: 390, h: 844 };
const landscape = { w: 844, h: 390 };
const upright = contentRect(portrait.w, portrait.h, 1920, 1080);
const sideways = contentRect(landscape.w, landscape.h, 1920, 1080);
const inView = (spot, seen) => spot.u >= seen.x0 && spot.u <= seen.x1 && spot.v >= seen.y0 && spot.v <= seen.y1;

test('turning a phone round keeps the middle of a zoomed view in the middle', () => {
  // Zoomed in the middle with + four times, no panning.
  let view = clampView({ scale: 1, x: 0, y: 0 }, portrait, upright);
  for (let i = 0; i < 4; i += 1) view = viewForKey('+', view, portrait, upright);
  const focus = pictureSpot(view, portrait.w / 2, portrait.h / 2, upright);
  const turned = keepPlace(view, portrait, upright, landscape, sideways, focus);
  const seen = shown(turned, landscape, sideways);
  near((seen.x0 + seen.x1) / 2, 0.5, 'middle across');
  near((seen.y0 + seen.y1) / 2, 0.5, 'middle down');
  assert.equal(turned.scale, view.scale);
});

test('a corner double-tapped on an upright phone is still in view once it is turned, and back again', () => {
  for (const corner of [
    { u: 0.97, v: 0.97 },
    { u: 0.03, v: 0.03 },
    { u: 0.03, v: 0.97 },
    { u: 0.97, v: 0.03 },
  ]) {
    const px = upright.x + corner.u * upright.w;
    const py = upright.y + corner.v * upright.h;
    const fit = clampView({ scale: 1, x: 0, y: 0 }, portrait, upright);
    const focus = pictureSpot(fit, px, py, upright);
    const zoomed = zoomAt(fit, 2.5, px, py, portrait, upright);
    assert.ok(inView(corner, shown(zoomed, portrait, upright)), `upright ${JSON.stringify(corner)}`);
    const turned = keepPlace(zoomed, portrait, upright, landscape, sideways, focus);
    assert.ok(inView(corner, shown(turned, landscape, sideways)), `sideways ${JSON.stringify(corner)}`);
    const back = keepPlace(turned, landscape, sideways, portrait, upright, focus);
    assert.ok(inView(corner, shown(back, portrait, upright)), `upright again ${JSON.stringify(corner)}`);
  }
});

test('a zoomed edge stays at its edge when the window changes shape', () => {
  // Sideways, 5x at the bottom right: both edges touched.
  const px = sideways.x + sideways.w;
  const py = sideways.y + sideways.h;
  const zoomed = zoomAt(clampView({ scale: 1, x: 0, y: 0 }, landscape, sideways), 5, px, py, landscape, sideways);
  const seen = shown(zoomed, landscape, sideways);
  near(seen.x1, 1, 'right edge before');
  near(seen.y1, 1, 'bottom edge before');
  const taller = { w: 844, h: 320 }; // the address bar shown
  const after = shown(keepPlace(zoomed, landscape, sideways, taller, contentRect(844, 320, 1920, 1080)), taller, contentRect(844, 320, 1920, 1080));
  near(after.x1, 1, 'right edge after');
  near(after.y1, 1, 'bottom edge after');
});

test('an axis that fitted and has no zoom spot keeps the middle', () => {
  const view = clampView({ scale: 2, x: -200, y: 0 }, portrait, upright);
  const seen = shown(keepPlace(view, portrait, upright, landscape, sideways), landscape, sideways);
  near((seen.y0 + seen.y1) / 2, 0.5, 'middle down');
});

test('keepPlace with nothing to measure only keeps the view inside the picture', () => {
  const view = { scale: 2, x: -50, y: -40 };
  const empty = { x: 0, y: 0, w: 0, h: 0 };
  assert.deepEqual(keepPlace(view, { w: 0, h: 0 }, empty, stage, content), clampView(view, stage, content));
});
