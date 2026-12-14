// Arcade vehicle physics. The server runs this as the single source of truth;
// the browser runs the same code only to predict its own car between updates.
import { TRACK, HALF_WIDTH, WALL, nearest, gridSlot } from './track.js';

export const DT = 1 / 60;
export const CAR_RADIUS = 1.7;

export function createState(slot) {
  const g = gridSlot(slot);
  const m = ((g.progress % TRACK.length) + TRACK.length) % TRACK.length;
  return { x: g.x, z: g.z, h: g.heading, v: 0, steer: 0, idx: Math.floor(m / TRACK.step) % TRACK.count, progress: g.progress };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function stepCar(s, input, spec, dt = DT) {
  const throttle = clamp(input.t || 0, -1, 1);
  s.steer += clamp(clamp(input.s || 0, -1, 1) - s.steer, -7 * dt, 7 * dt);

  if (throttle > 0) s.v += spec.accel * throttle * (1 - 0.55 * clamp(s.v / spec.maxSpeed, 0, 1)) * dt;
  else if (throttle < 0) s.v -= (s.v > 0.5 ? 38 : 9) * dt;
  else s.v -= s.v * 0.5 * dt;
  s.v = clamp(s.v, -11, spec.maxSpeed);

  const p = TRACK.pts[s.idx];
  const lat = (s.x - p.x) * p.nx + (s.z - p.z) * p.nz;
  if (Math.abs(lat) > HALF_WIDTH) {
    const limit = spec.maxSpeed * (spec.snowGrip || 0.55);
    if (s.v > limit) s.v = Math.max(limit, s.v - 34 * dt);
  }

  const grip = clamp(s.v / 12, -1, 1) * (1 - 0.3 * clamp(Math.abs(s.v) / spec.maxSpeed, 0, 1));
  s.h += s.steer * spec.turn * grip * dt;
  s.x += Math.sin(s.h) * s.v * dt;
  s.z += Math.cos(s.h) * s.v * dt;
  constrain(s, dt);
}

/** Keep the car inside the barriers and update distance travelled along the lap. */
export function constrain(s, dt = DT) {
  const i = nearest(s.x, s.z, s.idx);
  let delta = i - s.idx;
  if (delta > TRACK.count / 2) delta -= TRACK.count;
  if (delta < -TRACK.count / 2) delta += TRACK.count;
  s.idx = i;
  const p = TRACK.pts[i];
  const lat = (s.x - p.x) * p.nx + (s.z - p.z) * p.nz;
  const along = (s.x - p.x) * p.tx + (s.z - p.z) * p.tz;
  // progress = whole samples passed plus the fraction past the current sample
  s.progress += delta * TRACK.step + along - (s.along || 0);
  s.along = along;
  if (Math.abs(lat) > WALL) {
    const push = Math.abs(lat) - WALL;
    s.x -= p.nx * Math.sign(lat) * push;
    s.z -= p.nz * Math.sign(lat) * push;
    s.v *= 1 - 0.9 * dt;
    // glance off the snowbank: turn gently back along the road
    let target = Math.atan2(p.tx, p.tz);
    if (Math.cos(s.h - target) < 0) target += Math.PI;
    s.h += Math.atan2(Math.sin(target - s.h), Math.cos(target - s.h)) * 3 * dt;
  }
}

/** Simple car-to-car bumping (server side). */
export function collide(states) {
  const min = CAR_RADIUS * 2;
  for (let i = 0; i < states.length; i++)
    for (let j = i + 1; j < states.length; j++) {
      const a = states[i], b = states[j];
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
      if (d >= min || d < 1e-4) continue;
      const push = (min - d) / 2, ux = dx / d, uz = dz / d;
      a.x -= ux * push; a.z -= uz * push;
      b.x += ux * push; b.z += uz * push;
      const avg = (a.v + b.v) / 2;
      a.v += (avg - a.v) * 0.15; b.v += (avg - b.v) * 0.15;
    }
}
