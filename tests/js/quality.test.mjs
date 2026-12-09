import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVELS,
  newTuner,
  decide,
  senderSample,
  receiverSample,
  isWeak,
  describe,
  weakBadge,
  afterSample,
  STARTUP_MS,
  LOSS_MIN_PACKETS,
} from '../../web/quality.js';

const bad = { loss: 0.1, rtt: 0.05, available: 0, fps: 30 };
const good = { loss: 0, rtt: 0.02, available: 0, fps: 30 };
const run = (tuner, samples, mode = 'auto') => samples.reduce((t, s) => decide(t, s, mode), tuner);
const times = (sample, n) => Array(n).fill(sample);

test("the viewer's Weak signal badge doesn't blink when loss hovers around the limit", () => {
  const after = (samples) => samples.reduce((badge, weak) => weakBadge(badge, weak), undefined);
  assert.equal(after([true]).shown, false); // one weak sample isn't enough
  assert.equal(after([true, true]).shown, true);
  assert.equal(after([true, false, true, false, true]).shown, false); // hovering: never shown
  assert.equal(after([true, true, false, false]).shown, true); // shown: two clean samples aren't enough
  assert.equal(after([true, true, false, false, false]).shown, false);
  assert.equal(after([true, true, false, true, false, false, false]).shown, false);
  assert.equal(after([true, true, false, true, false, false]).shown, true); // the clean run started again
});

test('there are four levels from full to data saver', () => {
  assert.equal(LEVELS.length, 4);
  assert.deepEqual(LEVELS.map((l) => l.maxBitrate), [8_000_000, 4_000_000, 2_000_000, 1_000_000]);
  assert.deepEqual(LEVELS.map((l) => l.scale), [1, 4 / 3, 2, 2]);
});

test('two bad samples in a row step down one level', () => {
  assert.equal(run(newTuner(), [bad]).level, 0);
  assert.equal(run(newTuner(), [bad, bad]).level, 1);
});

test('a good sample resets the bad count', () => {
  assert.equal(run(newTuner(), [bad, good, bad]).level, 0);
});

test('nothing changes for three samples after a step', () => {
  assert.equal(run(newTuner(), times(bad, 5)).level, 1);
  assert.equal(run(newTuner(), times(bad, 7)).level, 2);
});

test('five good samples step up one level', () => {
  const low = { ...newTuner(), level: 2 };
  assert.equal(run(low, times(good, 4)).level, 2);
  assert.equal(run(low, times(good, 5)).level, 1);
});

test('loss under 2% (one lost packet in a report at the lower levels) still counts as clean', () => {
  const low = { ...newTuner(), level: 3 };
  const oneLost = { loss: 0.012, rtt: 0.01, available: 6e6, limited: 'none' };
  assert.equal(run(low, times(oneLost, 5)).level, 2);
});

test('loss between 2% and 5% neither steps up nor down', () => {
  const low = { ...newTuner(), level: 3 };
  const some = { loss: 0.03, rtt: 0.01, available: 6e6, limited: 'none' };
  const after = run(low, times(some, 8));
  assert.equal(after.level, 3);
  assert.equal(after.bad, 0);
  assert.equal(after.good, 0);
  assert.equal(run({ ...newTuner(), level: 1 }, times(some, 8)).level, 1);
});

test('levels stay within bounds', () => {
  assert.equal(run(newTuner(), times(bad, 40)).level, 3);
  assert.equal(run(newTuner(), times(good, 40)).level, 0);
});

test('high pins full quality and data saver pins the lowest level', () => {
  assert.equal(run(newTuner(), times(bad, 10), 'high').level, 0);
  assert.equal(run(newTuner(), [good], 'saver').level, 3);
});

test('little spare bandwidth counts as bad only when the encoder is held back by it', () => {
  const quiet = { loss: 0, rtt: 0.02, available: 3_000_000, fps: 2, limited: 'none' };
  assert.equal(run(newTuner(), [quiet, quiet, quiet]).level, 0); // a still screen just has little to send
  const tight = { loss: 0, rtt: 0.02, available: 3_000_000, fps: 30, limited: 'bandwidth' };
  assert.equal(run(newTuner(), [tight, tight]).level, 1);
  const atLevel1 = { ...newTuner(), level: 1 };
  assert.equal(run(atLevel1, [tight, tight]).level, 1);
});

test('senderSample reads stats and computes bitrate from the byte delta', () => {
  const stats = new Map([
    ['o', { type: 'outbound-rtp', kind: 'video', bytesSent: 1_000_000, packetsSent: 1300, framesPerSecond: 30, frameWidth: 1280, frameHeight: 720, qualityLimitationReason: 'bandwidth' }],
    ['a', { type: 'outbound-rtp', kind: 'audio', bytesSent: 99_999_999 }],
    ['r', { type: 'remote-inbound-rtp', kind: 'video', fractionLost: 0.02, roundTripTime: 0.01 }],
    ['c', { type: 'candidate-pair', nominated: true, state: 'succeeded', availableOutgoingBitrate: 5e6, currentRoundTripTime: 0.012 }],
  ]);
  const first = senderSample(null, stats, 0);
  assert.equal(first.bitrate, 0);
  const sample = senderSample({ time: 0, bytes: 500_000, packets: 1000 }, stats, 2000);
  assert.equal(sample.bitrate, 2_000_000);
  assert.equal(sample.fps, 30);
  assert.equal(sample.width, 1280);
  assert.equal(sample.loss, 0.02);
  assert.equal(sample.rtt, 0.01);
  assert.equal(sample.available, 5e6);
  assert.equal(sample.bytes, 1_000_000);
  assert.equal(sample.limited, 'bandwidth');
});

test("isWeak flags loss, delay and a squeezed encoder, not a still screen or Chrome's bandwidth flag alone", () => {
  assert.equal(isWeak(good), false);
  assert.equal(isWeak(bad), true);
  assert.equal(isWeak({ ...good, rtt: 0.5 }), true);
  assert.equal(isWeak({ ...good, limited: 'bandwidth' }), false);
  assert.equal(isWeak({ ...good, available: 3e6, limited: 'bandwidth' }, 0), true);
  assert.equal(isWeak({ ...good, fps: 2 }), false);
  assert.equal(isWeak({ loss: 0, fps: 3 }), false); // viewer sample of a quiet screen
});

test('describe formats resolution, frame rate and bitrate', () => {
  assert.equal(describe({ width: 1280, height: 720, fps: 29.6, bitrate: 4_100_000 }), '1280×720 · 30 fps · 4.1 Mbps');
  assert.equal(describe({ width: 640, height: 360, fps: 15, bitrate: 850_000 }), '640×360 · 15 fps · 850 kbps');
  assert.equal(describe({ width: 0, height: 0, fps: 0, bitrate: 0 }), '');
});

test('receiverSample computes loss from packet deltas', () => {
  const stats = new Map([['i', { type: 'inbound-rtp', kind: 'video', packetsLost: 10, packetsReceived: 190, framesPerSecond: 25 }]]);
  const sample = receiverSample({ packetsLost: 0, packetsReceived: 100 }, stats);
  assert.ok(Math.abs(sample.loss - 0.1) < 1e-9);
  assert.equal(sample.fps, 25);
  assert.equal(receiverSample(null, stats).loss, 0);
});

// ---------- right after a device connects ----------

const stats = ({ sent, fractionLost }) =>
  new Map([
    ['o', { type: 'outbound-rtp', kind: 'video', bytesSent: 0, packetsSent: sent, qualityLimitationReason: 'none' }],
    ['r', { type: 'remote-inbound-rtp', kind: 'video', fractionLost, roundTripTime: 0.01 }],
  ]);

test("Chrome's 'bandwidth' alone is not a weak signal", () => {
  // Chrome also says 'bandwidth' while Smooth motion climbs from 320x180 to full size, and when its encoder drops
  // frames, both with plenty of bandwidth to spare.
  assert.equal(isWeak({ loss: 0, rtt: 0.02, available: 6_000_000, limited: 'bandwidth' }), false);
});

test('little spare bandwidth is weak, judged against the cap of the level the sample was taken at', () => {
  const tight = { loss: 0, rtt: 0.02, available: 3_000_000, limited: 'bandwidth' };
  assert.equal(isWeak(tight, 0), true); // under half of 8 Mbps
  assert.equal(isWeak(tight, 1), false); // not under half of 4 Mbps
});

test("little spare bandwidth doesn't count in the first 6 s of a connection, and does after", () => {
  assert.equal(STARTUP_MS, 6000);
  const at = (time) => ({ time, since: 0, loss: 0, rtt: 0.02, available: 3_000_000, limited: 'bandwidth' });
  assert.equal(run(newTuner(), [at(0), at(2000), at(4000)]).level, 0);
  assert.equal(run(newTuner(), [at(0), at(2000), at(4000), at(6000), at(8000)]).level, 1);
});

test("one lost packet on a still screen doesn't count as loss; it does once packets flow", () => {
  assert.equal(LOSS_MIN_PACKETS, 100);
  const prev = { time: 0, since: 0, bytes: 0, packets: 1000 };
  assert.equal(senderSample(prev, stats({ sent: 1030, fractionLost: 0.09 }), 2000).loss, 0);
  assert.equal(senderSample(prev, stats({ sent: 1300, fractionLost: 0.09 }), 2000).loss, 0.09);
});

test("a connection's first sample counts no loss and starts its clock", () => {
  const first = senderSample(null, stats({ sent: 500, fractionLost: 0.2 }), 1234);
  assert.equal(first.loss, 0);
  assert.equal(first.since, 1234);
  assert.equal(first.packets, 500);
  assert.equal(senderSample(first, stats({ sent: 900, fractionLost: 0 }), 3234).since, 1234);
});

test("the viewer's own loss needs enough packets too", () => {
  const few = new Map([['i', { type: 'inbound-rtp', kind: 'video', packetsLost: 2, packetsReceived: 128 }]]);
  assert.equal(receiverSample({ packetsLost: 0, packetsReceived: 100 }, few).loss, 0);
});

test('Smooth motion starting on a clean network (measured) never shows Weak signal or steps down', () => {
  // Measured on loopback with Chrome 158: limited 'bandwidth' while Smooth motion climbs 320x180 -> 1080p.
  const mbps = [5.95, 6.84, 7.98, 9.26, 10.75, 11.67, 12.24, 12.3];
  let state = { tuner: newTuner(), weak: weakBadge() };
  for (const [i, m] of mbps.entries()) {
    state = afterSample(state, { time: 2000 * i, since: 0, loss: 0, rtt: 0.001, available: m * 1e6, limited: 'bandwidth' });
    assert.equal(state.weak.shown, false, `sample ${i}`);
    assert.equal(state.tuner.level, 0, `sample ${i}`);
  }
});

test('a really bad network is still caught within 10 s', () => {
  const lossy = (i) => ({ time: 2000 * i, since: 0, loss: i === 0 ? 0 : 0.1, rtt: 0.02, available: 6e6, limited: 'none' });
  const narrow = (i) => ({ time: 2000 * i, since: 0, loss: 0, rtt: 0.03, available: 1.5e6, limited: 'bandwidth' });
  const slow = (i) => ({ time: 2000 * i, since: 0, loss: 0, rtt: 0.4, available: 6e6, limited: 'none' });
  for (const make of [lossy, narrow, slow]) {
    let state = { tuner: newTuner(), weak: weakBadge() };
    for (let i = 0; i < 5; i += 1) state = afterSample(state, make(i));
    assert.equal(state.tuner.level, 1, make.name);
    assert.equal(state.weak.shown, true, make.name);
  }
});

test("afterSample judges the row's Weak signal at the level the sample was taken at", () => {
  // 3 Mbps spare is tight at full quality (8 Mbps) but fine at three-quarter (4 Mbps).
  const tight = { time: 60_000, since: 0, loss: 0, rtt: 0.02, available: 3e6, limited: 'bandwidth' };
  const atLevel1 = { tuner: { ...newTuner(), level: 1 }, weak: weakBadge() };
  const twice = afterSample(afterSample(atLevel1, tight), tight);
  assert.equal(twice.weak.shown, false);
  assert.equal(twice.tuner.level, 1);
});
