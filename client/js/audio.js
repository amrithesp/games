// Procedural Web Audio engine: layered car engine with simulated gears, snow/wind ambience,
// spatial opponent cars (max 4), UI/race chimes, collision thuds, and gentle festive synth music.
// Zero audio files; all parameters are smoothed with setTargetAtTime to prevent clicks or jumps.

const SETTINGS_KEY = 'cgp-audio';
const DEFAULT_AUDIO = { muted: false, master: 0.8, engine: 0.75, effects: 0.85, music: 0.35 };

let audioCfg = { ...DEFAULT_AUDIO };
try {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY));
  if (saved && typeof saved === 'object') audioCfg = { ...DEFAULT_AUDIO, ...saved };
} catch { /* ignore storage errors */ }

let ctx = null;
let masterGain, engineBus, effectsBus, musicBus, compressor;
let oscSub, oscBody, oscHarm, noiseNode, engineFilter, engineShaper, engineGain;
let snowGain, snowFilter, windGain, windFilter, scrapeGain, scrapeFilter;
let noiseBuffer = null;
let oppPool = [];
let musicTimer = null;
let musicStep = 0;

// Smoothed simulation state (prevents network jitter / collision spikes from jumping pitch)
let smoothSpeed = 0;
let smoothThrottle = 0;
let smoothRpm = 0.25;
let currentGear = 0;
let engineActive = false;
let lastCollisionAt = 0;
let burblePhase = 0;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothTime = (target, prev, dt, tau) => prev + (target - prev) * (1 - Math.exp(-Math.max(0.001, dt) / tau));

function saveAudioConfig() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(audioCfg)); } catch { /* ignore */ }
}

function makeNoiseBuffer(context) {
  const len = context.sampleRate * 2;
  const buf = context.createBuffer(1, len, context.sampleRate);
  const data = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    // Slight pink-ish tilt for warmer tyre, wind, and intake noise
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.96300 * b1 + white * 0.296516;
    b2 = 0.57000 * b2 + white * 1.052691;
    data[i] = clamp((b0 + b1 + b2 + white * 0.18) * 0.14, -1, 1);
  }
  return buf;
}

function makeSaturationCurve(drive = 2.4) {
  const samples = 256;
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / samples - 1;
    curve[i] = Math.tanh(x * drive) / Math.tanh(drive);
  }
  return curve;
}

function applyBusGains() {
  if (!ctx) return;
  const t = ctx.currentTime;
  const m = audioCfg.muted || document.hidden ? 0 : clamp(audioCfg.master, 0, 1);
  masterGain.gain.setTargetAtTime(m, t, 0.05);
  engineBus.gain.setTargetAtTime(clamp(audioCfg.engine, 0, 1), t, 0.05);
  effectsBus.gain.setTargetAtTime(clamp(audioCfg.effects, 0, 1), t, 0.05);
  musicBus.gain.setTargetAtTime(clamp(audioCfg.music, 0, 1) * 0.35, t, 0.06);
}

function createOpponentSlot() {
  const osc = ctx.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(70, ctx.currentTime);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(420, ctx.currentTime);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, ctx.currentTime);

  const panner = ctx.createPanner();
  panner.panningModel = 'equalpower';
  panner.distanceModel = 'inverse';
  panner.refDistance = 8;
  panner.maxDistance = 85;
  panner.rolloffFactor = 1.35;

  osc.connect(filter).connect(gain).connect(panner).connect(engineBus);
  osc.start();
  return { osc, filter, gain, panner };
}

export function unlockAudio(ev) {
  try {
    if (ev && ev.isTrusted === false) return;
    if (typeof navigator !== 'undefined' && navigator.userActivation && !navigator.userActivation.isActive) return;
    if (ctx) {
      if (ctx.state === 'suspended' && !document.hidden) ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    const t = ctx.currentTime;

    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-16, t);
    compressor.knee.setValueAtTime(18, t);
    compressor.ratio.setValueAtTime(4, t);
    compressor.attack.setValueAtTime(0.01, t);
    compressor.release.setValueAtTime(0.18, t);

    masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0, t);

    engineBus = ctx.createGain();
    effectsBus = ctx.createGain();
    musicBus = ctx.createGain();

    engineBus.connect(masterGain);
    effectsBus.connect(masterGain);
    musicBus.connect(masterGain);
    masterGain.connect(compressor).connect(ctx.destination);

    noiseBuffer = makeNoiseBuffer(ctx);

    // --- Player layered engine ---
    oscSub = ctx.createOscillator();
    oscSub.type = 'sine';
    oscSub.frequency.setValueAtTime(34, t);

    oscBody = ctx.createOscillator();
    oscBody.type = 'sawtooth';
    oscBody.frequency.setValueAtTime(68, t);

    oscHarm = ctx.createOscillator();
    oscHarm.type = 'triangle';
    oscHarm.frequency.setValueAtTime(136, t);

    noiseNode = ctx.createBufferSource();
    noiseNode.buffer = noiseBuffer;
    noiseNode.loop = true;

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.45, t);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.32, t);
    const harmGain = ctx.createGain();
    harmGain.gain.setValueAtTime(0.18, t);
    const intakeFilter = ctx.createBiquadFilter();
    intakeFilter.type = 'bandpass';
    intakeFilter.frequency.setValueAtTime(520, t);
    intakeFilter.Q.setValueAtTime(1.2, t);
    const intakeGain = ctx.createGain();
    intakeGain.gain.setValueAtTime(0.12, t);

    engineShaper = ctx.createWaveShaper();
    engineShaper.curve = makeSaturationCurve(2.2);
    engineShaper.oversample = '2x';

    engineFilter = ctx.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.setValueAtTime(320, t);
    engineFilter.Q.setValueAtTime(1.4, t);

    engineGain = ctx.createGain();
    engineGain.gain.setValueAtTime(0, t);

    oscSub.connect(subGain).connect(engineShaper);
    oscBody.connect(bodyGain).connect(engineShaper);
    oscHarm.connect(harmGain).connect(engineShaper);
    noiseNode.connect(intakeFilter).connect(intakeGain).connect(engineShaper);
    engineShaper.connect(engineFilter).connect(engineGain).connect(engineBus);

    oscSub.start();
    oscBody.start();
    oscHarm.start();
    noiseNode.start();

    // --- Continuous tyre / snow crunch & wind ambience ---
    const snowSrc = ctx.createBufferSource();
    snowSrc.buffer = noiseBuffer;
    snowSrc.loop = true;
    snowFilter = ctx.createBiquadFilter();
    snowFilter.type = 'bandpass';
    snowFilter.frequency.setValueAtTime(1100, t);
    snowFilter.Q.setValueAtTime(0.9, t);
    snowGain = ctx.createGain();
    snowGain.gain.setValueAtTime(0, t);
    snowSrc.connect(snowFilter).connect(snowGain).connect(effectsBus);
    snowSrc.start();

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = noiseBuffer;
    windSrc.loop = true;
    windFilter = ctx.createBiquadFilter();
    windFilter.type = 'lowpass';
    windFilter.frequency.setValueAtTime(340, t);
    windGain = ctx.createGain();
    windGain.gain.setValueAtTime(0, t);
    windSrc.connect(windFilter).connect(windGain).connect(effectsBus);
    windSrc.start();

    // Soft continuous scrape loop for rubbing walls or other cars
    const scrapeSrc = ctx.createBufferSource();
    scrapeSrc.buffer = noiseBuffer;
    scrapeSrc.loop = true;
    scrapeFilter = ctx.createBiquadFilter();
    scrapeFilter.type = 'bandpass';
    scrapeFilter.frequency.setValueAtTime(620, t);
    scrapeFilter.Q.setValueAtTime(2.0, t);
    scrapeGain = ctx.createGain();
    scrapeGain.gain.setValueAtTime(0, t);
    scrapeSrc.connect(scrapeFilter).connect(scrapeGain).connect(effectsBus);
    scrapeSrc.start();

    // Pool of 4 spatial opponent car engines
    oppPool = Array.from({ length: 4 }, () => createOpponentSlot());

    applyBusGains();
    startMusicLoop();
  } catch { /* Web Audio unavailable */ }
}

document.addEventListener('visibilitychange', () => {
  if (!ctx) return;
  if (document.hidden) {
    applyBusGains();
    if (ctx.state === 'running') ctx.suspend().catch(() => {});
  } else {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    applyBusGains();
  }
});

export function getAudioConfig() {
  return { ...audioCfg };
}

export function setAudioConfig(patch) {
  audioCfg = { ...audioCfg, ...patch };
  saveAudioConfig();
  applyBusGains();
}

export function setSound(on) {
  setAudioConfig({ muted: !on });
  if (!on) engineSound(null);
}

// Simulated 5-speed gearbox with hysteresis so gear shifts never chatter
const GEARS = [
  { up: 12, down: -1, min: 0, span: 14 },
  { up: 22, down: 9.5, min: 7, span: 17 },
  { up: 32, down: 19, min: 15, span: 19 },
  { up: 41, down: 28.5, min: 24, span: 20 },
  { up: 99, down: 37, min: 32, span: 22 }
];

/**
 * Updates the player's engine, tyre/snow crunch, and wind ambience smoothly.
 * Pass `speed === null` to fade all driving loops cleanly to silence over ~150 ms.
 */
export function engineSound(speed, { throttle = 0, offRoad = false, onIce = false, dt = 1 / 60 } = {}) {
  if (!ctx) return;
  const t = ctx.currentTime;
  if (speed === null || audioCfg.muted || document.hidden) {
    if (engineActive) {
      engineActive = false;
      engineGain.gain.setTargetAtTime(0, t, 0.05);
      snowGain.gain.setTargetAtTime(0, t, 0.05);
      windGain.gain.setTargetAtTime(0, t, 0.05);
      if (scrapeGain) scrapeGain.gain.setTargetAtTime(0, t, 0.05);
    }
    for (const slot of oppPool) slot.gain.gain.setTargetAtTime(0, t, 0.05);
    return;
  }

  engineActive = true;
  const absSpeed = Math.abs(speed);
  smoothSpeed = smoothTime(absSpeed, smoothSpeed, dt, 0.08);
  smoothThrottle = smoothTime(clamp(throttle, -1, 1), smoothThrottle, dt, 0.09);

  while (currentGear < GEARS.length - 1 && smoothSpeed > GEARS[currentGear].up) currentGear++;
  while (currentGear > 0 && smoothSpeed < GEARS[currentGear].down) currentGear--;

  const g = GEARS[currentGear];
  const rawRpm = clamp((smoothSpeed - g.min) / g.span, 0.18, 1.0);
  // Smooth RPM transitions so each upshift dips gently instead of jumping
  smoothRpm = smoothTime(rawRpm, smoothRpm, dt, 0.11);

  const load = clamp(Math.max(0, smoothThrottle), 0, 1);
  // Subtle lift-off decel burble when coasting from speed
  burblePhase += dt * 18;
  const decel = smoothThrottle <= 0.05 && smoothSpeed > 10;
  const burble = decel ? (0.88 + 0.12 * Math.sin(burblePhase) * Math.cos(burblePhase * 0.43)) : 1;

  const baseFreq = clamp(50 + smoothRpm * 135 + load * 12, 42, 230);
  oscSub.frequency.setTargetAtTime(baseFreq * 0.5, t, 0.06);
  oscBody.frequency.setTargetAtTime(baseFreq, t, 0.06);
  oscHarm.frequency.setTargetAtTime(baseFreq * 2.0, t, 0.06);

  const cutoff = clamp(280 + smoothRpm * 920 + load * 650 - (decel ? 180 : 0), 220, 2100);
  engineFilter.frequency.setTargetAtTime(cutoff, t, 0.08);

  const targetEngineGain = clamp((0.055 + load * 0.055 + smoothRpm * 0.025) * burble, 0, 0.15);
  engineGain.gain.setTargetAtTime(targetEngineGain, t, 0.06);

  // Snow / tyre crunch
  const speedNorm = clamp(smoothSpeed / 50, 0, 1);
  const surfaceFactor = offRoad ? 1.85 : onIce ? 0.55 : 0.9;
  const targetSnowGain = smoothSpeed > 1.5 ? clamp(speedNorm * 0.08 * surfaceFactor, 0, 0.14) : 0;
  snowFilter.frequency.setTargetAtTime(offRoad ? 850 : onIce ? 1850 : 1250 + speedNorm * 450, t, 0.08);
  snowGain.gain.setTargetAtTime(targetSnowGain, t, 0.07);

  // Wind rush grows smoothly with speed^2
  windFilter.frequency.setTargetAtTime(280 + speedNorm * 680, t, 0.1);
  windGain.gain.setTargetAtTime(clamp(speedNorm * speedNorm * 0.095, 0, 0.11), t, 0.09);
}

/**
 * Spatialises up to 4 nearest moving opponent cars around the player's camera/car.
 * Each item in `nearby`: { x, z, vx, vz, speed, distSq }
 */
export function updateOpponentAudio(listenerPos, listenerForward, listenerVel, nearby) {
  if (!ctx || !oppPool.length) return;
  const t = ctx.currentTime;
  if (audioCfg.muted || document.hidden || !engineActive) {
    for (const slot of oppPool) slot.gain.gain.setTargetAtTime(0, t, 0.06);
    return;
  }

  const L = ctx.listener;
  if (L.positionX) {
    L.positionX.setTargetAtTime(listenerPos.x, t, 0.05);
    L.positionY.setTargetAtTime(1.5, t, 0.05);
    L.positionZ.setTargetAtTime(listenerPos.z, t, 0.05);
    L.forwardX.setTargetAtTime(listenerForward.x, t, 0.05);
    L.forwardY.setTargetAtTime(0, t, 0.05);
    L.forwardZ.setTargetAtTime(listenerForward.z, t, 0.05);
    L.upX.setTargetAtTime(0, t, 0.05);
    L.upY.setTargetAtTime(1, t, 0.05);
    L.upZ.setTargetAtTime(0, t, 0.05);
  }

  const count = Math.min(4, nearby.length);
  for (let i = 0; i < oppPool.length; i++) {
    const slot = oppPool[i];
    if (i >= count) {
      slot.gain.gain.setTargetAtTime(0, t, 0.07);
      continue;
    }
    const c = nearby[i];
    const dist = Math.max(1, Math.sqrt(c.distSq));
    // Subtle Doppler pitch factor based on closing speed
    const ux = (c.x - listenerPos.x) / dist;
    const uz = (c.z - listenerPos.z) / dist;
    const relVel = (c.vx - listenerVel.x) * ux + (c.vz - listenerVel.z) * uz;
    const doppler = clamp(1 - relVel / 340, 0.86, 1.16);
    const freq = clamp((58 + Math.abs(c.speed) * 2.1) * doppler, 48, 210);

    if (slot.panner.positionX) {
      slot.panner.positionX.setTargetAtTime(c.x, t, 0.05);
      slot.panner.positionY.setTargetAtTime(1.0, t, 0.05);
      slot.panner.positionZ.setTargetAtTime(c.z, t, 0.05);
    }
    slot.osc.frequency.setTargetAtTime(freq, t, 0.08);
    slot.filter.frequency.setTargetAtTime(340 + Math.abs(c.speed) * 14, t, 0.08);
    const vol = clamp((1 - dist / 85) * 0.08, 0, 0.08);
    slot.gain.gain.setTargetAtTime(vol, t, 0.07);
  }
}

export function setScrapeSound(intensity = 0) {
  if (!ctx || !scrapeGain) return;
  const t = ctx.currentTime;
  if (audioCfg.muted || document.hidden || ctx.state !== 'running' || !engineActive) {
    scrapeGain.gain.setTargetAtTime(0, t, 0.06);
    return;
  }
  const v = clamp(intensity, 0, 1);
  scrapeFilter.frequency.setTargetAtTime(480 + v * 520, t, 0.07);
  scrapeGain.gain.setTargetAtTime(v > 0.04 ? v * 0.095 : 0, t, 0.06);
}

export function collisionSound(intensity = 0.5, isBarrier = false, pos = null) {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  const nowMs = performance.now();
  if (!pos && nowMs - lastCollisionAt < 130) return;
  if (!pos) lastCollisionAt = nowMs;

  const strength = clamp(intensity, 0.1, 1);
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = isBarrier ? 'triangle' : 'sine';
  osc.frequency.setValueAtTime((isBarrier ? 115 : 155) + strength * 45, t);
  osc.frequency.exponentialRampToValueAtTime(38, t + 0.19);

  gain.gain.setValueAtTime(0.001, t);
  gain.gain.linearRampToValueAtTime(0.18 * strength, t + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.23);

  let dest = effectsBus;
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.z)) {
    const panner = ctx.createPanner();
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'inverse';
    panner.refDistance = 10;
    panner.maxDistance = 95;
    panner.rolloffFactor = 1.4;
    if (panner.positionX) {
      panner.positionX.setValueAtTime(pos.x, t);
      panner.positionY.setValueAtTime(1, t);
      panner.positionZ.setValueAtTime(pos.z, t);
    }
    panner.connect(effectsBus);
    dest = panner;
  }

  osc.connect(gain).connect(dest);
  osc.start(t);
  osc.stop(t + 0.25);

  if (noiseBuffer) {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const f = ctx.createBiquadFilter();
    f.type = isBarrier ? 'lowpass' : 'bandpass';
    f.frequency.setValueAtTime(isBarrier ? 650 : 950, t);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.001, t);
    ng.gain.linearRampToValueAtTime((isBarrier ? 0.12 : 0.09) * strength, t + 0.015);
    ng.gain.exponentialRampToValueAtTime(0.0005, t + 0.2);
    src.connect(f).connect(ng).connect(dest);
    src.start(t);
    src.stop(t + 0.22);
  }
}

function playTone(freq, delay, len, vol = 0.1, type = 'sine', bus = effectsBus) {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(0.0005, t);
  gain.gain.linearRampToValueAtTime(vol, t + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0005, t + len);
  osc.connect(gain).connect(bus);
  osc.start(t);
  osc.stop(t + len + 0.02);
}

export function beep(freq, length = 0.18) {
  if (!ctx || audioCfg.muted || document.hidden) return;
  if (freq >= 800) {
    // Clean "GO!" double-octave festive chime
    playTone(523.25, 0, length, 0.12, 'triangle');
    playTone(783.99, 0.02, length, 0.1, 'triangle');
    playTone(1046.5, 0.04, length * 1.1, 0.09, 'sine');
  } else {
    playTone(freq, 0, length, 0.12, 'triangle');
  }
}

export function lapChime() {
  playTone(659.25, 0, 0.22, 0.11, 'sine');
  playTone(987.77, 0.09, 0.34, 0.12, 'sine');
}

export function finishFanfare() {
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, i) => playTone(f, i * 0.1, i === 3 ? 0.65 : 0.24, 0.13, 'triangle'));
}

export function uiClick() {
  playTone(640, 0, 0.045, 0.045, 'sine');
}

export function obstacleSound(type) {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  if (type === 'gift') {
    playTone(587.33, 0, 0.08, 0.11, 'triangle');
    playTone(880, 0.04, 0.14, 0.09, 'sine');
  } else if (type === 'ice') {
    playTone(1320, 0, 0.18, 0.06, 'sine');
    playTone(987, 0.06, 0.22, 0.05, 'sine');
  } else if (type === 'cones') {
    playTone(420, 0, 0.07, 0.09, 'square');
    playTone(290, 0.04, 0.09, 0.08, 'triangle');
  } else {
    // snowpile / snowman soft heavy thump
    collisionSound(type === 'snowpile' ? 0.65 : 0.78, true);
  }
}

export function trophyChime(place = 1) {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  const chords = {
    3: [440, 554.37, 659.25],
    2: [523.25, 659.25, 783.99],
    1: [587.33, 739.99, 880.0, 1174.66]
  };
  const notes = chords[place] || chords[1];
  notes.forEach((f, i) => playTone(f, i * 0.08, 0.48, 0.11, 'triangle'));
  // Soft filtered noise crowd cheer swell
  if (noiseBuffer) {
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(place === 1 ? 1150 : 880, t);
    bp.Q.setValueAtTime(1.1, t);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(place === 1 ? 0.14 : 0.08, t + 0.18);
    g.gain.exponentialRampToValueAtTime(0.0005, t + (place === 1 ? 1.4 : 0.85));
    src.connect(bp).connect(g).connect(effectsBus);
    src.start(t);
    src.stop(t + 1.5);
  }
}

export function fireworkPop() {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  playTone(220, 0, 0.09, 0.07, 'triangle');
  playTone(1046.5, 0.04, 0.25, 0.05, 'sine');
}

export function boostSound() {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  playTone(440, 0, 0.14, 0.09, 'sawtooth');
  playTone(659.25, 0.05, 0.18, 0.09, 'triangle');
  playTone(880, 0.1, 0.22, 0.08, 'sine');
}

function connectSpatialOrBus(pos) {
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) return effectsBus;
  const t = ctx.currentTime;
  const panner = ctx.createPanner();
  panner.panningModel = 'equalpower';
  panner.distanceModel = 'inverse';
  panner.refDistance = 10;
  panner.maxDistance = 95;
  panner.rolloffFactor = 1.35;
  if (panner.positionX) {
    panner.positionX.setValueAtTime(pos.x, t);
    panner.positionY.setValueAtTime(1, t);
    panner.positionZ.setValueAtTime(pos.z, t);
  }
  panner.connect(effectsBus);
  return panner;
}

export function rouletteTick(final = false) {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  if (final) {
    playTone(783.99, 0, 0.09, 0.1, 'triangle');
    playTone(1046.5, 0.04, 0.16, 0.11, 'sine');
    playTone(1318.5, 0.09, 0.22, 0.09, 'sine');
  } else {
    playTone(700 + Math.random() * 140, 0, 0.035, 0.045, 'triangle');
  }
}

export function coinSound() {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  playTone(987.77, 0, 0.06, 0.08, 'sine');
  playTone(1318.5, 0.045, 0.14, 0.08, 'sine');
}

export function itemPickupSound() {
  playTone(587.33, 0, 0.08, 0.09, 'sine');
  playTone(783.99, 0.05, 0.12, 0.1, 'triangle');
  playTone(1046.5, 0.1, 0.16, 0.09, 'sine');
}

export function itemUseSound(item, pos = null) {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  const dest = connectSpatialOrBus(pos);
  if (item === 'boost' || item === 'jingle') {
    playTone(440, 0, 0.14, 0.09, 'sawtooth', dest);
    playTone(659.25, 0.05, 0.18, 0.09, 'triangle', dest);
    playTone(880, 0.1, 0.24, 0.08, 'sine', dest);
  } else if (item === 'shield') {
    playTone(523.25, 0, 0.22, 0.09, 'sine', dest);
    playTone(783.99, 0.04, 0.28, 0.08, 'sine', dest);
  } else if (item === 'bells') {
    playTone(1174.66, 0, 0.22, 0.09, 'sine', dest);
    playTone(1479.98, 0.06, 0.24, 0.09, 'sine', dest);
    playTone(1760.0, 0.12, 0.3, 0.08, 'sine', dest);
  } else if (item === 'teleport') {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => playTone(f, i * 0.04, 0.14, 0.08, 'sine', dest));
  } else if (item === 'blizzard') {
    playTone(392, 0, 0.28, 0.1, 'triangle', dest);
    playTone(1244, 0.03, 0.35, 0.06, 'sine', dest);
  } else if (item === 'snowflake') {
    playTone(987, 0, 0.14, 0.08, 'sine', dest);
    playTone(1480, 0.05, 0.18, 0.07, 'sine', dest);
  } else if (item === 'cocoa' || item === 'bomb') {
    playTone(item === 'bomb' ? 190 : 280, 0, 0.12, 0.09, 'triangle', dest);
  } else {
    // Rocket or Triple Snowballs launch whoosh
    playTone(item === 'rocket' ? 320 : 540, 0, 0.15, 0.1, 'sawtooth', dest);
    playTone(item === 'rocket' ? 210 : 420, 0.05, 0.18, 0.07, 'triangle', dest);
  }
}

export function powerHitSound(kind, blocked = false, pos = null) {
  if (!ctx || ctx.state !== 'running' || audioCfg.muted || document.hidden) return;
  const dest = connectSpatialOrBus(pos);
  if (blocked) {
    // Shield pop deflect chime
    playTone(880, 0, 0.12, 0.1, 'triangle', dest);
    playTone(587.33, 0.05, 0.16, 0.08, 'sine', dest);
    return;
  }
  if (kind === 'snowflake' || kind === 'blizzard') {
    playTone(1480, 0, 0.14, 0.08, 'sine', dest);
    playTone(1975, 0.04, 0.22, 0.07, 'sine', dest);
  } else if (kind === 'bells') {
    playTone(1567.98, 0, 0.32, 0.1, 'sine', dest);
    playTone(2093.0, 0.04, 0.36, 0.08, 'sine', dest);
  } else if (kind === 'teleport') {
    playTone(1046.5, 0, 0.16, 0.09, 'sine', dest);
    playTone(1567.98, 0.06, 0.22, 0.08, 'sine', dest);
  } else if (kind === 'bomb' || kind === 'rocket') {
    collisionSound(kind === 'bomb' ? 0.9 : 0.8, false, pos);
  } else {
    collisionSound(0.45, true, pos);
  }
}

// Gentle original winter music-box loop (synthesized chimes, zero copyrighted melodies)
const MELODY = [
  523.25, 659.25, 783.99, 659.25, 587.33, 698.46, 880.0, 698.46,
  523.25, 659.25, 783.99, 1046.5, 987.77, 783.99, 659.25, 587.33
];
const BASS = [130.81, 130.81, 130.81, 130.81, 174.61, 174.61, 196.0, 196.0,
  130.81, 130.81, 164.81, 164.81, 196.0, 196.0, 130.81, 130.81];

function startMusicLoop() {
  if (musicTimer) return;
  musicTimer = setInterval(() => {
    if (!ctx || ctx.state !== 'running' || audioCfg.muted || audioCfg.music <= 0.01 || document.hidden) return;
    const i = musicStep % MELODY.length;
    playTone(MELODY[i], 0, 0.48, 0.14, 'sine', musicBus);
    if (i % 2 === 0) playTone(BASS[i], 0, 0.85, 0.11, 'triangle', musicBus);
    musicStep++;
  }, 420);
}

export function disposeAudio() {
  if (musicTimer) { clearInterval(musicTimer); musicTimer = null; }
  if (ctx) {
    try { ctx.close(); } catch { /* ignore */ }
    ctx = null;
  }
  oppPool = [];
}
