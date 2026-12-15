// Arcade vehicle & collision physics. The server runs this as the single source of truth;
// the browser runs the same code to predict its own car and wall contacts between updates.
import { nearest, nearestGlobal, gridSlot, pointAt } from './track.js';
import { CARS } from './cars.js';
import { POWERS } from './powers.js';

export const DT = 1 / 60;
export const CAR_RADIUS = 1.7;

// Centralized collision tuning config (shared by server & tests).
export const COLLISION = {
  restitution: 0.35,        // car-to-car bounce (0.3 .. 0.4)
  wallRestitution: 0.28,    // snowbank barrier bounce
  wallHeadOnLoss: 0.55,     // extra speed loss when hitting a barrier head-on
  wallScrapeFriction: 0.08, // speed drag per tick-scaled step when rubbing along a barrier
  friction: 0.22,           // tangential rubbing friction between cars
  spinFactor: 0.38,         // yaw spin impulse scale on off-centre impacts
  maxSpin: 1.15,            // maximum angular velocity from a single hit (rad/s)
  maxSpeedDelta: 12,        // cap speed change from any single collision (m/s)
  maxPushPerTick: 0.9,      // smooth separation cap per solver iteration (m)
  solverIterations: 3,      // iterations per tick to resolve stacked cars cleanly
  pairCooldownMs: 65,       // per-pair impulse cooldown to prevent vibration/jitter
  ghostStartMs: 2000,       // ghost mode duration after GO
  ghostResetMs: 1800,       // short ghost mode after Reset to track
  lightScale: 0.52,         // impulse scale in 'light' collision mode
  lateralDecay: 5.5,        // sideways slip decay rate (1/s)
  spinDecay: 6.5,           // yaw spin decay rate (1/s)
  broadPhaseCell: 8         // spatial hash cell size in metres
};

// Obstacle tuning (shared by server and client prediction)
export const OBSTACLES = {
  invulnMs: 1000,           // per-obstacle invulnerability window so a car never gets hit twice/stuck
  minSpeedAfterHit: 9,      // slowdown floor (never stops or reverses a moving car)
  giftRespawnMs: 10000,     // gift boxes respawn after 10 s
  types: {
    snowpile: { radius: 1.75, slow: 0.40, spin: 0,    iceMs: 0,    respawnMs: 0 },
    gift:     { radius: 1.35, slow: 0.20, spin: 0.22, iceMs: 0,    respawnMs: 10000 },
    ice:      { radius: 2.35, slow: 0.0,  spin: 0.12, iceMs: 1500, respawnMs: 0 },
    snowman:  { radius: 1.35, slow: 0.30, spin: 0.55, iceMs: 0,    respawnMs: 0 },
    cones:    { radius: 1.45, slow: 0.12, spin: 0.08, iceMs: 0,    respawnMs: 0 }
  }
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const finite = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
const DEFAULT_SPEC = CARS.sleigh;

function carDims(spec) {
  const s = spec || DEFAULT_SPEC;
  const width = s.width || 2.3;
  const length = s.length || 4.2;
  const mass = s.mass || 1.0;
  const r = width * 0.5;
  const offset = Math.max(0.2, length * 0.5 - r);
  return { r, offset, halfLen: length * 0.5, invMass: 1 / mass };
}

export function createState(track, slot, id = slot) {
  const g = gridSlot(track, slot);
  const m = ((g.progress % track.length) + track.length) % track.length;
  return {
    id,
    x: g.x,
    z: g.z,
    h: g.heading,
    v: 0,
    vl: 0,      // sideways slip velocity along car's right-hand axis
    spin: 0,    // post-impact yaw angular velocity (rad/s)
    steer: 0,
    idx: Math.floor(m / track.step) % track.count,
    progress: g.progress,
    along: 0,
    ghostUntil: 0,
    wallHit: 0,
    wallScrape: 0,
    iceUntil: 0,
    slowUntil: 0,
    freezeUntil: 0,
    stunUntil: 0,
    blindUntil: 0,
    shieldUntil: 0,
    boostUntil: 0,
    hitInvulnUntil: 0,
    slowFactor: 1,
    coinCount: 0,
    coinBonusUntil: 0,
    driftCharge: 0,
    obsCooldowns: null,
    padCooldowns: null
  };
}

/** Returns true if the current track distance lies inside one of the track's icy patches. */
export function isOnIce(track, dist) {
  const zones = track.iceZones;
  if (!zones || !zones.length) return false;
  const m = ((dist % track.length) + track.length) % track.length;
  for (let i = 0; i < zones.length; i++) {
    const [start, end] = zones[i];
    if (m >= start && m <= end) return true;
  }
  return false;
}

export function stepCar(track, s, input, spec, dt = DT, timeMs = 0) {
  const safeDt = clamp(finite(dt, DT), 0, 0.25);
  const rawT = finite(input?.t, 0);
  const rawS = finite(input?.s, 0);
  const throttle = clamp(rawT, -1, 1);
  const targetSteer = clamp(rawS, -1, 1);

  s.x = finite(s.x, 0);
  s.z = finite(s.z, 0);
  s.h = finite(s.h, 0);
  s.v = finite(s.v, 0);
  s.vl = finite(s.vl, 0);
  s.spin = finite(s.spin, 0);
  s.steer = finite(s.steer, 0);
  s.progress = finite(s.progress, 0);
  s.wallHit = 0;
  s.wallScrape = 0;

  s.steer += clamp(targetSteer - s.steer, -7 * safeDt, 7 * safeDt);

  const dist = s.idx * track.step;
  const onIce = isOnIce(track, dist) || (s.iceUntil > timeMs) || (s.freezeUntil > timeMs);
  const boosting = s.boostUntil > timeMs;
  const frozenOrSlowed = (s.slowUntil > timeMs) || (s.freezeUntil > timeMs) || (s.stunUntil > timeMs);
  const coinBonus = (s.coinCount || 0) >= POWERS.coinTarget ? POWERS.coinBonusSpeed : 0;
  const slowCapMul = frozenOrSlowed ? clamp(finite(s.slowFactor, 0.72), 0.48, 1) : 1;
  if (!frozenOrSlowed) s.slowFactor = 1;
  const maxSpd = (spec.maxSpeed + coinBonus + (boosting ? POWERS.effects.boost.bonusSpeed : 0)) * slowCapMul;
  const accelMul = (onIce ? 0.72 : 1) * (boosting ? POWERS.effects.boost.accelMul : frozenOrSlowed ? 0.65 : 1);
  const brakeMul = onIce ? 0.65 : 1;
  const turnMul = (s.stunUntil > timeMs ? 0.6 : 1) * (onIce ? 0.74 : 1);

  if (boosting && s.v < maxSpd * 0.92) {
    s.v += 24 * safeDt;
  } else if (throttle > 0) {
    s.v += spec.accel * accelMul * throttle * (1 - 0.55 * clamp(s.v / Math.max(1, maxSpd), 0, 1)) * safeDt;
  } else if (throttle < 0) {
    s.v -= (s.v > 0.5 ? 38 * brakeMul : 9) * safeDt;
  } else {
    s.v -= s.v * (onIce ? 0.28 : 0.5) * safeDt;
  }
  s.v = clamp(s.v, -11, maxSpd);

  // Drift boost: holding a sharp turn at speed charges driftCharge; releasing triggers a mini boost
  if (Math.abs(s.steer) > 0.72 && s.v > 22 && throttle > 0) {
    s.driftCharge = clamp(finite(s.driftCharge, 0) + safeDt * 1.15, 0, 1);
  } else {
    if (s.driftCharge >= 0.75 && Math.abs(s.steer) < 0.5 && timeMs >= 0) {
      s.boostUntil = Math.max(finite(s.boostUntil, 0), timeMs + 900);
      s.v = Math.min(spec.maxSpeed + 10, s.v + 5.5);
      s.driftCharge = 0;
    } else {
      s.driftCharge = Math.max(0, finite(s.driftCharge, 0) - safeDt * 0.9);
    }
  }

  const p = track.pts[s.idx] || track.pts[0];
  const lat = (s.x - p.x) * p.nx + (s.z - p.z) * p.nz;
  if (Math.abs(lat) > track.halfWidth) {
    const limit = spec.maxSpeed * (spec.snowGrip || 0.55) + (boosting ? 6 : 0);
    if (s.v > limit) s.v = Math.max(limit, s.v - 34 * safeDt);
  }

  const grip = clamp(s.v / 12, -1, 1) * (1 - 0.3 * clamp(Math.abs(s.v) / spec.maxSpeed, 0, 1));
  s.h += (s.steer * spec.turn * turnMul * grip + s.spin) * safeDt;
  if (s.h > Math.PI || s.h < -Math.PI) {
    s.h = Math.atan2(Math.sin(s.h), Math.cos(s.h));
  }

  const fx = Math.sin(s.h), fz = Math.cos(s.h);
  const rx = fz, rz = -fx;
  s.x += (fx * s.v + rx * s.vl) * safeDt;
  s.z += (fz * s.v + rz * s.vl) * safeDt;

  // Exponential decay of post-collision sideways slip and yaw spin
  const slipDecay = Math.exp(-(onIce ? COLLISION.lateralDecay * 0.45 : COLLISION.lateralDecay) * safeDt);
  s.vl *= slipDecay;
  if (Math.abs(s.vl) < 0.01) s.vl = 0;
  s.spin *= Math.exp(-COLLISION.spinDecay * safeDt);
  if (Math.abs(s.spin) < 0.005) s.spin = 0;

  constrain(track, s, safeDt);
}

/** Keep the car inside the barriers, bounce/scrape off walls, and update lap progress. */
export function constrain(track, s, dt = DT) {
  const safeDt = clamp(finite(dt, DT), 0, 0.25);
  s.x = finite(s.x, 0);
  s.z = finite(s.z, 0);
  s.h = finite(s.h, 0);
  s.v = finite(s.v, 0);
  s.vl = finite(s.vl, 0);

  const i = nearest(track, s.x, s.z, s.idx);
  let delta = i - s.idx;
  if (delta > track.count / 2) delta -= track.count;
  if (delta < -track.count / 2) delta += track.count;
  s.idx = i;
  const p = track.pts[i];
  const lat = (s.x - p.x) * p.nx + (s.z - p.z) * p.nz;
  const along = (s.x - p.x) * p.tx + (s.z - p.z) * p.tz;
  s.progress += delta * track.step + along - finite(s.along, 0);
  s.along = along;

  if (Math.abs(lat) > track.wall) {
    const push = Math.abs(lat) - track.wall;
    const sign = lat >= 0 ? 1 : -1;
    // Strictly clamp inside track.wall so a car can never escape the track
    s.x -= p.nx * sign * push;
    s.z -= p.nz * sign * push;

    // Inward wall normal points back toward track centre
    const wnx = -sign * p.nx;
    const wnz = -sign * p.nz;
    const wtx = p.tx, wtz = p.tz;

    const fx = Math.sin(s.h), fz = Math.cos(s.h);
    const rx = fz, rz = -fx;
    let vx = fx * s.v + rx * s.vl;
    let vz = fz * s.v + rz * s.vl;
    const speed = Math.hypot(vx, vz);

    const vn = vx * wnx + vz * wnz; // negative when moving into the wall
    const vt = vx * wtx + vz * wtz; // speed along the wall (scraping)

    if (vn < -0.2) {
      const impactAngle = speed > 0.5 ? clamp(-vn / speed, 0, 1) : 1;
      const bounce = COLLISION.wallRestitution;
      // Reflect inward normal component with restitution and apply head-on energy loss
      const newVn = -vn * bounce;
      const loss = 1 - impactAngle * COLLISION.wallHeadOnLoss * 0.45 - COLLISION.wallScrapeFriction * safeDt * 60;
      const newVt = vt * clamp(loss, 0.3, 1);

      vx = wnx * newVn + wtx * newVt;
      vz = wnz * newVn + wtz * newVt;

      // Project back into car local forward + lateral velocities, capped by maxSpeedDelta
      const nextV = vx * fx + vz * fz;
      const nextVl = vx * rx + vz * rz;
      s.v += clamp(nextV - s.v, -COLLISION.maxSpeedDelta, COLLISION.maxSpeedDelta);
      s.vl = clamp(nextVl, -14, 14);

      // Gentle glance steer away from the wall on shallow hits so cars don't stick
      let target = Math.atan2(p.tx, p.tz);
      if (Math.cos(s.h - target) < 0) target += Math.PI;
      const alignRate = (2.5 + 3.5 * (1 - impactAngle)) * safeDt;
      s.h += Math.atan2(Math.sin(target - s.h), Math.cos(target - s.h)) * Math.min(0.45, alignRate);

      const hitStrength = clamp(-vn / 28, 0, 1);
      if (hitStrength > s.wallHit) s.wallHit = hitStrength;
      if (Math.abs(vt) > 4 && impactAngle < 0.55) {
        s.wallScrape = Math.max(s.wallScrape, clamp(Math.abs(vt) / 30, 0.1, 1));
      }
    } else if (Math.abs(vt) > 3) {
      s.wallScrape = Math.max(s.wallScrape, clamp(Math.abs(vt) / 35, 0.08, 0.7));
      s.v *= Math.max(0, 1 - COLLISION.wallScrapeFriction * safeDt * 12);
    }
  }
}

// Reusable spatial hash structures to avoid per-tick GC allocations
const gridBuckets = new Map();
const activeIndices = [];

function resolvePair(a, b, specA, specB, modeScale, timeMs, pairCooldowns, onHit) {
  const da = carDims(specA);
  const db = carDims(specB);

  const dxCenter = b.x - a.x;
  const dzCenter = b.z - a.z;
  const maxDist = da.halfLen + db.halfLen + 0.4;
  if (dxCenter * dxCenter + dzCenter * dzCenter > maxDist * maxDist) return false;

  const fax = Math.sin(a.h), faz = Math.cos(a.h);
  const fbx = Math.sin(b.h), fbz = Math.cos(b.h);

  // 3 overlapping circles per car (rear, middle, front)
  let bestPen = 0;
  let bestNx = 0, bestNz = 0;
  let bestCx = 0, bestCz = 0;
  let hitCount = 0;
  let sumCx = 0, sumCz = 0;
  const minSep = da.r + db.r;
  const minSepSq = minSep * minSep;

  for (let ia = -1; ia <= 1; ia++) {
    const cax = a.x + fax * da.offset * ia;
    const caz = a.z + faz * da.offset * ia;
    for (let ib = -1; ib <= 1; ib++) {
      const cbx = b.x + fbx * db.offset * ib;
      const cbz = b.z + fbz * db.offset * ib;
      const dx = cbx - cax;
      const dz = cbz - caz;
      const dSq = dx * dx + dz * dz;
      if (dSq >= minSepSq) continue;

      const d = Math.sqrt(dSq);
      let nx, nz;
      if (d > 1e-4) {
        nx = dx / d;
        nz = dz / d;
      } else {
        const dc = Math.hypot(dxCenter, dzCenter);
        if (dc > 1e-4) { nx = dxCenter / dc; nz = dzCenter / dc; }
        else { nx = faz; nz = -fax; }
      }
      const pen = minSep - d;
      const contactX = cax + nx * (da.r - pen * 0.5);
      const contactZ = caz + nz * (da.r - pen * 0.5);
      hitCount++;
      sumCx += contactX;
      sumCz += contactZ;
      if (pen > bestPen) {
        bestPen = pen;
        bestNx = nx;
        bestNz = nz;
        bestCx = contactX;
        bestCz = contactZ;
      }
    }
  }

  if (hitCount === 0 || bestPen <= 1e-4) return false;

  // Average contact point across overlapping circles prevents false spin on parallel side-by-side rubs
  const cx = sumCx / hitCount;
  const cz = sumCz / hitCount;
  const nx = bestNx, nz = bestNz;

  const invSum = da.invMass + db.invMass;
  if (invSum <= 1e-6) return false;
  const wA = da.invMass / invSum;
  const wB = db.invMass / invSum;

  const keyA = a.id ?? 0;
  const keyB = b.id ?? 0;
  const pairKey = keyA < keyB ? `${keyA}:${keyB}` : `${keyB}:${keyA}`;
  const lastHit = pairCooldowns ? (pairCooldowns.get(pairKey) ?? -Infinity) : -Infinity;
  const coolingDown = (timeMs - lastHit) < COLLISION.pairCooldownMs;

  // Separate overlap smoothly (never teleport; gentler during cooldown to prevent jitter)
  const sep = Math.min(bestPen * (coolingDown ? 0.55 : 0.95), COLLISION.maxPushPerTick);
  a.x -= nx * sep * wA;
  a.z -= nz * sep * wA;
  b.x += nx * sep * wB;
  b.z += nz * sep * wB;

  if (coolingDown) return true;

  const rax = fax, raz = faz;
  const rbx = fbx, rbz = fbz;
  const lax = faz, laz = -fax;
  const lbx = fbz, lbz = -fbx;

  const vAx = rax * a.v + lax * finite(a.vl, 0);
  const vAz = raz * a.v + laz * finite(a.vl, 0);
  const vBx = rbx * b.v + lbx * finite(b.vl, 0);
  const vBz = rbz * b.v + lbz * finite(b.vl, 0);

  const rvx = vBx - vAx;
  const rvz = vBz - vAz;
  const vn = rvx * nx + rvz * nz;

  if (vn >= 0) return true; // already separating

  if (pairCooldowns) pairCooldowns.set(pairKey, timeMs);

  const e = COLLISION.restitution * modeScale;
  const jRaw = -(1 + e) * vn / invSum;
  const j = Math.max(0, jRaw);

  const impX = j * nx;
  const impZ = j * nz;

  // Tangential rubbing friction along contact surface
  const tx = -nz, tz = nx;
  const vt = rvx * tx + rvz * tz;
  const jt = clamp(-vt * COLLISION.friction * modeScale / invSum, -j * 0.6, j * 0.6);

  const totImpX = impX + jt * tx;
  const totImpZ = impZ + jt * tz;

  const dvAx = -totImpX * da.invMass;
  const dvAz = -totImpZ * da.invMass;
  const dvBx = totImpX * db.invMass;
  const dvBz = totImpZ * db.invMass;

  // Project velocity deltas onto each car's forward and lateral axes, clamped per collision
  const dVa = clamp(dvAx * rax + dvAz * raz, -COLLISION.maxSpeedDelta, COLLISION.maxSpeedDelta);
  const dVla = clamp(dvAx * lax + dvAz * laz, -COLLISION.maxSpeedDelta, COLLISION.maxSpeedDelta);
  const dVb = clamp(dvBx * rbx + dvBz * rbz, -COLLISION.maxSpeedDelta, COLLISION.maxSpeedDelta);
  const dVlb = clamp(dvBx * lbx + dvBz * lbz, -COLLISION.maxSpeedDelta, COLLISION.maxSpeedDelta);

  a.v = clamp(a.v + dVa, -11, specA?.maxSpeed || 50);
  a.vl = clamp(finite(a.vl, 0) + dVla, -14, 14);
  b.v = clamp(b.v + dVb, -11, specB?.maxSpeed || 50);
  b.vl = clamp(finite(b.vl, 0) + dVlb, -14, 14);

  // Off-centre yaw torque (2D cross product r x impulse)
  const leverAx = cx - a.x, leverAz = cz - a.z;
  const leverBx = cx - b.x, leverBz = cz - b.z;
  const torqueA = (leverAz * (-totImpX) - leverAx * (-totImpZ)) * da.invMass * COLLISION.spinFactor * modeScale;
  const torqueB = (leverBz * totImpX - leverBx * totImpZ) * db.invMass * COLLISION.spinFactor * modeScale;
  a.spin = clamp(finite(a.spin, 0) + torqueA, -COLLISION.maxSpin, COLLISION.maxSpin);
  b.spin = clamp(finite(b.spin, 0) + torqueB, -COLLISION.maxSpin, COLLISION.maxSpin);

  const strength = clamp((-vn) / 24, 0.08, 1);
  if (onHit && strength >= 0.1) {
    onHit({ a, b, x: cx, z: cz, strength, isWall: false });
  }
  return true;
}

/**
 * Spatial-grid broad-phase + 3-circle narrow-phase car-to-car collision solver.
 * Accepts either an array of raw states (using default spec) or { state, spec } / states + opts.
 */
export function collide(statesOrEntries, opts = {}) {
  const mode = opts.mode || 'full';
  if (mode === 'off' || !statesOrEntries || statesOrEntries.length < 2) return;

  const modeScale = mode === 'light' ? COLLISION.lightScale : 1;
  const timeMs = finite(opts.timeMs, 0);
  const track = opts.track || null;
  const dt = finite(opts.dt, DT);
  const pairCooldowns = opts.pairCooldowns || null;
  const onHit = opts.onHit || null;
  const specs = opts.specs || null;
  const cellSize = COLLISION.broadPhaseCell;

  const getState = i => (statesOrEntries[i].state ? statesOrEntries[i].state : statesOrEntries[i]);
  const getSpec = i => {
    const item = statesOrEntries[i];
    if (item.spec) return item.spec;
    if (specs && specs[i]) return specs[i];
    return DEFAULT_SPEC;
  };

  for (let iter = 0; iter < COLLISION.solverIterations; iter++) {
    gridBuckets.clear();
    activeIndices.length = 0;

    for (let i = 0; i < statesOrEntries.length; i++) {
      const s = getState(i);
      if (s.ghostUntil && timeMs < s.ghostUntil) continue;
      activeIndices.push(i);
      const gx = Math.floor(s.x / cellSize);
      const gz = Math.floor(s.z / cellSize);
      const key = `${gx},${gz}`;
      let list = gridBuckets.get(key);
      if (!list) { list = []; gridBuckets.set(key, list); }
      list.push(i);
    }

    const touched = new Set();
    for (let k = 0; k < activeIndices.length; k++) {
      const i = activeIndices[k];
      const a = getState(i);
      const specA = getSpec(i);
      const gx = Math.floor(a.x / cellSize);
      const gz = Math.floor(a.z / cellSize);

      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const bucket = gridBuckets.get(`${gx + ox},${gz + oz}`);
          if (!bucket) continue;
          for (let m = 0; m < bucket.length; m++) {
            const j = bucket[m];
            if (j <= i) continue;
            const b = getState(j);
            if (resolvePair(a, b, specA, getSpec(j), modeScale, timeMs, pairCooldowns, iter === 0 ? onHit : null)) {
              touched.add(a);
              touched.add(b);
            }
          }
        }
      }
    }

    // Re-run wall constraint after separation so cars can never push each other outside WALL
    if (track && touched.size) {
      for (const s of touched) constrain(track, s, dt);
    }
    if (!touched.size) break;
  }
}

/** Returns active obstacle definitions for a track and mode ('off' | 'few' | 'many'). */
export function getActiveObstacles(track, mode = 'few') {
  if (!track?.obstacles || mode === 'off') return [];
  if (mode === 'many') return track.obstacles;
  return track.obstacles.filter(o => o.tier === 'few');
}

/**
 * Checks and applies obstacle effects to a car state. Shared between server and client prediction.
 * Returns the hit obstacle { obs, worldX, worldZ, blocked } or null.
 */
export function checkObstacles(track, s, spec, timeMs, mode = 'few', respawnMap = null) {
  if (!track?.obstacles || mode === 'off' || timeMs < 0) return null;
  if (s.ghostUntil && timeMs < s.ghostUntil) return null;

  const list = getActiveObstacles(track, mode);
  if (!list.length) return null;
  if (!s.obsCooldowns) s.obsCooldowns = new Map();

  const carRad = (spec?.width || 2.3) * 0.48;
  const resist = spec?.obstacleResist ?? 1.0;

  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (respawnMap) {
      const readyAt = respawnMap.get(o.id);
      if (readyAt && timeMs < readyAt) continue;
    }
    const invulnUntil = s.obsCooldowns.get(o.id) ?? -Infinity;
    if (timeMs < invulnUntil) continue;

    // Quick distance-along-lap reject before projecting world coordinates
    const carLapDist = ((s.idx * track.step) % track.length + track.length) % track.length;
    let dd = Math.abs(carLapDist - o.d);
    if (dd > track.length * 0.5) dd = track.length - dd;
    if (dd > 10) continue;

    const cfg = OBSTACLES.types[o.type];
    if (!cfg) continue;
    const hitR = cfg.radius + carRad;
    const dx = s.x - o.x, dz = s.z - o.z;
    if (dx * dx + dz * dz > hitR * hitR) continue;

    // Hit registered! Set 1s invulnerability window for this obstacle
    s.obsCooldowns.set(o.id, timeMs + OBSTACLES.invulnMs);

    if (s.shieldUntil && timeMs < s.shieldUntil) {
      s.shieldUntil = 0;
      if (cfg.respawnMs > 0 && respawnMap) respawnMap.set(o.id, timeMs + cfg.respawnMs);
      return { obs: o, x: o.x, z: o.z, blocked: true };
    }

    if (cfg.slow > 0 && s.v > 0) {
      const floor = Math.min(s.v, OBSTACLES.minSpeedAfterHit);
      const reduced = s.v * (1 - cfg.slow * resist);
      s.v = Math.max(floor, reduced);
      s.slowUntil = timeMs + 950;
    }
    if (cfg.spin > 0) {
      const dir = (dx * Math.cos(s.h) - dz * Math.sin(s.h)) >= 0 ? -1 : 1;
      s.spin = clamp(finite(s.spin, 0) + dir * cfg.spin * resist, -COLLISION.maxSpin, COLLISION.maxSpin);
    }
    if (cfg.iceMs > 0) {
      s.iceUntil = Math.max(finite(s.iceUntil, 0), timeMs + cfg.iceMs);
    }
    if (o.type === 'gift' && cfg.respawnMs > 0 && respawnMap) {
      respawnMap.set(o.id, timeMs + cfg.respawnMs);
    }
    return { obs: o, x: o.x, z: o.z, blocked: false };
  }
  return null;
}

/** Boost pads give a short speed burst (shared between server and client prediction). */
export function checkBoostPads(track, s, spec, timeMs) {
  if (!track?.boostPads || timeMs < 0) return null;
  if (!s.padCooldowns) s.padCooldowns = new Map();
  for (let i = 0; i < track.boostPads.length; i++) {
    const pad = track.boostPads[i];
    if (timeMs < (s.padCooldowns.get(pad.id) ?? -Infinity)) continue;
    const dx = s.x - pad.x, dz = s.z - pad.z;
    if (dx * dx + dz * dz <= 9.5) {
      s.padCooldowns.set(pad.id, timeMs + 1200);
      s.boostUntil = Math.max(finite(s.boostUntil, 0), timeMs + 1250);
      s.v = Math.min(spec.maxSpeed + 11, Math.max(s.v + 7, spec.maxSpeed * 0.9));
      return pad;
    }
  }
  return null;
}

/** Returns active power-up boxes for the track and mode ('off' | 'normal' | 'chaos'). */
export function getActivePowerBoxes(track, mode = 'normal') {
  if (!track?.powerBoxes || mode === 'off') return [];
  if (mode === 'chaos') return track.powerBoxes;
  return track.powerBoxes.filter(b => b.tier !== 'chaos');
}

/** Power box pickup check (5s respawn in Normal, 2.8s in Chaos). */
export function checkPowerBoxes(track, s, timeMs, respawnMap, mode = 'normal') {
  const list = getActivePowerBoxes(track, mode);
  if (!list.length || timeMs < 0) return null;
  const respawnMs = mode === 'chaos' ? POWERS.chaosBoxRespawnMs : POWERS.boxRespawnMs;
  const rSq = POWERS.boxRadius * POWERS.boxRadius;
  for (let i = 0; i < list.length; i++) {
    const box = list[i];
    if (respawnMap && timeMs < (respawnMap.get(box.id) ?? -Infinity)) continue;
    const dx = s.x - box.x, dz = s.z - box.z;
    if (dx * dx + dz * dz <= rSq) {
      if (respawnMap) respawnMap.set(box.id, timeMs + respawnMs);
      return box;
    }
  }
  return null;
}
export const checkItemBoxes = checkPowerBoxes;

/** Candy coin pickup check for combo speed bonus (shared between server & client). */
export function checkCoins(track, s, timeMs, respawnMap) {
  if (!track?.coins?.length || timeMs < 0) return null;
  const rSq = POWERS.coinMagnetRadius * POWERS.coinMagnetRadius;
  for (let i = 0; i < track.coins.length; i++) {
    const coin = track.coins[i];
    if (respawnMap && timeMs < (respawnMap.get(coin.id) ?? -Infinity)) continue;
    const dx = s.x - coin.x, dz = s.z - coin.z;
    if (dx * dx + dz * dz <= rSq) {
      if (respawnMap) respawnMap.set(coin.id, timeMs + POWERS.coinRespawnMs);
      s.coinCount = Math.min(POWERS.coinTarget, (s.coinCount || 0) + 1);
      return coin;
    }
  }
  return null;
}

/** Clears active power status effects (used on disconnect or track reset). */
export function clearPowerStatuses(s) {
  if (!s) return;
  s.freezeUntil = 0;
  s.stunUntil = 0;
  s.blindUntil = 0;
  s.slowUntil = 0;
  s.shieldUntil = 0;
  s.slowFactor = 1;
}

/**
 * Applies a power attack hit to a target car state.
 * Respects Santa's Shield, stun invulnerability window, min speed floor, and Monster Sled resistance.
 */
export function applyPowerHit(targetState, kind, timeMs, { spec = null, mode = 'normal', bypassInvuln = false } = {}) {
  if (!targetState) return { hit: false, blocked: false, invuln: false };

  // Shield absorbs one attack hit cleanly (unless bypassed, never bypassed for attacks)
  if (targetState.shieldUntil && timeMs < targetState.shieldUntil) {
    targetState.shieldUntil = 0;
    targetState.hitInvulnUntil = Math.max(finite(targetState.hitInvulnUntil, 0), timeMs + 250);
    return { hit: false, blocked: true, invuln: false };
  }

  // Prevent endless chain-stuns on an already-stunned car
  if (!bypassInvuln && targetState.hitInvulnUntil && timeMs < targetState.hitInvulnUntil) {
    return { hit: false, blocked: false, invuln: true };
  }

  const chaosDur = mode === 'chaos' ? POWERS.chaosScale.durationMul : 1;
  const chaosStr = mode === 'chaos' ? POWERS.chaosScale.strengthMul : 1;
  const resist = spec?.obstacleResist ?? 1.0;

  if (kind === 'bells') {
    const dur = Math.round(POWERS.effects.bells.durationMs * chaosDur);
    targetState.blindUntil = Math.max(finite(targetState.blindUntil, 0), timeMs + dur);
    targetState.hitInvulnUntil = Math.max(finite(targetState.hitInvulnUntil, 0), timeMs + 600);
    return { hit: true, blocked: false, invuln: false };
  }

  let slowRatio = 0.25;
  let durMs = 1000;
  let spin = 0;

  if (kind === 'rocket') {
    slowRatio = POWERS.effects.rocket.slowRatio;
    durMs = POWERS.effects.rocket.durationMs;
    spin = POWERS.effects.rocket.spin;
    targetState.stunUntil = Math.max(finite(targetState.stunUntil, 0), timeMs + Math.round(durMs * chaosDur));
  } else if (kind === 'snowflake') {
    slowRatio = POWERS.effects.snowflake.slowRatio;
    durMs = POWERS.effects.snowflake.durationMs;
    spin = 0.24;
    targetState.freezeUntil = Math.max(finite(targetState.freezeUntil, 0), timeMs + Math.round(durMs * chaosDur));
    targetState.iceUntil = Math.max(finite(targetState.iceUntil, 0), timeMs + Math.round(durMs * chaosDur));
  } else if (kind === 'snowballs' || kind === 'snowball') {
    slowRatio = POWERS.effects.snowballs.slowRatio;
    durMs = POWERS.effects.snowballs.durationMs;
    spin = POWERS.effects.snowballs.spin;
    targetState.slowUntil = Math.max(finite(targetState.slowUntil, 0), timeMs + Math.round(durMs * chaosDur));
  } else if (kind === 'cocoa') {
    slowRatio = 0.18;
    durMs = POWERS.effects.cocoa.durationMs;
    spin = POWERS.effects.cocoa.spin;
    targetState.stunUntil = Math.max(finite(targetState.stunUntil, 0), timeMs + Math.round(durMs * chaosDur));
    targetState.iceUntil = Math.max(finite(targetState.iceUntil, 0), timeMs + Math.round(durMs * chaosDur));
  } else if (kind === 'bomb') {
    slowRatio = POWERS.effects.bomb.slowRatio;
    durMs = POWERS.effects.bomb.durationMs;
    spin = 0.72;
    targetState.stunUntil = Math.max(finite(targetState.stunUntil, 0), timeMs + Math.round(durMs * chaosDur));
    targetState.vl = clamp(finite(targetState.vl, 0) + (Math.random() > 0.5 ? 1 : -1) * POWERS.effects.bomb.launchLateral, -14, 14);
  } else if (kind === 'blizzard') {
    slowRatio = POWERS.effects.blizzard.slowRatio;
    durMs = POWERS.effects.blizzard.durationMs;
    spin = 0.35;
    targetState.freezeUntil = Math.max(finite(targetState.freezeUntil, 0), timeMs + Math.round(durMs * chaosDur));
    targetState.iceUntil = Math.max(finite(targetState.iceUntil, 0), timeMs + Math.round(durMs * chaosDur));
  }

  const effSlow = clamp(slowRatio * chaosStr * resist, 0, 0.65);
  if (targetState.v > 0 && effSlow > 0) {
    const floor = Math.min(targetState.v, POWERS.minSpeedAfterHit);
    targetState.v = Math.max(floor, targetState.v * (1 - effSlow));
  }
  targetState.slowFactor = Math.min(finite(targetState.slowFactor, 1), clamp(1 - effSlow * 0.65, 0.52, 0.92));
  targetState.slowUntil = Math.max(finite(targetState.slowUntil, 0), timeMs + Math.round(durMs * chaosDur));
  if (spin > 0) {
    const dir = targetState.spin >= 0 ? 1 : -1;
    targetState.spin = clamp(finite(targetState.spin, 0) + dir * spin * resist, -COLLISION.maxSpin, COLLISION.maxSpin);
  }
  targetState.hitInvulnUntil = Math.max(finite(targetState.hitInvulnUntil, 0), timeMs + POWERS.invulnMs);
  return { hit: true, blocked: false, invuln: false };
}

export const applyItemHit = applyPowerHit;

/**
 * Safely swaps two cars' world positions and progress for Magic Teleport.
 * Checks wall bounds and nearby cars to guarantee no spawn inside walls or cars.
 */
export function safeTeleportSwap(track, aState, bState, allStates = [], timeMs = 0) {
  if (!track || !aState || !bState) return false;
  const snapA = { x: aState.x, z: aState.z, h: aState.h, idx: aState.idx, progress: aState.progress, along: aState.along };
  const snapB = { x: bState.x, z: bState.z, h: bState.h, idx: bState.idx, progress: bState.progress, along: bState.along };

  const placeFree = (s, target, otherId) => {
    const p = track.pts[nearestGlobal(track, target.x, target.z)] || track.pts[0];
    let x = target.x, z = target.z;
    const baseLat = (x - p.x) * p.nx + (z - p.z) * p.nz;
    const maxSafeLat = Math.max(1, track.wall - 2.0);
    const tryOffsets = [0, 2.8, -2.8, 5.4, -5.4];
    for (let k = 0; k < tryOffsets.length; k++) {
      const lat = clamp(baseLat + tryOffsets[k], -maxSafeLat, maxSafeLat);
      const tx = p.x + p.nx * lat;
      const tz = p.z + p.nz * lat;
      let clear = true;
      for (let i = 0; i < allStates.length; i++) {
        const o = allStates[i];
        if (!o || o === s || o.id === otherId) continue;
        if ((o.x - tx) ** 2 + (o.z - tz) ** 2 < POWERS.effects.teleport.safeClearance ** 2) {
          clear = false;
          break;
        }
      }
      if (clear) { x = tx; z = tz; break; }
    }
    s.x = x;
    s.z = z;
    s.h = p.heading;
    s.idx = nearestGlobal(track, x, z);
    const cp = track.pts[s.idx];
    s.along = (x - cp.x) * cp.tx + (z - cp.z) * cp.tz;
    s.progress = target.progress;
    s.vl = 0;
    s.spin = 0;
    s.ghostUntil = Math.max(finite(s.ghostUntil, 0), timeMs + 900);
    constrain(track, s, DT);
  };

  placeFree(aState, snapB, bState.id);
  placeFree(bState, snapA, aState.id);
  return true;
}
