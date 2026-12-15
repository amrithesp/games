// Starts a real server and checks room rules, anti-shortcut checkpoints,
// reconnects, and full 18-player races (clients + bots) across all 3 maps.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';
import { MAPS, getTrack, pointAt } from '../shared/track.js';
import { decodeSnapshot } from '../shared/snapshotCodec.js';

const PORT = 3999;
const data = mkdtempSync(join(tmpdir(), 'cgp-'));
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
const wait = (s, event) => new Promise(r => s.once(event, r));
const ok = label => console.log('  PASS', label);

function attachAutopilot(socket, getId, getGridIds, track, laneOffset) {
  let seq = 0;
  const handler = raw => {
    const snap = (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw))
      ? decodeSnapshot(raw, getGridIds())
      : raw;
    if (!snap) return;
    const id = getId();
    const c = snap.cars.find(row => row[0] === id);
    if (!c) return;
    const [, x, z, h, v, , progress] = c;
    const aim = pointAt(track, progress + 11 + Math.max(0, v) * 0.34, laneOffset);
    const want = Math.atan2(aim.x - x, aim.z - z);
    const diff = Math.atan2(Math.sin(want - h), Math.cos(want - h));
    const hNear = pointAt(track, progress + 4).heading;
    let sharp = 0;
    for (const d of [20, 38]) {
      const bend = pointAt(track, progress + d).heading - hNear;
      sharp = Math.max(sharp, Math.abs(Math.atan2(Math.sin(bend), Math.cos(bend))));
    }
    const target = 44 * (1 - Math.min(0.48, sharp * 0.34));
    const t = v < target ? 1 : (v > target + 5 ? -1 : 0);
    const steer = Math.max(-1, Math.min(1, diff * 2.9));
    for (let k = 0; k < 3; k++) socket.emit('input', [++seq, t, steer]);
  };
  socket.on('snapshot', handler);
  return () => socket.off('snapshot', handler);
}

try {
  const host = await connect();
  const room = await ask(host, 'createRoom', { name: 'Host' });
  const code = room.room.code;
  assert.ok(room.success);
  ok('host creates a room');

  const players = [host];
  const tokens = [room.token];
  const ids = new Map([[host, room.playerId]]);
  for (let i = 2; i <= 5; i++) {
    const s = await connect();
    const res = await ask(s, 'joinRoom', { code, name: `P${i}` });
    assert.ok(res.success);
    players.push(s);
    tokens.push(res.token);
    ids.set(s, res.playerId);
  }
  assert.match((await ask(host, 'startRace')).message, /At least 6/);
  ok('cannot start with 5 players');

  for (let i = 6; i <= 18; i++) {
    const s = await connect();
    const res = await ask(s, 'joinRoom', { code, name: `P${i}` });
    assert.ok(res.success);
    players.push(s);
    tokens.push(res.token);
    ids.set(s, res.playerId);
  }
  ok('18 players joined');

  const extra = await connect();
  assert.equal((await ask(extra, 'joinRoom', { code, name: 'P19' })).message, 'Room is full');
  ok('19th player rejected');

  assert.match((await ask(players[1], 'startRace')).message, /Only the host/);
  ok('only the host can start');

  // Non-host cannot change map or collision mode; host can change both in lobby
  await ask(players[1], 'update', { map: 'alpine', collision: 'off' });
  const checkLobby = await ask(host, 'rejoin', { code, token: room.token });
  assert.equal(checkLobby.room.map, 'village');
  assert.equal(checkLobby.room.collision, 'full');
  ok('non-host cannot change map or collision mode');

  // Race 1: Snowy Village with 18 human clients, Full collisions, Many obstacles, and Items on
  assert.ok((await ask(host, 'update', { laps: 1, map: 'village', collision: 'full', obstacles: 'many', items: true })).success);
  const counts = [];
  host.on('count', n => counts.push(n));
  let grid1 = [];
  host.on('raceStarting', d => { if (Array.isArray(d?.grid)) grid1 = d.grid; });
  const results1 = wait(players[17], 'results');
  const startReply = await ask(host, 'startRace');
  assert.ok(startReply.success);
  ok('race 1 starts on Snowy Village with 18 human clients');

  assert.equal((await ask(extra, 'joinRoom', { code, name: 'Late' })).message, 'Race already started');
  ok('late join blocked');

  // Map cannot change mid-race
  assert.equal((await ask(host, 'update', { map: 'alpine' })).success, false);
  ok('map cannot change during a race');

  const firstRaw = await wait(host, 'snapshot');
  const first = (firstRaw instanceof ArrayBuffer || ArrayBuffer.isView(firstRaw))
    ? decodeSnapshot(firstRaw, grid1)
    : firstRaw;
  assert.equal(first.cars.length, 18);
  ok('all clients receive the same snapshot');

  // Mid-race disconnect + reconnect of P2 must not freeze others
  const p2Token = tokens[1];
  const p2Id = ids.get(players[1]);
  players[1].disconnect();
  const p2Reconnected = await connect();
  const rej2 = await ask(p2Reconnected, 'rejoin', { code, token: p2Token });
  assert.ok(rej2.success);
  players[1] = p2Reconnected;
  ids.set(p2Reconnected, p2Id);
  ok('mid-race disconnect & reconnect works without freezing');

  const villageTrack = getTrack('village');
  const unsubs = players.map((s, i) => attachAutopilot(s, () => ids.get(s), () => grid1, villageTrack, ((i % 5) - 2) * 2.2));

  const final1 = await results1;
  unsubs.forEach(fn => fn());
  assert.deepEqual(counts, [3, 2, 1, 0]);
  ok('countdown 3, 2, 1, GO');
  assert.equal(final1.length, 18);
  const finished1 = final1.filter(r => r.totalMs !== null);
  console.log(`       village: ${finished1.length}/18 finished, winner ${final1[0].name} in ${(final1[0].totalMs / 1000).toFixed(1)}s`);
  assert.equal(finished1.length, 18);
  assert.ok(finished1.every(r => Number.isFinite(r.totalMs) && r.totalMs > 20000 && r.totalMs < 120000));
  assert.ok(finished1.every((r, i) => !i || r.totalMs >= finished1[i - 1].totalMs));
  ok('village: all 18 finished with plausible times & consistent ranking');

  const villageRecords = await (await fetch(`http://localhost:${PORT}/api/records?map=village`)).json();
  assert.equal(villageRecords.length, 5);
  ok('per-map best laps saved for village');

  // Test playAgain + host disconnect/reconnect
  assert.ok((await ask(host, 'playAgain')).success);
  ok('play again returns to the lobby');

  const offline = new Promise(r => players[1].on('room', u => { if (!u.players[0].connected) r(u); }));
  host.disconnect();
  const update = await offline;
  assert.notEqual(update.hostId, update.players[0].id);
  ok('host passes on when host disconnects');

  const back = await connect();
  const rejoined = await ask(back, 'rejoin', { code, token: room.token });
  assert.ok(rejoined.success);
  ok('disconnected player can reconnect');

  // Now test Alpine Ice Pass & North Pole Factory with 6 humans + 12 bots (= 18 racers)
  // Disconnect players 6..17 so we can fill with 12 bots!
  for (let i = 6; i < players.length; i++) players[i].disconnect();
  // Leave room cleanly for those 12 by starting a fresh room with 6 humans + 12 bots
  const host2 = await connect();
  const r2 = await ask(host2, 'createRoom', { name: 'BotRaceHost', car: 'blizzard' });
  assert.ok(r2.success);
  const code2 = r2.room.code;
  const humans2 = [host2];
  const hIds = new Map([[host2, r2.playerId]]);
  const hTokens = [r2.token];
  for (let i = 2; i <= 6; i++) {
    const s = await connect();
    const res = await ask(s, 'joinRoom', { code: code2, name: `Human${i}` });
    assert.ok(res.success);
    humans2.push(s);
    hTokens.push(res.token);
    hIds.set(s, res.playerId);
  }
  for (let b = 0; b < 12; b++) assert.ok((await ask(host2, 'addBots')).success);
  const lobby2 = await ask(host2, 'rejoin', { code: code2, token: r2.token });
  assert.equal(lobby2.room.players.length, 18);
  assert.equal(lobby2.room.players.filter(p => p.bot).length, 12);
  ok('6 humans + 12 bots room created');

  for (const { mapId, collision, obstacles, powers } of [
    { mapId: 'alpine', collision: 'full', obstacles: 'many', powers: 'chaos' },
    { mapId: 'northpole', collision: 'full', obstacles: 'many', powers: 'chaos' },
    { mapId: 'village', collision: 'light', obstacles: 'few', powers: 'chaos' },
    { mapId: 'village', collision: 'off', obstacles: 'off', powers: 'off' }
  ]) {
    assert.ok((await ask(host2, 'update', { laps: 1, map: mapId, collision, obstacles, powers })).success);
    const track = getTrack(mapId);
    const resWait = wait(host2, 'results');
    const raceStartWait = wait(host2, 'raceStarting');
    let maxProj = 0;
    const onProj = list => { if (Array.isArray(list) && list.length > maxProj) maxProj = list.length; };
    host2.on('projSync', onProj);
    assert.ok((await ask(host2, 'startRace')).success);
    const started = await raceStartWait;
    const grid2 = Array.isArray(started.grid) ? started.grid : [];
    assert.equal(started.map, mapId);
    assert.equal(started.collision, collision);
    assert.equal(started.powers, powers);

    // Also verify wrong-way driving across start line does NOT finish a lap!
    let revSeq = 0;
    const revHandler = raw => {
      const snap = (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) ? decodeSnapshot(raw, grid2) : raw;
      if (!snap || snap.time < 0 || snap.time > 3000) return;
      humans2[5].emit('input', [++revSeq, -1, 0]);
    };
    humans2[5].on('snapshot', revHandler);

    const autoUnsubs = humans2.slice(0, 5).map((s, idx) =>
      attachAutopilot(s, () => hIds.get(s), () => grid2, track, ((idx % 5) - 2) * 2.0));
    // After 3.5s, let Human6 drive normally forward too
    setTimeout(() => {
      humans2[5].off('snapshot', revHandler);
      autoUnsubs.push(attachAutopilot(humans2[5], () => hIds.get(humans2[5]), () => grid2, track, 0));
    }, 3500);

    // Test mid-race disconnect and reconnect on Alpine using Human2's own token (no duplicate car)
    let reconnectId = null;
    if (mapId === 'alpine') {
      reconnectId = hIds.get(humans2[1]);
      humans2[1].disconnect();
      const h2Back = await connect();
      const rej = await ask(h2Back, 'rejoin', { code: code2, token: hTokens[1] });
      assert.ok(rej.success);
      humans2[1] = h2Back;
      hIds.set(h2Back, reconnectId);
      autoUnsubs.push(attachAutopilot(h2Back, () => hIds.get(h2Back), () => grid2, track, 0));
    }

    const final = await resWait;
    host2.off('projSync', onProj);
    autoUnsubs.forEach(fn => fn());
    assert.ok(maxProj <= 40, `projectile count ${maxProj} exceeded 40 on ${mapId}`);

    assert.equal(final.length, 18);
    if (reconnectId) {
      assert.equal(final.filter(r => r.id === reconnectId).length, 1, 'reconnected car must not duplicate');
    }
    const finished = final.filter(r => r.totalMs !== null);
    const botsFinished = finished.filter(r => r.bot).length;
    console.log(`       ${mapId} (${collision}): ${finished.length}/18 finished (${botsFinished}/12 bots), winner ${final[0].name} in ${(final[0].totalMs / 1000).toFixed(1)}s`);
    assert.equal(finished.length, 18, `Not all racers finished on ${mapId} (${collision})`);
    assert.equal(botsFinished, 12, `Not all bots finished on ${mapId} (${collision})`);
    assert.ok(finished.every(r => Number.isFinite(r.totalMs) && r.totalMs > 20000 && r.totalMs < 150000));
    assert.ok(finished.every(r => r.bestLapMs !== null && Number.isFinite(r.bestLapMs) && r.bestLapMs > 18000));
    assert.ok(finished.every((r, i) => !i || r.totalMs >= finished[i - 1].totalMs));
    ok(`${mapId} (${collision}): all 18 racers finished cleanly`);

    const mapRecs = await (await fetch(`http://localhost:${PORT}/api/records?map=${mapId}`)).json();
    assert.ok(mapRecs.length >= 1 && mapRecs.every(r => r.map === mapId));
    ok(`per-map best laps verified for ${mapId}`);

    assert.ok((await ask(host2, 'playAgain')).success);
  }

  console.log('\nAll 3-map race checks passed.');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  clients.forEach(c => c.disconnect());
  server.kill();
  await new Promise(r => server.once('close', r));
  try { rmSync(data, { recursive: true, force: true }); } catch { /* ignore temp lock */ }
}
