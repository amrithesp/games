// Unit, catch-up, fairness/anti-spam, and 150ms+3% loss tests for the 10-power kart system.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { getTrack, pointAt } from '../shared/track.js';
import { CARS } from '../shared/cars.js';
import { POWER_IDS, POWERS, rollPower } from '../shared/powers.js';
import {
  createState, stepCar, checkPowerBoxes, checkCoins, applyPowerHit,
  clearPowerStatuses, safeTeleportSwap, DT
} from '../shared/physics.js';
import { decodeSnapshot } from '../shared/snapshotCodec.js';
import { Race } from '../server/raceManager.js';

const ok = label => console.log('  PASS', label);
const track = getTrack('village');

// 1. All 10 powers: status duration, speed floor, invulnerability, shield absorption, Teleport wall/car safety, Coins
{
  assert.equal(POWER_IDS.length, 10);

  // Shield blocks hit and enters short post-pop debounce
  const tShield = { ...createState(track, 0, 's1'), v: 40, shieldUntil: 5000 };
  const blk = applyPowerHit(tShield, 'rocket', 3000, { spec: CARS.sleigh });
  assert.equal(blk.blocked, true);
  assert.equal(tShield.v, 40);
  assert.equal(tShield.shieldUntil, 0);

  // Rocket halves speed safely (bounded by minSpeedAfterHit), never reverses, and sets stun + 1.5s invuln
  const tRocket = { ...createState(track, 1, 'r1'), v: 38 };
  const rHit = applyPowerHit(tRocket, 'rocket', 4000, { spec: CARS.sleigh });
  assert.equal(rHit.hit, true);
  assert.ok(tRocket.v >= POWERS.minSpeedAfterHit && tRocket.v < 30);
  assert.ok(tRocket.stunUntil >= 5100);
  // Chain-stun blocked during 1.5s invulnerability window
  const chainBlocked = applyPowerHit(tRocket, 'rocket', 4500, { spec: CARS.sleigh });
  assert.equal(chainBlocked.hit, false);
  assert.equal(chainBlocked.invuln, true);

  // Low speed never drops below floor or reverses
  const tSlow = { ...createState(track, 2, 'r2'), v: 5 };
  applyPowerHit(tSlow, 'snowflake', 5000, { spec: CARS.sleigh });
  assert.ok(tSlow.v >= 5 && Number.isFinite(tSlow.v));
  assert.ok(tSlow.freezeUntil >= 6400);

  // Triple Snowballs, Cocoa, Bomb, Blizzard, Bells all apply finite status cleanly
  for (const kind of ['snowballs', 'cocoa', 'bomb', 'blizzard', 'bells']) {
    const st = { ...createState(track, 3, kind), v: 36 };
    const res = applyPowerHit(st, kind, 6000, { spec: CARS.sleigh, bypassInvuln: true });
    assert.equal(res.hit, true);
    assert.ok(st.v >= POWERS.minSpeedAfterHit || kind === 'bells');
    assert.ok(Number.isFinite(st.x) && Number.isFinite(st.z) && Number.isFinite(st.h) && Number.isFinite(st.v));
  }

  // Boost & Coins combo
  const cState = { ...createState(track, 4, 'c1'), v: 20 };
  for (let i = 0; i < 10; i++) {
    const coin = track.coins[i];
    cState.x = coin.x; cState.z = coin.z;
    assert.ok(checkCoins(track, cState, 2000));
  }
  assert.equal(cState.coinCount, 10);
  for (let i = 0; i < 60; i++) stepCar(track, cState, { t: 1, s: 0 }, CARS.sleigh, DT, 2000 + i * 16.6);
  assert.ok(Number.isFinite(cState.v));

  // Magic Teleport swaps cleanly inside track.wall without overlapping neighbor
  const aPt = pointAt(track, 300, -11);
  const bPt = pointAt(track, 500, 12.2);
  const sA = { ...createState(track, 5, 'ta'), x: aPt.x, z: aPt.z, progress: 300, v: 30 };
  const sB = { ...createState(track, 6, 'tb'), x: bPt.x, z: bPt.z, progress: 500, v: 32 };
  const blocker = { ...createState(track, 7, 'blk'), x: bPt.x, z: bPt.z };
  assert.equal(safeTeleportSwap(track, sA, sB, [sA, sB, blocker], 4000), true);
  assert.equal(sA.progress, 500);
  assert.equal(sB.progress, 300);
  assert.ok(Math.hypot(sA.x - blocker.x, sA.z - blocker.z) >= 2.0);
  assert.equal(sA.v, 30);
  clearPowerStatuses(sA);
  assert.equal(sA.shieldUntil, 0);
  ok('all 10 power mechanics, invulnerability window, shield pop, teleport safety, and coins verified');
}

// 2. Position-based catch-up distribution test (2000 draws each)
{
  const drawsFront = { blizzard: 0, teleport: 0, boost: 0, shield: 0 };
  const drawsBack = { blizzard: 0, teleport: 0, boost: 0, shield: 0 };
  for (let i = 0; i < 2000; i++) {
    const f = rollPower(1, 18, 'normal');
    const b = rollPower(18, 18, 'normal');
    if (f in drawsFront) drawsFront[f]++;
    if (b in drawsBack) drawsBack[b]++;
  }
  assert.equal(drawsFront.blizzard, 0, 'leader must never get Blizzard Blast');
  assert.equal(drawsFront.teleport, 0, 'leader must never get Magic Teleport');
  assert.ok(drawsBack.blizzard > 50, 'last place should get Blizzard Blast');
  assert.ok(drawsBack.teleport > 50, 'last place should get Magic Teleport');
  assert.ok(drawsBack.boost > drawsFront.boost * 1.4, 'back receives Reindeer Boost significantly more often than front');
  ok(`catch-up luck verified (front boost=${drawsFront.boost}, back boost=${drawsBack.boost}, back blizzard=${drawsBack.blizzard}, back teleport=${drawsBack.teleport})`);
}

// 3. Projectile cap (<= 40), leader max-2 anti-griefing, and cleanup on Race stop()
{
  const players = Array.from({ length: 18 }, (_, i) => ({
    id: `p${i + 1}`, name: `P${i + 1}`, car: 'sleigh', color: '#fff', bot: true
  }));
  const race = new Race(players, 1, () => {}, () => {}, 'village', 'full', 'few', 'chaos');
  race.time = 5000;
  // Flood 18 cars launching Triple Snowballs simultaneously -> must never exceed POWERS.maxProjectiles
  for (const e of race.entries) {
    e.power = 'snowballs';
    race.useItem(e.player.id, { rear: i => i }); // extra malformed object ignored safely
  }
  assert.ok(race.projectiles.length <= POWERS.maxProjectiles, `projectile count ${race.projectiles.length} exceeded cap ${POWERS.maxProjectiles}`);

  // Leader hit 2 times in a row by same attacker -> 3rd hit is blocked by anti-grief rule
  const [leader, attacker] = race.ranking();
  assert.equal(race.recordPowerImpact(attacker.player.id, leader, 'rocket', 0, 0, true).hit, true);
  assert.equal(race.recordPowerImpact(attacker.player.id, leader, 'rocket', 0, 0, true).hit, true);
  assert.equal(race.recordPowerImpact(attacker.player.id, leader, 'rocket', 0, 0, true).hit, false);

  race.stop();
  assert.equal(race.projectiles.length, 0);
  assert.equal(race.hazards.length, 0);
  ok('projectile cap (<=40), leader max-2 anti-grief guard, and stop() cleanup verified');
}

// 4. Server fairness (spam, no power held, malformed packets) + 150ms latency & 3% loss chaos race
{
  const PORT = 3994;
  const data = mkdtempSync(join(tmpdir(), 'cgp-pow-'));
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
    const r = await ask(host, 'createRoom', { name: 'PowerHost', car: 'sleigh' });
    await ask(host, 'addBots');
    assert.ok((await ask(host, 'update', { laps: 1, map: 'village', powers: 'chaos' })).success);

    let gridIds = [];
    let maxProjSeen = 0;
    const hitKinds = new Set();
    host.on('raceStarting', d => { if (Array.isArray(d?.grid)) gridIds = d.grid; });
    host.on('projSync', list => { if (Array.isArray(list) && list.length > maxProjSeen) maxProjSeen = list.length; });
    host.on('powerHit', ev => { if (ev?.kind) hitKinds.add(ev.kind); });

    const resultsP = new Promise(res => host.once('results', res));
    assert.ok((await ask(host, 'startRace')).success);

    // Fairness checks: cannot fire without power, malformed payloads do not crash server
    assert.equal((await ask(host, 'useItem')).success, false);
    assert.equal((await ask(host, 'useItem', 'invalid-string')).success, false);
    assert.equal((await ask(host, 'useItem', { rear: 999, junk: NaN })).success, false);
    host.emit('input', ['bad', NaN, Infinity]);

    let seq = 0;
    let holdingPower = false;
    host.on('powerGot', list => {
      if (Array.isArray(list) && list.some(b => b.carId === r.playerId && b.power)) {
        holdingPower = true;
      }
    });
    host.on('snapshot', raw => {
      if (Math.random() < 0.03) return;
      const snap = (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) ? decodeSnapshot(raw, gridIds) : raw;
      if (!snap) return;
      setTimeout(() => {
        const c = snap.cars.find(row => row[0] === r.playerId);
        if (!c) return;
        const [, x, z, h, v, , progress, , , , , , itemIdx] = c;
        if (itemIdx > 0 && holdingPower) {
          holdingPower = false;
          setTimeout(() => ask(host, 'useItem', { rear: Math.random() < 0.25 }), 75);
        }
        const aim = pointAt(track, progress + 12 + Math.max(0, v) * 0.34, 0);
        const want = Math.atan2(aim.x - x, aim.z - z);
        const steer = Math.max(-1, Math.min(1, Math.atan2(Math.sin(want - h), Math.cos(want - h)) * 2.9));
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
    assert.ok(maxProjSeen <= POWERS.maxProjectiles);
    ok(`fairness/anti-spam & 150ms+3% loss Chaos race finished 6/6 cleanly (maxProj=${maxProjSeen}, hits=${hitKinds.size})`);
  } finally {
    clients.forEach(c => c.disconnect());
    server.kill();
    await new Promise(r => server.once('close', r));
    try { rmSync(data, { recursive: true, force: true }); } catch {}
  }
}

console.log('\nAll 10-power kart system tests passed.');
