// Network & loop benchmark: starts the server, connects 18 clients across simulated
// 50 / 100 / 150 ms RTT latencies with jitter and 3% packet loss, runs a 1-lap race,
// and reports RTT, snapshot size, bytes/s, server tick time, and client-server position error.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { getTrack, pointAt } from '../shared/track.js';
import { CARS } from '../shared/cars.js';
import { createState, stepCar, DT } from '../shared/physics.js';

let decodeSnap = null;
try {
  const mod = await import('../shared/snapshotCodec.js');
  decodeSnap = mod.decodeSnapshot;
} catch { /* baseline before snapshotCodec exists */ }

const PORT = 3996;
const data = mkdtempSync(join(tmpdir(), 'cgp-bench-'));
const server = spawn(process.execPath, ['server/server.js'], {
  env: { ...process.env, PORT, DATA_DIR: data, STATS_SECRET: 'bench-secret' },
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

const track = getTrack('village');

function byteLen(payload) {
  if (payload instanceof ArrayBuffer) return payload.byteLength;
  if (ArrayBuffer.isView(payload)) return payload.byteLength;
  return Buffer.byteLength(JSON.stringify(payload));
}

try {
  const host = await connect();
  const roomRes = await ask(host, 'createRoom', { name: 'Bench1', car: 'sleigh' });
  const code = roomRes.room.code;

  const racers = [{ socket: host, id: roomRes.playerId, slot: 0, rttMs: 50, jitterMs: 10, loss: 0.03 }];
  for (let i = 2; i <= 18; i++) {
    const s = await connect();
    const res = await ask(s, 'joinRoom', { code, name: `Bench${i}`, car: 'sleigh' });
    const rttMs = [50, 100, 150][i % 3];
    racers.push({ socket: s, id: res.playerId, slot: i - 1, rttMs, jitterMs: Math.round(rttMs * 0.2), loss: 0.03 });
  }

  await ask(host, 'update', { laps: 1, map: 'village', collision: 'full', obstacles: 'few', items: false });

  const stats = {
    snapBytes: [],
    tickMs: [],
    posErrors: [],
    rtts: [],
    totalSnapBytesPerClient: new Array(18).fill(0),
    snapCounts: new Array(18).fill(0)
  };

  let gridIds = racers.map(r => r.id);
  const startP = new Promise(res => host.once('raceStarting', d => {
    if (Array.isArray(d?.grid)) gridIds = d.grid;
    res(d);
  }));
  const resultsP = new Promise(res => host.once('results', res));

  const raceStartWall = performance.now();
  await ask(host, 'startRace');
  await startP;

  // Periodic RTT measurement across tiers
  const pingTimer = setInterval(() => {
    racers.forEach(r => {
      const half = r.rttMs / 2;
      const t0 = performance.now();
      setTimeout(() => {
        r.socket.emit('pingCheck', t0, () => {
          setTimeout(() => {
            stats.rtts.push(performance.now() - t0);
          }, half + (Math.random() - 0.5) * r.jitterMs);
        });
      }, half + (Math.random() - 0.5) * r.jitterMs);
    });
  }, 1000);

  racers.forEach((r, idx) => {
    let seq = 0;
    const predicted = createState(track, r.slot, r.id);
    const unacked = [];
    const half = r.rttMs / 2;
    const lane = ((idx % 5) - 2) * 2.2;

    r.socket.on('snapshot', raw => {
      const size = byteLen(raw);
      stats.totalSnapBytesPerClient[idx] += size;
      stats.snapCounts[idx]++;
      if (idx === 0) stats.snapBytes.push(size);

      // Simulate downstream packet loss & latency + jitter
      if (Math.random() < r.loss) return;
      const downDelay = Math.max(0, half + (Math.random() - 0.5) * r.jitterMs);

      setTimeout(() => {
        const snap = (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw)) && decodeSnap
          ? decodeSnap(raw, gridIds)
          : raw;
        if (!snap || !Array.isArray(snap.cars)) return;
        if (idx === 0 && typeof snap.tickMs === 'number') stats.tickMs.push(snap.tickMs);

        const c = snap.cars.find(row => row[0] === r.id);
        if (!c) return;
        const [, x, z, h, v, , progress, , ack] = c;

        // Reconcile server state + unacknowledged client inputs, compare against local prediction
        while (unacked.length && unacked[0].seq <= ack) unacked.shift();
        const replayed = { ...predicted, x, z, h, v, progress };
        for (const u of unacked) {
          if (u.time >= 0) stepCar(track, replayed, { t: u.t, s: u.s }, CARS.sleigh, DT, u.time);
        }
        if (snap.time > 1000) {
          stats.posErrors.push(Math.hypot(predicted.x - replayed.x, predicted.z - replayed.z));
        }
        Object.assign(predicted, replayed);

        // Compute steering toward look-ahead point
        const aim = pointAt(track, predicted.progress + 12 + Math.max(0, predicted.v) * 0.34, lane);
        const want = Math.atan2(aim.x - predicted.x, aim.z - predicted.z);
        const steer = Math.max(-1, Math.min(1, Math.atan2(Math.sin(want - predicted.h), Math.cos(want - predicted.h)) * 2.9));
        const throttle = predicted.v < 42 ? 1 : 0;

        for (let k = 0; k < 3; k++) {
          const sq = ++seq;
          if (snap.time >= 0) stepCar(track, predicted, { t: throttle, s: steer }, CARS.sleigh, DT, snap.time);
          unacked.push({ seq: sq, t: throttle, s: steer, time: snap.time });
          if (unacked.length > 60) unacked.shift();

          if (Math.random() < r.loss) continue;
          const upDelay = Math.max(0, half + (Math.random() - 0.5) * r.jitterMs);
          setTimeout(() => {
            if (r.socket.connected) r.socket.emit('input', [sq, throttle, steer]);
          }, upDelay);
        }
      }, downDelay);
    });
  });

  const final = await resultsP;
  clearInterval(pingTimer);
  const raceDurationSec = (performance.now() - raceStartWall) / 1000;

  const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const p99 = arr => {
    if (!arr.length) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
  };

  const avgSnapSize = avg(stats.snapBytes);
  const avgBytesPerSecPerClient = avg(stats.totalSnapBytesPerClient) / raceDurationSec;
  const avgSnapHz = avg(stats.snapCounts) / raceDurationSec;

  console.log('\n=== NETBENCH REPORT ===');
  console.table([{
    racers: final.length,
    finished: final.filter(x => x.totalMs !== null).length,
    durationSec: Number(raceDurationSec.toFixed(1)),
    avgRttMs: Number(avg(stats.rtts).toFixed(1)),
    avgSnapBytes: Math.round(avgSnapSize),
    snapHz: Number(avgSnapHz.toFixed(1)),
    bytesPerSecPerClient: Math.round(avgBytesPerSecPerClient),
    totalOutKBps: Number(((avgBytesPerSecPerClient * 18) / 1024).toFixed(1)),
    serverAvgTickMs: Number(avg(stats.tickMs).toFixed(3)),
    serverP99TickMs: Number(p99(stats.tickMs).toFixed(3)),
    avgPosErrorM: Number(avg(stats.posErrors).toFixed(3)),
    p99PosErrorM: Number(p99(stats.posErrors).toFixed(3))
  }]);
} finally {
  clients.forEach(c => c.disconnect());
  server.kill();
  await new Promise(r => server.once('close', r));
  try { rmSync(data, { recursive: true, force: true }); } catch {}
}
