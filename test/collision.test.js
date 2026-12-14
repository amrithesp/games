// Pure shared collision physics tests (no network):
// head-on, rear-end, side-swipe, corner hits, mass ratio, stacked 18-car grid,
// wall angles (90, 45, 10 deg), determinism, and 18-car corner pile-up stress benchmark.
import assert from 'node:assert/strict';
import { getTrack, pointAt } from '../shared/track.js';
import { CARS } from '../shared/cars.js';
import { COLLISION, createState, stepCar, constrain, collide, DT } from '../shared/physics.js';

const ok = label => console.log('  PASS', label);
const track = getTrack('village');

function minCircleDistance(a, specA, b, specB) {
  const ra = (specA.width || 2.3) * 0.5;
  const oa = Math.max(0.2, (specA.length || 4.2) * 0.5 - ra);
  const rb = (specB.width || 2.3) * 0.5;
  const ob = Math.max(0.2, (specB.length || 4.2) * 0.5 - rb);
  const fax = Math.sin(a.h), faz = Math.cos(a.h);
  const fbx = Math.sin(b.h), fbz = Math.cos(b.h);
  let minD = Infinity;
  for (let ia = -1; ia <= 1; ia++) {
    for (let ib = -1; ib <= 1; ib++) {
      const dx = (b.x + fbx * ob * ib) - (a.x + fax * oa * ia);
      const dz = (b.z + fbz * ob * ib) - (a.z + faz * oa * ia);
      minD = Math.min(minD, Math.hypot(dx, dz) - (ra + rb));
    }
  }
  return minD;
}

function lateralFromTrack(s) {
  const p = track.pts[s.idx];
  return Math.abs((s.x - p.x) * p.nx + (s.z - p.z) * p.nz);
}

console.log('Running collision physics tests...');

// 1. Head-on collision
{
  const p0 = pointAt(track, 20, 0);
  const a = { ...createState(track, 0, 'a'), x: p0.x, z: p0.z, h: p0.heading, v: 25 };
  const p1 = pointAt(track, 23.2, 0);
  const b = { ...createState(track, 1, 'b'), x: p1.x, z: p1.z, h: p1.heading + Math.PI, v: 25 };
  const entries = [{ state: a, spec: CARS.sleigh }, { state: b, spec: CARS.sleigh }];
  const cooldowns = new Map();
  for (let t = 0; t < 10; t++) collide(entries, { track, dt: DT, timeMs: t * 16.6, pairCooldowns: cooldowns });
  assert.ok(minCircleDistance(a, CARS.sleigh, b, CARS.sleigh) >= -0.05, 'head-on separated');
  assert.ok(Math.abs(a.v - 25) <= COLLISION.maxSpeedDelta + 5 && a.v < 20);
  assert.ok([a.x, a.z, a.v, a.vl, a.spin, b.x, b.z, b.v, b.vl, b.spin].every(Number.isFinite));
  ok('head-on hit separates, bounces, and stays finite');
}

// 2. Rear-end collision: rear car slows, front car gets pushed forward
{
  const p0 = pointAt(track, 20, 0);
  const rear = { ...createState(track, 0, 'r'), x: p0.x, z: p0.z, h: p0.heading, v: 42 };
  const p1 = pointAt(track, 23.0, 0);
  const front = { ...createState(track, 1, 'f'), x: p1.x, z: p1.z, h: p1.heading, v: 18 };
  const vRear0 = rear.v, vFront0 = front.v;
  collide([{ state: rear, spec: CARS.sleigh }, { state: front, spec: CARS.sleigh }], { track, dt: DT, timeMs: 100 });
  assert.ok(rear.v < vRear0, 'rear car slowed');
  assert.ok(front.v > vFront0, 'front car pushed forward');
  assert.ok(Math.abs(rear.v - vRear0) <= COLLISION.maxSpeedDelta + 0.01);
  assert.ok(Math.abs(front.v - vFront0) <= COLLISION.maxSpeedDelta + 0.01);
  ok('rear-end hit pushes front car forward and slows rear car within cap');
}

// 3. Side swipe & corner hit: off-centre corner hit induces yaw spin, side-swipe stays clean
{
  const p0 = pointAt(track, 30, 0);
  const p1 = pointAt(track, 32.0, 1.4); // offset on corner
  const a = { ...createState(track, 0, 'a'), x: p0.x, z: p0.z, h: p0.heading, v: 36 };
  const b = { ...createState(track, 1, 'b'), x: p1.x, z: p1.z, h: p1.heading - 0.35, v: 26 };
  collide([{ state: a, spec: CARS.sleigh }, { state: b, spec: CARS.sleigh }], { track, dt: DT, timeMs: 100 });
  assert.ok(Math.abs(a.spin) > 0.01 || Math.abs(b.spin) > 0.01, 'corner hit induces spin');
  assert.ok(Math.abs(a.spin) <= COLLISION.maxSpin && Math.abs(b.spin) <= COLLISION.maxSpin);
  ok('corner hit produces clamped yaw spin');

  // Parallel side swipe
  const s0 = pointAt(track, 40, -0.8);
  const s1 = pointAt(track, 40, 0.8);
  const c1 = { ...createState(track, 0, 'c1'), x: s0.x, z: s0.z, h: s0.heading, v: 35, vl: 4 };
  const c2 = { ...createState(track, 1, 'c2'), x: s1.x, z: s1.z, h: s1.heading, v: 35, vl: -4 };
  collide([{ state: c1, spec: CARS.sleigh }, { state: c2, spec: CARS.sleigh }], { track, dt: DT, timeMs: 100 });
  assert.ok(minCircleDistance(c1, CARS.sleigh, c2, CARS.sleigh) >= -0.2);
  ok('side-swipe separates cleanly');
}

// 4. Heavy vs light car (Blizzard 4x4 vs Elf Sprint)
{
  const p0 = pointAt(track, 20, 0);
  const p1 = pointAt(track, 23.0, 0);
  const heavy = { ...createState(track, 0, 'h'), x: p0.x, z: p0.z, h: p0.heading, v: 30 };
  const light = { ...createState(track, 1, 'l'), x: p1.x, z: p1.z, h: p1.heading + Math.PI, v: 30 };
  collide([{ state: heavy, spec: CARS.blizzard }, { state: light, spec: CARS.elf }], { track, dt: DT, timeMs: 100 });
  const lossHeavy = 30 - heavy.v;
  const lossLight = 30 - light.v;
  assert.ok(lossHeavy < lossLight, `Expected heavy loss (${lossHeavy.toFixed(2)}) < light loss (${lossLight.toFixed(2)})`);
  ok('heavy Blizzard 4x4 loses less speed than light Elf Sprint');
}

// 5. 18 cars stacked overlapping on the grid resolve with no explosion and stay inside WALL
{
  const p0 = pointAt(track, 10, 0);
  const stacked = Array.from({ length: 18 }, (_, i) => ({
    state: {
      ...createState(track, i, `s${i}`),
      x: p0.x + (i % 3 - 1) * 1.4,
      z: p0.z + Math.floor(i / 3) * 2.2,
      h: p0.heading,
      v: 15
    },
    spec: Object.values(CARS)[i % 4]
  }));
  const cd = new Map();
  for (let tick = 0; tick < 30; tick++) {
    for (const e of stacked) stepCar(track, e.state, { t: 0.4, s: 0 }, e.spec, DT);
    collide(stacked, { track, dt: DT, timeMs: tick * 16.67, pairCooldowns: cd });
  }
  for (const e of stacked) {
    assert.ok([e.state.x, e.state.z, e.state.v, e.state.vl, e.state.h].every(Number.isFinite));
    assert.ok(lateralFromTrack(e.state) <= track.wall + 0.01, 'stacked car escaped wall');
    assert.ok(Math.abs(e.state.v) <= e.spec.maxSpeed + 0.01, 'speed exploded');
  }
  ok('18 stacked cars resolve smoothly without explosion or leaving WALL');
}

// 6. Wall hits at 90, 45, and 10 degrees at max speed stay inside WALL
{
  const results = {};
  const idx = Math.floor(50 / track.step) % track.count;
  const pt = track.pts[idx];
  for (const deg of [90, 45, 10]) {
    const rad = (deg * Math.PI) / 180;
    const p = pointAt(track, 50, track.wall - 0.3);
    const car = {
      ...createState(track, 0, `w${deg}`),
      x: p.x,
      z: p.z,
      idx,
      // point outward into left wall (+nx, +nz) at angle `deg` from wall tangent
      h: Math.atan2(pt.tx * Math.cos(rad) + pt.nx * Math.sin(rad), pt.tz * Math.cos(rad) + pt.nz * Math.sin(rad)),
      v: 50
    };
    for (let tick = 0; tick < 6; tick++) {
      stepCar(track, car, { t: 1, s: 0 }, CARS.comet, DT);
      assert.ok(lateralFromTrack(car) <= track.wall + 0.01, `escaped wall at ${deg} deg`);
      assert.ok(Number.isFinite(car.v) && Number.isFinite(car.x));
    }
    results[deg] = car.v;
  }
  assert.ok(results[90] < results[10], `90 deg hit (${results[90].toFixed(1)}) should lose more speed than 10 deg (${results[10].toFixed(1)})`);
  ok(`max-speed wall impacts at 90 (${results[90].toFixed(1)}), 45 (${results[45].toFixed(1)}), and 10 (${results[10].toFixed(1)}) deg stay inside WALL`);
}

// 7. Determinism with collisions
{
  const runSim = () => {
    const entries = Array.from({ length: 6 }, (_, i) => ({
      state: { ...createState(track, i, `d${i}`), v: 24 + (i % 3) * 4 },
      spec: Object.values(CARS)[i % 4]
    }));
    const cd = new Map();
    for (let tick = 0; tick < 240; tick++) {
      entries.forEach((e, idx) => stepCar(track, e.state, { t: 1, s: Math.sin(tick * 0.05 + idx) * 0.5 }, e.spec, DT));
      collide(entries, { track, dt: DT, timeMs: tick * 16.67, pairCooldowns: cd });
    }
    return entries.map(e => ({ x: e.state.x, z: e.state.z, h: e.state.h, v: e.state.v, vl: e.state.vl, p: e.state.progress }));
  };
  assert.deepEqual(runSim(), runSim());
  ok('collision physics is bit-for-bit deterministic');
}

// 8. Stress scenario: all 18 cars forced into the same corner for 10 seconds (600 ticks)
{
  const corner = pointAt(track, 180, 0);
  const stress = Array.from({ length: 18 }, (_, i) => ({
    state: {
      ...createState(track, i, `st${i}`),
      x: corner.x + ((i % 6) - 2.5) * 3.2,
      z: corner.z + (Math.floor(i / 6) - 1) * 4.5,
      h: corner.heading,
      v: 32,
      idx: Math.floor(180 / track.step) % track.count,
      progress: 180
    },
    spec: Object.values(CARS)[i % 4]
  }));
  const cd = new Map();
  const t0 = performance.now();
  for (let tick = 0; tick < 600; tick++) {
    for (let i = 0; i < stress.length; i++) {
      const e = stress[i];
      // Steer all cars toward the same corner apex
      const aim = pointAt(track, 210, 0);
      const want = Math.atan2(aim.x - e.state.x, aim.z - e.state.z);
      const diff = Math.atan2(Math.sin(want - e.state.h), Math.cos(want - e.state.h));
      stepCar(track, e.state, { t: 1, s: Math.max(-1, Math.min(1, diff * 2)) }, e.spec, DT);
    }
    collide(stress, { track, dt: DT, timeMs: tick * (1000 / 60), pairCooldowns: cd });
    for (const e of stress) {
      assert.ok([e.state.x, e.state.z, e.state.v, e.state.vl, e.state.h, e.state.progress].every(Number.isFinite));
      assert.ok(lateralFromTrack(e.state) <= track.wall + 0.02, 'car tunnelled past WALL in corner pile-up');
    }
  }
  const avgTickMs = (performance.now() - t0) / 600;
  console.log(`       18-car 10s corner stress: avg tick = ${avgTickMs.toFixed(3)} ms`);
  assert.ok(avgTickMs < 4.0, `Average tick time ${avgTickMs.toFixed(3)}ms exceeded 4ms budget`);
  ok('18-car 10s corner pile-up stress passed (< 4 ms/tick, zero tunnelling)');
}

console.log('\nAll collision physics tests passed.');
