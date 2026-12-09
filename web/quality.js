// Network adaptation, kept free of the DOM so it can be unit-tested.
// The sharer samples each viewer's connection every 2 s and picks one of these levels.

export const LEVELS = [
  { name: 'full', scale: 1, maxBitrate: 8_000_000 },
  { name: 'three-quarter', scale: 4 / 3, maxBitrate: 4_000_000 },
  { name: 'half', scale: 2, maxBitrate: 2_000_000 },
  { name: 'saver', scale: 2, maxBitrate: 1_000_000 },
];

const BAD_TO_STEP_DOWN = 2;
const GOOD_TO_STEP_UP = 5;
const COOLDOWN_SAMPLES = 3;
// The first 6 s of a connection: WebRTC starts its bandwidth estimate at 300 kbps and is still probing upwards.
export const STARTUP_MS = 6000;
// Loss counts only when at least this many packets went out since the last sample (2 s, about 0.5 Mbps): a still
// screen sends 10-20 packets between receiver reports, so one lost packet would read as 5-10 %.
export const LOSS_MIN_PACKETS = 100;

export function newTuner() {
  return { level: 0, bad: 0, good: 0, cooldown: 0 };
}

// mode: 'auto' adapts, 'high' pins full quality, 'saver' pins the lowest level.
export function decide(tuner, sample, mode = 'auto') {
  const last = LEVELS.length - 1;
  if (mode === 'high') return { level: 0, bad: 0, good: 0, cooldown: 0 };
  if (mode === 'saver') return { level: last, bad: 0, good: 0, cooldown: 0 };
  if (tuner.cooldown > 0) return { ...tuner, bad: 0, good: 0, cooldown: tuner.cooldown - 1 };
  const isBad = isWeak(sample, tuner.level);
  // Loss is counted before NACK repairs it, and at the lower levels one lost packet in a receiver report reads about
  // 1%. WebRTC's own controller keeps raising the rate below 2% loss, so a sample under that counts as clean.
  const isGood = !isBad && sample.loss < 0.02 && sample.rtt < 0.15;
  const bad = isBad ? tuner.bad + 1 : 0;
  const good = isGood ? tuner.good + 1 : 0;
  if (bad >= BAD_TO_STEP_DOWN && tuner.level < last) {
    return { level: tuner.level + 1, bad: 0, good: 0, cooldown: COOLDOWN_SAMPLES };
  }
  if (good >= GOOD_TO_STEP_UP && tuner.level > 0) {
    return { level: tuner.level - 1, bad: 0, good: 0, cooldown: COOLDOWN_SAMPLES };
  }
  return { level: tuner.level, bad, good, cooldown: 0 };
}

function selectedPair(stats) {
  for (const report of stats.values()) {
    if (report.type === 'transport' && report.selectedCandidatePairId && stats.get) {
      const pair = stats.get(report.selectedCandidatePairId);
      if (pair) return pair;
    }
  }
  for (const report of stats.values()) {
    if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') return report;
  }
  return null;
}

// Sender-side sample from RTCPeerConnection.getStats(); `prev` is the previous sample (or null).
export function senderSample(prev, stats, now) {
  let out = null;
  let remote = null;
  for (const report of stats.values()) {
    if (report.type === 'outbound-rtp' && report.kind === 'video') out = report;
    else if (report.type === 'remote-inbound-rtp' && report.kind === 'video') remote = report;
  }
  const pair = selectedPair(stats);
  const bytes = out?.bytesSent ?? 0;
  const packets = out?.packetsSent ?? 0;
  const sent = prev ? packets - (prev.packets ?? packets) : 0;
  const seconds = prev ? (now - prev.time) / 1000 : 0;
  const bitrate = prev && seconds > 0 ? Math.max(0, ((bytes - prev.bytes) * 8) / seconds) : 0;
  return {
    time: now,
    since: prev?.since ?? now, // when this connection's first sample was taken
    bytes,
    packets,
    bitrate,
    fps: out?.framesPerSecond ?? 0,
    width: out?.frameWidth ?? 0,
    height: out?.frameHeight ?? 0,
    loss: sent >= LOSS_MIN_PACKETS ? (remote?.fractionLost ?? 0) : 0,
    rtt: remote?.roundTripTime ?? pair?.currentRoundTripTime ?? 0,
    available: pair?.availableOutgoingBitrate ?? 0,
    limited: out?.qualityLimitationReason ?? 'none',
  };
}

// Viewer-side sample: packet loss since the previous sample and the decoded frame rate.
export function receiverSample(prev, stats) {
  let inbound = null;
  for (const report of stats.values()) {
    if (report.type === 'inbound-rtp' && report.kind === 'video') inbound = report;
  }
  const packetsLost = inbound?.packetsLost ?? 0;
  const packetsReceived = inbound?.packetsReceived ?? 0;
  let loss = 0;
  if (prev) {
    const lost = Math.max(0, packetsLost - prev.packetsLost);
    const received = Math.max(0, packetsReceived - prev.packetsReceived);
    if (lost + received >= LOSS_MIN_PACKETS) loss = lost / (lost + received);
  }
  return { packetsLost, packetsReceived, loss, fps: inbound?.framesPerSecond ?? 0 };
}

// The viewer's "Weak signal" badge, from one isWeak() answer every 2 s: shown after 2 weak samples in a row,
// hidden after 3 clean ones, so it doesn't blink (and isn't read out again and again) when loss hovers around the
// limit. `run` counts the samples in a row that disagree with what is shown.
export function weakBadge(badge = { shown: false, run: 0 }, weak = false) {
  if (weak === badge.shown) return { shown: badge.shown, run: 0 };
  const run = badge.run + 1;
  return run >= (badge.shown ? 3 : 2) ? { shown: weak, run: 0 } : { shown: badge.shown, run };
}

// Little spare bandwidth only matters when the encoder says bandwidth holds it back (a still screen simply has little
// to send), and not while WebRTC is still finding the bandwidth at the start of a connection. Chrome's 'bandwidth'
// alone is not enough: it also means its own start-up ramp, or frames its encoder dropped, with bandwidth to spare.
export function squeezed(sample, level = 0) {
  const settling = Number.isFinite(sample.since) && sample.time - sample.since < STARTUP_MS;
  return !settling && sample.limited === 'bandwidth' && sample.available > 0 && sample.available < 0.5 * LEVELS[level].maxBitrate;
}

// One bad sample, for the tuner and for "Weak signal" alike; `level` is the one the sample was taken at.
// Low frame rate alone is not weak: screen capture sends few frames when nothing moves.
export function isWeak(sample, level = 0) {
  return sample.loss > 0.05 || sample.rtt > 0.3 || squeezed(sample, level);
}

export function describe(sample) {
  if (!sample || !sample.width) return '';
  const rate =
    sample.bitrate >= 1_000_000
      ? `${(sample.bitrate / 1_000_000).toFixed(1)} Mbps`
      : `${Math.round(sample.bitrate / 1000)} kbps`;
  return `${sample.width}×${sample.height} · ${Math.round(sample.fps)} fps · ${rate}`;
}

// One 2 s sample of a viewer: the tuner's next state and the row's Weak signal (held like the viewer's badge), both
// judged at the level the sample was taken at.
export function afterSample({ tuner, weak }, sample, mode = 'auto') {
  return { tuner: decide(tuner, sample, mode), weak: weakBadge(weak, isWeak(sample, tuner.level)) };
}
