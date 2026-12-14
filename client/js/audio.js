// Small synthesised sounds (no audio files).
let ctx, engine, gain, enabled = true;

export function unlockAudio() {
  if (ctx) { ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  engine = ctx.createOscillator();
  engine.type = 'sawtooth';
  const filter = ctx.createBiquadFilter();
  filter.frequency.value = 500;
  gain = ctx.createGain();
  gain.gain.value = 0;
  engine.connect(filter).connect(gain).connect(ctx.destination);
  engine.start();
}
export function setSound(on) { enabled = on; if (!on) engineSound(null); }
export function engineSound(speed) {
  if (!ctx) return;
  gain.gain.setTargetAtTime(speed === null || !enabled ? 0 : 0.035, ctx.currentTime, 0.1);
  if (speed !== null) engine.frequency.setTargetAtTime(55 + Math.abs(speed) * 3.2, ctx.currentTime, 0.08);
}
export function beep(freq, length = 0.18) {
  if (!ctx || !enabled) return;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.12, ctx.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + length);
  o.connect(g).connect(ctx.destination);
  o.start();
  o.stop(ctx.currentTime + length);
}
