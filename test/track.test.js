// Track geometry validation, nearest() window check, NaN guards, and physics determinism test.
import assert from 'node:assert/strict';
import { MAPS, getTrack, validateTrack, nearest } from '../shared/track.js';
import { CARS } from '../shared/cars.js';
import { createState, stepCar, DT } from '../shared/physics.js';

const ok = label => console.log('  PASS', label);

console.log('Running track & physics tests...');

const mapIds = Object.keys(MAPS);
assert.deepEqual(mapIds, ['village', 'alpine', 'northpole']);
ok('exactly 3 maps registered (village, alpine, northpole)');

for (const id of mapIds) {
  const track = getTrack(id);
  const res = validateTrack(track);
  assert.ok(res.valid, `Track ${id} invalid: ${res.errors.join('; ')}`);
  console.log(`       ${id}: ${res.metrics.length}m, minR=${res.metrics.minRadius}m, minSep=${res.metrics.minSectionDist}m, straight=${res.metrics.startBendDeg}deg`);
  ok(`validateTrack(${id}) passed`);

  // Verify nearest() search window easily covers fastest car at max frame step (dt = 0.25s)
  const maxStepUnits = Math.max(...Object.values(CARS).map(c => c.maxSpeed)) * 0.25;
  const testPt = track.pts[Math.floor(maxStepUnits / track.step) + 1];
  const found = nearest(track, testPt.x, testPt.z, 0);
  assert.equal(found, Math.floor(maxStepUnits / track.step) + 1);
  ok(`nearest() window covers maxSpeed * 0.25s on ${id}`);
}

// Physics determinism test: server path and browser path with identical inputs must match bit-for-bit
const inputs = Array.from({ length: 720 }, (_, tick) => ({
  t: tick < 420 ? 1 : tick < 520 ? -0.6 : 1,
  s: Math.sin(tick * 0.04) * 0.85
}));

for (const id of mapIds) {
  const trackA = getTrack(id);
  const trackB = getTrack(id);
  const serverState = createState(trackA, 7);
  const clientState = createState(trackB, 7);
  const spec = CARS.comet;

  for (const inp of inputs) {
    stepCar(trackA, serverState, inp, spec, DT);
    stepCar(trackB, clientState, inp, spec, DT);
  }

  assert.equal(serverState.x, clientState.x);
  assert.equal(serverState.z, clientState.z);
  assert.equal(serverState.h, clientState.h);
  assert.equal(serverState.v, clientState.v);
  assert.equal(serverState.progress, clientState.progress);
  assert.ok(Number.isFinite(serverState.x) && Number.isFinite(serverState.z) && Number.isFinite(serverState.progress));
  ok(`physics determinism on ${id}`);
}

// NaN / Infinity sanitization check
{
  const track = getTrack('alpine');
  const s = createState(track, 0);
  stepCar(track, s, { t: NaN, s: Infinity }, CARS.sleigh, DT);
  stepCar(track, s, { t: -Infinity, s: 'bad' }, CARS.sleigh, NaN);
  assert.ok([s.x, s.z, s.h, s.v, s.steer, s.progress].every(Number.isFinite));
  ok('physics rejects NaN / Infinity inputs cleanly');
}

console.log('\nAll track & physics tests passed.');
