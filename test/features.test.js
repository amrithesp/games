// Unit tests for obstacles, 8-car stats, items, boost pads, drift boost, podium data,
// and a 150 ms latency + 3% packet loss multiplayer network test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { CARS } from '../shared/cars.js';
import { getTrack, pointAt } from '../shared/track.js';
import {
  OBSTACLES, createState, stepCar, checkObstacles, checkBoostPads, applyItemHit, DT
} from '../shared/physics.js';
import { buildPodiumData } from '../shared/podiumData.js';
import { decodeSnapshot } from '../shared/snapshotCodec.js';

const ok = label => console.log('  PASS', label);
const track = getTrack('village');

console.log('Running feature & network tests...');

// 1. All 8 vehicles & balanced stats
{
  const keys = Object.keys(CARS);
  assert.equal(keys.length, 8);
  for (const k of keys) {
    const c = CARS[k];
    assert.ok(c.name && c.blurb && c.maxSpeed > 0 && c.accel > 0 && c.turn > 0 && c.mass > 0 && c.length > 0 && c.width > 0);
  }
  assert.ok(CARS.rocket.maxSpeed > CARS.gingerbread.maxSpeed);
  assert.ok(CARS.gingerbread.accel > CARS.rocket.accel);
  assert.equal(CARS.snowmobile.snowGrip, 1.0);
  assert.ok(CARS.monster.mass > CARS.elf.mass && CARS.monster.obstacleResist < 1);
  ok('all 8 cars have valid, balanced stats');
}

// 2. Obstacle slowdown, invulnerability, gift respawn, floor, and Monster Sled resistance
{
  const snowObs = track.obstacles.find(o => o.type === 'snowpile');
  const giftObs = track.obstacles.find(o => o.type === 'gift');
  const iceObs = track.obstacles.find(o => o.type === 'ice');
  assert.ok(snowObs && giftObs && iceObs);

  const s = { ...createState(track, 0, 'test'), x: snowObs.x, z: snowObs.z, v: 40, idx: Math.floor(snowObs.d / track.step) };
  const hit1 = checkObstacles(track, s, CARS.sleigh, 5000, 'many');
  assert.equal(hit1?.obs.id, snowObs.id);
  const vAfter = s.v;
  assert.ok(vAfter >= OBSTACLES.minSpeedAfterHit && vAfter < 30, `expected slowdown, got ${vAfter}`);

  // Second check inside 1s invuln window must NOT hit again
  assert.equal(checkObstacles(track, s, CARS.sleigh, 5500, 'many'), null);
  // After 1s invuln expires, hitting again works and never drops below floor or reverses
  s.v = 10;
  assert.ok(checkObstacles(track, s, CARS.sleigh, 6200, 'many'));
  assert.ok(s.v >= OBSTACLES.minSpeedAfterHit && s.v > 0);

  // Monster Sled resists obstacle slowdown
  const m = { ...createState(track, 1, 'mon'), x: snowObs.x, z: snowObs.z, v: 40, idx: Math.floor(snowObs.d / track.step) };
  checkObstacles(track, m, CARS.monster, 5000, 'many');
  assert.ok(m.v > vAfter, `Monster Sled (${m.v}) should retain more speed than Sleigh (${vAfter})`);

  // Gift respawns after 10s
  const respawnMap = new Map();
  const gState = { ...createState(track, 2, 'g'), x: giftObs.x, z: giftObs.z, v: 35, idx: Math.floor(giftObs.d / track.step) };
  assert.ok(checkObstacles(track, gState, CARS.sleigh, 5000, 'many', respawnMap));
  const gState2 = { ...createState(track, 3, 'g2'), x: giftObs.x, z: giftObs.z, v: 35, idx: Math.floor(giftObs.d / track.step) };
  assert.equal(checkObstacles(track, gState2, CARS.sleigh, 9000, 'many', respawnMap), null);
  assert.ok(checkObstacles(track, gState2, CARS.sleigh, 15100, 'many', respawnMap));

  // Ice patch triggers 1.5s low-grip timer
  const iState = { ...createState(track, 4, 'ice'), x: iceObs.x, z: iceObs.z, v: 35, idx: Math.floor(iceObs.d / track.step) };
  checkObstacles(track, iState, CARS.sleigh, 5000, 'many');
  assert.ok(iState.iceUntil >= 6400);
  ok('obstacle slowdown, floor, 1s invulnerability, gift 10s respawn, and Monster Sled resist');
}

// 3. Item effects (Rocket, Snowball, Santa's Shield) + Boost Pads + Drift Boost
{
  const target = { ...createState(track, 0, 't'), v: 40, shieldUntil: 5000 };
  const blocked = applyItemHit(target, 'rocket', 3000);
  assert.equal(blocked.blocked, true);
  assert.equal(target.v, 40);

  const unblocked = applyItemHit(target, 'rocket', 3400);
  assert.equal(unblocked.blocked, false);
  assert.ok(target.v < 30 && target.v >= OBSTACLES.minSpeedAfterHit);

  // Boost pad
  const pad = track.boostPads[0];
  const bpCar = { ...createState(track, 1, 'bp'), x: pad.x, z: pad.z, v: 25, idx: Math.floor(pad.d / track.step) };
  assert.ok(checkBoostPads(track, bpCar, CARS.sleigh, 3000));
  assert.ok(bpCar.boostUntil > 3000 && bpCar.v > 30);

  // Drift boost charge & release
  const drCar = { ...createState(track, 2, 'dr'), v: 34 };
  for (let i = 0; i < 60; i++) stepCar(track, drCar, { t: 1, s: 1 }, CARS.sleigh, DT, 4000 + i * 16.6);
  assert.ok(drCar.driftCharge >= 0.75, `expected driftCharge >= 0.75, got ${drCar.driftCharge}`);
  for (let i = 0; i < 20; i++) stepCar(track, drCar, { t: 1, s: 0 }, CARS.sleigh, DT, 5000 + i * 16.6);
  assert.ok(drCar.boostUntil > 5000);
  ok('item effects, Santa Shield, boost pads, and drift boost verified');
}

// 4. Podium data helper
{
  const results = [
    { id: 'a', name: 'Alice', car: 'rocket', color: '#d7263d', position: 1, totalMs: 38000, bestLapMs: 38000 },
    { id: 'b', name: 'Bob', car: 'monster', color: '#1b8a5a', position: 2, totalMs: 39100, bestLapMs: 39100 },
    { id: 'c', name: 'Carol', car: 'elf', color: '#2667ff', position: 3, totalMs: 40200, bestLapMs: 40200 },
    { id: 'd', name: 'Dave', car: 'sleigh', color: '#f4b400', position: 4, totalMs: 41500, bestLapMs: 41500 },
    { id: 'e', name: 'Eve', car: 'comet', color: '#8e44ad', position: 5, totalMs: null, bestLapMs: null }
  ];
  const pd = buildPodiumData(results, 'd');
  assert.equal(pd.top3.length, 3);
  assert.deepEqual(pd.prizeOrder, [3, 2, 1]);
  assert.equal(pd.winnerName, 'Alice');
  assert.equal(pd.myLabel, 'Your position: 4th 🎁');
  assert.equal(buildPodiumData(results, 'e').myLabel, 'Your position: DNF');
  ok('podium ceremony data derives top 3, prize order, ordinal, and DNF');
}

// 5. Network resilience test: 150 ms RTT latency (75 ms each way) + 3% packet loss
{
  const PORT = 3997;
  const data = mkdtempSync(join(tmpdir(), 'cgp-net-'));
  const server = spawn(process.execPath, ['server/server.js'], {
    env: { ...process.env, PORT, DATA_DIR: data },
    stdio: 'pipe'
  });
  await new Promise(r => server.stdout.once('data', r));

  const clients = [];
  const connect = () => new Promise(r => {
    const s = io(`http://localhost:${PORT}`, { transports: ['websocket'] });
    clients.push(s);
    s.on('connect', () => r(s));
  });
  const ask = (s, event, d = null) => new Promise(r => s.emit(event, d, r));

  try {
    const host = await connect();
    const r = await ask(host, 'createRoom', { name: 'LagHost', car: 'sleigh' });
    const code = r.room.code;
    await ask(host, 'addBots'); // fills to minimum 6 racers (1 human + 5 bots)
    assert.ok((await ask(host, 'update', { laps: 1, map: 'village', obstacles: 'few' })).success);

    let gridIds = [];
    host.on('raceStarting', d => {
      if (Array.isArray(d?.grid)) gridIds = d.grid;
    });
    const resultsP = new Promise(res => host.once('results', res));
    assert.ok((await ask(host, 'startRace')).success);

    let seq = 0;
    host.on('snapshot', raw => {
      const snap = (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) ? decodeSnapshot(raw, gridIds) : raw;
      if (!snap) return;
      // Simulate 75ms downstream delay + 3% packet drop
      if (Math.random() < 0.03) return;
      setTimeout(() => {
        const c = snap.cars.find(row => row[0] === r.playerId);
        if (!c) return;
        const [, x, z, h, v, , progress] = c;
        const aim = pointAt(track, progress + 12 + Math.max(0, v) * 0.34, 0);
        const want = Math.atan2(aim.x - x, aim.z - z);
        const steer = Math.max(-1, Math.min(1, Math.atan2(Math.sin(want - h), Math.cos(want - h)) * 2.9));
        // Simulate 75ms upstream delay + 3% packet drop
        for (let k = 0; k < 3; k++) {
          if (Math.random() < 0.03) continue;
          const sq = ++seq;
          setTimeout(() => host.emit('input', [sq, v < 42 ? 1 : 0, steer]), 75);
        }
      }, 75);
    });

    const final = await resultsP;
    assert.equal(final.length, 6);
    assert.equal(final.filter(x => x.totalMs !== null).length, 6);
    assert.ok(final.every((x, i) => !i || x.totalMs >= final[i - 1].totalMs));
    ok('150 ms latency + 3% packet loss race finished 6/6 cleanly with valid rankings');
  } finally {
    clients.forEach(c => c.disconnect());
    server.kill();
    await new Promise(r => server.once('close', r));
    try { rmSync(data, { recursive: true, force: true }); } catch {}
  }
}

console.log('\nAll feature & network tests passed.');
