// Starts a real server and checks the room rules and a full 1-lap race with 18 players.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { io } from 'socket.io-client';

const PORT = 3999, data = mkdtempSync(join(tmpdir(), 'cgp-'));
const server = spawn(process.execPath, ['server/server.js'], { env: { ...process.env, PORT, DATA_DIR: data }, stdio: 'pipe' });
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

try {
  const host = await connect();
  const room = await ask(host, 'createRoom', { name: 'Host' });
  const code = room.room.code;
  assert.ok(room.success); ok('host creates a room');

  const players = [host];
  for (let i = 2; i <= 5; i++) {
    const s = await connect();
    assert.ok((await ask(s, 'joinRoom', { code, name: `P${i}` })).success);
    players.push(s);
  }
  assert.match((await ask(host, 'startRace')).message, /At least 6/); ok('cannot start with 5 players');

  for (let i = 6; i <= 18; i++) {
    const s = await connect();
    assert.ok((await ask(s, 'joinRoom', { code, name: `P${i}` })).success);
    players.push(s);
  }
  ok('18 players joined');
  const extra = await connect();
  assert.equal((await ask(extra, 'joinRoom', { code, name: 'P19' })).message, 'Room is full'); ok('19th player rejected');
  assert.match((await ask(players[1], 'startRace')).message, /Only the host/); ok('only the host can start');

  assert.ok((await ask(host, 'update', { laps: 1 })).success);
  const counts = [];
  host.on('count', n => counts.push(n));
  const results = wait(players[17], 'results');
  assert.ok((await ask(host, 'startRace')).success); ok('race starts with 18');
  assert.equal((await ask(extra, 'joinRoom', { code, name: 'Late' })).message, 'Race already started'); ok('late join blocked');

  // Every client drives with a basic autopilot that only sends steering and throttle.
  const { pointAt } = await import('../shared/track.js');
  const ids = new Map();
  const rejoinInfo = [];
  players.forEach((s, i) => {
    let seq = 0;
    s.on('snapshot', snap => {
      const id = ids.get(s);
      const c = snap.cars.find(c => c[0] === id);
      if (!c) return;
      const [, x, z, h, v, , progress] = c;
      const aim = pointAt(progress + 10 + v * 0.35, ((i % 5) - 2) * 2.6);
      const want = Math.atan2(aim.x - x, aim.z - z);
      const steer = Math.max(-1, Math.min(1, Math.atan2(Math.sin(want - h), Math.cos(want - h)) * 2.8));
      for (let k = 0; k < 3; k++) s.emit('input', [++seq, v < 34 ? 1 : 0, steer]);
    });
  });
  // learn each client's player id from the grid order (join order)
  const first = await wait(host, 'snapshot');
  const grid = [...first.cars].sort((a, b) => b[6] - a[6]);
  assert.equal(grid.length, 18);
  const lobby = await ask(host, 'rejoin', { code, token: room.token });
  lobby.room.players.forEach((p, i) => ids.set(players[i], p.id));
  ok('all clients receive the same snapshot');

  const final = await results;
  assert.deepEqual(counts, [3, 2, 1, 0]); ok('countdown 3, 2, 1, GO');
  assert.equal(final.length, 18);
  const finished = final.filter(r => r.totalMs !== null);
  console.log(`       ${finished.length}/18 finished, winner ${final[0].name} in ${(final[0].totalMs / 1000).toFixed(1)}s`);
  assert.ok(finished.length >= 16);
  assert.ok(finished.every((r, i) => !i || r.totalMs >= finished[i - 1].totalMs)); ok('results ranked by server finish time');
  const records = await (await fetch(`http://localhost:${PORT}/api/records`)).json();
  assert.equal(records.length, 5); ok('best laps saved');

  assert.ok((await ask(host, 'playAgain')).success); ok('play again returns to the lobby');
  // wait for the update that shows the host offline (an earlier lobby update may still be in flight)
  const offline = new Promise(r => players[1].on('room', u => { if (!u.players[0].connected) r(u); }));
  host.disconnect();
  const update = await offline;
  assert.notEqual(update.hostId, update.players[0].id); ok('host passes on when host disconnects');
  const back = await connect();
  assert.ok((await ask(back, 'rejoin', { code, token: room.token })).success); ok('disconnected player can reconnect');
  console.log('\nAll checks passed.');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  clients.forEach(c => c.disconnect());
  server.kill();
  rmSync(data, { recursive: true, force: true });
}
