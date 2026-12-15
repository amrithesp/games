// Unit tests for binary snapshot encoding/decoding, ClockSync outlier rejection,
// WebSocket-only connection, and /health + /stats endpoints.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io } from 'socket.io-client';
import { encodeSnapshot, decodeSnapshot, ClockSync } from '../shared/snapshotCodec.js';

const ok = label => console.log('  PASS', label);

// 1. Snapshot codec round-trip, quantisation bounds, NaN safety, and size limits (<40 B/car, <800 B total)
{
  const gridIds = Array.from({ length: 18 }, (_, i) => `p${i + 1}`);
  const cars = gridIds.map((id, i) => [
    id,
    (i - 9) * 37.125,     // x (m)
    Math.sin(i) * 410.5,  // z (m)
    (i % 6) - 2.8,        // h (rad)
    (i * 3.1) - 10,       // v (m/s)
    ((i % 5) - 2) * 0.35, // steer
    i * 123.4,            // progress
    i === 0 ? 41230 : null, // finishMs
    (i * 17) & 0xFFFF,    // ack
    i === 17 ? 1 : 0,     // gone
    (i % 16) | 1,         // flags
    (i % 3) - 1.2,        // vl
    i % 5,                // itemIdx
    i                     // slot
  ]);

  const snap = { tick: 1842, time: 30700, endsIn: 24500, tickMs: 1.45, cars };
  const preAlloc = new Uint8Array(1024);
  const encoded = encodeSnapshot(snap, 8, 10, preAlloc);
  assert.ok(encoded instanceof Uint8Array);
  // 14 + 8*21 + 10*15 = 332 bytes for 18 cars (~18.4 B/car)
  assert.ok(encoded.byteLength < 800, `18-car packet ${encoded.byteLength} B must be < 800 B`);
  assert.ok(encoded.byteLength / 18 < 40, `per-car size ${encoded.byteLength / 18} B must be < 40 B`);

  const decoded = decodeSnapshot(encoded, gridIds);
  assert.equal(decoded.tick, 1842);
  assert.equal(decoded.time, 30700);
  assert.equal(decoded.endsIn, 24500);
  assert.ok(Math.abs(decoded.tickMs - 1.45) <= 0.06);
  assert.equal(decoded.cars.length, 18);

  for (const row of decoded.cars) {
    assert.ok(row.slice(1).every(v => v === null || Number.isFinite(v)), 'no NaN or Infinity allowed');
  }

  // Verify quantisation precision for a full-detail car (slot 0 -> p1 finished first)
  const p1Dec = decoded.cars.find(c => c[0] === 'p1');
  const p1Orig = cars[0];
  assert.ok(Math.abs(p1Dec[1] - p1Orig[1]) <= 0.05);
  assert.ok(Math.abs(p1Dec[2] - p1Orig[2]) <= 0.05);
  assert.ok(Math.abs(p1Dec[4] - p1Orig[4]) <= 0.1);
  assert.equal(p1Dec[7], 41230);
  assert.equal(p1Dec[8], p1Orig[8]);

  // Verify ranking sort puts finisher first and gone racer last
  assert.equal(decoded.cars[0][0], 'p1');
  assert.equal(decoded.cars[decoded.cars.length - 1][0], 'p18');

  // Verify NaN/Infinity inputs do not produce NaN outputs
  const badSnap = {
    tick: NaN,
    time: 0,
    endsIn: null,
    tickMs: Infinity,
    cars: [['p1', NaN, Infinity, -Infinity, NaN, NaN, NaN, null, 0, 0, 0, NaN, 0, 0]]
  };
  const badBuf = encodeSnapshot(badSnap, 1, 0);
  const badDec = decodeSnapshot(badBuf, ['p1']);
  assert.ok(badDec.cars[0].slice(1).every(v => v === null || Number.isFinite(v)));
  ok(`snapshot codec round-trip (${encoded.byteLength} B for 18 cars, ${(encoded.byteLength / 18).toFixed(1)} B/car, NaN-safe)`);
}

// 2. ClockSync median-5 outlier rejection and RTT/offset tracking
{
  const cs = new ClockSync(5);
  // True server clock is +5000 ms ahead, RTT is 60 ms
  for (let i = 0; i < 4; i++) {
    cs.addSample(1000 + i * 2000, 1000 + i * 2000 + 30 + 5000, 1000 + i * 2000 + 60);
  }
  assert.ok(Math.abs(cs.rtt - 60) < 2);
  assert.ok(Math.abs(cs.offset - 5000) < 2);

  // Inject one huge 900 ms spike sample; median-5 keeps offset steady
  cs.addSample(9000, 9000 + 450 + 5600, 9900);
  assert.ok(Math.abs(cs.offset - 5000) < 10, `median-5 rejected spike, offset=${cs.offset}`);
  assert.ok(Math.abs(cs.serverNow(10000) - 15000) < 10);
  ok('ClockSync tracks RTT and rejects transient latency spikes via median-5');
}

// 3. Server endpoints (/health, /stats secret protection) & WebSocket-only transport check
{
  const PORT = 3995;
  const data = mkdtempSync(join(tmpdir(), 'cgp-nettest-'));
  const server = spawn(process.execPath, ['server/server.js'], {
    env: { ...process.env, PORT, DATA_DIR: data, STATS_SECRET: 'topsecret' },
    stdio: 'pipe'
  });
  await new Promise(r => server.stdout.once('data', r));

  try {
    const healthRes = await fetch(`http://localhost:${PORT}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const noAuthStats = await fetch(`http://localhost:${PORT}/stats`);
    assert.equal(noAuthStats.status, 403);

    const authStats = await fetch(`http://localhost:${PORT}/stats`, {
      headers: { 'x-stats-secret': 'topsecret' }
    });
    assert.equal(authStats.status, 200);
    const stats = await authStats.json();
    assert.equal(typeof stats.rooms, 'number');
    assert.equal(typeof stats.players, 'number');
    assert.equal(typeof stats.avgTickMs, 'number');

    const sock = io(`http://localhost:${PORT}`, { transports: ['websocket'], upgrade: false });
    await new Promise(r => sock.on('connect', r));
    assert.equal(sock.io.engine.transport.name, 'websocket');

    // Verify clockSync echo round-trip
    const syncReply = await new Promise(r => sock.emit('clockSync', Date.now(), r));
    assert.equal(typeof syncReply.serverNow, 'number');
    sock.disconnect();
    ok('/health, secret-protected /stats, clockSync, and websocket-only transport work');
  } finally {
    server.kill();
    await new Promise(r => server.once('close', r));
    try { rmSync(data, { recursive: true, force: true }); } catch {}
  }
}

console.log('\nAll network codec & server tests passed.');
