// Client networking layer: WebSocket-first with 2-try fallback, median-5 ClockSync,
// binary snapshot decoding, adaptive jitter buffer, unacked input replay, and ping/loss telemetry.
import { nearest, nearestGlobal } from '/shared/track.js';
import { stepCar, DT } from '/shared/physics.js';
import { decodeSnapshot, ClockSync } from '/shared/snapshotCodec.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const angleDiff = (to, from) => Math.atan2(Math.sin(to - from), Math.cos(to - from));

export function createNet({ onConnect, onDisconnect, onWakeChange, onSlowNet }) {
  const socket = window.io({
    transports: ['websocket'],
    upgrade: false,
    reconnection: true,
    reconnectionDelay: 300,
    reconnectionDelayMax: 3000,
    timeout: 8000
  });

  const clock = new ClockSync(5);
  let wsFailures = 0;
  let activeTransport = 'websocket';
  let netMode = 'auto';
  let slowSince = 0;
  let fastSince = 0;
  let slowWarned = false;

  // Snapshot / bandwidth / loss counters
  let lastTick = -1;
  let expectedSnaps = 0;
  let receivedSnaps = 0;
  let lossPct = 0;
  let snapCount = 0;
  let snapHz = 20;
  let bytesAcc = 0;
  let bytesPerSec = 0;
  let lastSnapBytes = 0;
  let serverTickMs = 0;
  let lastSnapArrival = 0;
  let avgSnapInterval = 50;
  let interpDelayMs = 100;
  let secWindowStart = performance.now();

  socket.on('connect', () => {
    wsFailures = 0;
    activeTransport = socket.io?.engine?.transport?.name || 'websocket';
    console.info(`[net] Connected via ${activeTransport}`);
    socket.io?.engine?.on('upgrade', t => {
      activeTransport = t?.name || activeTransport;
      console.info(`[net] Transport upgraded to ${activeTransport}`);
    });
    onWakeChange?.(false);
    syncClock();
    onConnect?.();
  });

  socket.on('connect_error', () => {
    wsFailures++;
    onWakeChange?.(true);
    if (wsFailures === 2 && socket.io?.opts) {
      console.warn('[net] WebSocket failed twice, enabling safe polling fallback');
      socket.io.opts.transports = ['polling', 'websocket'];
      socket.io.opts.upgrade = true;
    }
  });

  socket.on('disconnect', () => {
    onDisconnect?.();
  });

  function syncClock() {
    if (!socket.connected) return;
    const t0 = Date.now();
    socket.timeout(4000).emit('clockSync', t0, (err, res) => {
      if (err || !res) return;
      const t1 = Date.now();
      clock.addSample(res.t0, res.serverNow, t1);

      const now = performance.now();
      if (clock.rtt > 200) {
        fastSince = 0;
        if (!slowSince) slowSince = now;
        if (now - slowSince >= 5000) {
          if (netMode !== 'low') {
            netMode = 'low';
            socket.emit('netMode', 'low');
          }
          if (!slowWarned) {
            slowWarned = true;
            onSlowNet?.(true);
          }
        }
      } else {
        slowSince = 0;
        if (slowWarned && clock.rtt < 160) {
          slowWarned = false;
          onSlowNet?.(false);
        }
        if (clock.rtt < 70 && lossPct < 1.5) {
          if (!fastSince) fastSince = now;
          if (now - fastSince >= 6000 && netMode !== 'high') {
            netMode = 'high';
            socket.emit('netMode', 'high');
          }
        } else {
          fastSince = 0;
          if (netMode !== 'auto') {
            netMode = 'auto';
            socket.emit('netMode', 'auto');
          }
        }
      }
    });
  }
  setInterval(syncClock, 2000);

  // Input sender: emits on change at 30-60 Hz or 100 ms heartbeat
  let lastInputT = 0, lastInputS = 0, lastInputAt = 0;
  function sendInput(seq, t, s, nowMs, force = false) {
    if (force || t !== lastInputT || s !== lastInputS || nowMs - lastInputAt >= 100) {
      lastInputT = t;
      lastInputS = s;
      lastInputAt = nowMs;
      socket.volatile.emit('input', [seq, t, s]);
    }
  }
  function resetInputSender() {
    lastInputT = 0;
    lastInputS = 0;
    lastInputAt = 0;
  }

  function decodeAndTrack(raw, gridIds) {
    const byteLen = raw instanceof ArrayBuffer
      ? raw.byteLength
      : ArrayBuffer.isView(raw)
        ? raw.byteLength
        : JSON.stringify(raw).length;

    const snap = (raw instanceof ArrayBuffer || ArrayBuffer.isView(raw))
      ? decodeSnapshot(raw, gridIds)
      : raw;
    if (!snap) return null;

    const now = performance.now();
    lastSnapBytes = byteLen;
    bytesAcc += byteLen;
    snapCount++;
    if (typeof snap.tickMs === 'number') serverTickMs = snap.tickMs;

    if (lastSnapArrival > 0) {
      const interval = now - lastSnapArrival;
      if (interval > 10 && interval < 300) {
        avgSnapInterval = avgSnapInterval * 0.85 + interval * 0.15;
      }
    }
    lastSnapArrival = now;

    // Track packet loss using snapshot tick increments
    if (typeof snap.tick === 'number') {
      if (lastTick >= 0 && snap.tick > lastTick) {
        const tickStep = netMode === 'high' ? 2 : netMode === 'low' ? 4 : 3;
        const exp = Math.max(1, Math.round((snap.tick - lastTick) / tickStep));
        expectedSnaps += exp;
        receivedSnaps += 1;
      } else {
        expectedSnaps += 1;
        receivedSnaps += 1;
      }
      lastTick = snap.tick;
    }

    if (now - secWindowStart >= 1000) {
      const elapsed = (now - secWindowStart) / 1000;
      snapHz = Math.round(snapCount / elapsed);
      bytesPerSec = Math.round(bytesAcc / elapsed);
      if (expectedSnaps > 0) {
        lossPct = clamp(Math.round(((expectedSnaps - receivedSnaps) / expectedSnaps) * 1000) / 10, 0, 100);
      }
      snapCount = 0;
      bytesAcc = 0;
      expectedSnaps = 0;
      receivedSnaps = 0;
      secWindowStart = now;
    }

    interpDelayMs = clamp(avgSnapInterval * 2 + clock.jitter * 1.5, 65, 220);
    return snap;
  }

  function resetStats() {
    lastTick = -1;
    lastSnapArrival = 0;
    expectedSnaps = 0;
    receivedSnaps = 0;
    lossPct = 0;
  }

  return {
    socket,
    clock,
    syncClock,
    sendInput,
    resetInputSender,
    decodeAndTrack,
    resetStats,
    getStats: () => ({
      rtt: Math.round(clock.rtt),
      jitter: Math.round(clock.jitter),
      lossPct,
      snapHz,
      bytesPerSec,
      lastSnapBytes,
      serverTickMs,
      transport: activeTransport,
      netMode,
      interpDelayMs: Math.round(interpDelayMs)
    }),
    getInterpDelayMs: () => interpDelayMs
  };
}

/**
 * Reconciles the local player's predicted state by replaying all unacknowledged inputs
 * on top of the authoritative server snapshot. Smoothly blends small/medium corrections
 * and snaps only on large teleports.
 */
export function reconcilePlayer(race, srv, ackSeq) {
  const mine = race.mine;
  if (!mine) return;

  // Discard inputs already acknowledged by the server (16-bit wrapping seq)
  for (const seq of race.history.keys()) {
    const diff = (ackSeq - seq) & 0xFFFF;
    if (diff < 32768) race.history.delete(seq);
  }

  const [x, z, h, v, steer, progress, finishMs, vl] = srv;
  const replay = {
    ...mine,
    x, z, h, v, steer, vl, progress,
    idx: nearest(race.track, x, z, mine.idx),
    along: mine.along
  };

  if (finishMs === null && race.time >= 0 && race.history.size > 0) {
    // Replay unacknowledged local inputs in sequence order
    const unacked = [...race.history.entries()].sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < unacked.length; i++) {
      const inp = unacked[i][1];
      stepCar(race.track, replay, { t: inp.t, s: inp.s }, race.spec, DT, inp.timeMs);
    }
  }

  const dx = replay.x - mine.x;
  const dz = replay.z - mine.z;
  const errDist = Math.hypot(dx, dz);
  const errH = angleDiff(replay.h, mine.h);

  if (errDist > 10 || finishMs !== null) {
    Object.assign(mine, replay);
    mine.idx = nearestGlobal(race.track, replay.x, replay.z);
    mine.along = 0;
    race.corrX = 0;
    race.corrZ = 0;
    race.corrH = 0;
    if (errDist > 10) race.history.clear();
  } else if (errDist > 0.02 || Math.abs(errH) > 0.005) {
    const prevVisX = mine.x + race.corrX;
    const prevVisZ = mine.z + race.corrZ;
    const prevVisH = mine.h + race.corrH;
    const blend = errDist < 0.5 ? 0.35 : 0.65;
    mine.x += dx * blend;
    mine.z += dz * blend;
    mine.h += errH * blend;
    mine.v += (replay.v - mine.v) * blend;
    mine.vl = (mine.vl || 0) + ((replay.vl || 0) - (mine.vl || 0)) * blend;
    mine.progress += (replay.progress - mine.progress) * blend;
    mine.idx = nearest(race.track, mine.x, mine.z, mine.idx);

    race.corrX = prevVisX - mine.x;
    race.corrZ = prevVisZ - mine.z;
    race.corrH = angleDiff(prevVisH, mine.h);
  }
}

/**
 * Samples a remote car's buffered snapshots using an adaptive jitter-buffer delay
 * and caps dead-reckoning extrapolation at 150 ms.
 */
export function sampleRemoteCar(buffer, nowMs, interpDelayMs) {
  if (!buffer.length) return null;
  const renderAt = nowMs - interpDelayMs;
  if (renderAt <= buffer[0].at) {
    return buffer[0];
  }
  const newest = buffer[buffer.length - 1];
  if (renderAt >= newest.at) {
    // Extrapolate for at most 150 ms when a packet is delayed, then hold position
    const extrapSec = Math.min(0.15, (renderAt - newest.at) / 1000);
    return {
      x: newest.x + Math.sin(newest.h) * newest.v * extrapSec,
      z: newest.z + Math.cos(newest.h) * newest.v * extrapSec,
      h: newest.h,
      v: newest.v,
      steer: newest.steer
    };
  }
  let i = buffer.length - 1;
  while (i > 0 && buffer[i - 1].at > renderAt) i--;
  const a = buffer[Math.max(0, i - 1)];
  const b = buffer[i];
  const span = b.at - a.at;
  const f = span > 0 ? clamp((renderAt - a.at) / span, 0, 1) : 1;
  return {
    x: a.x + (b.x - a.x) * f,
    z: a.z + (b.z - a.z) * f,
    h: a.h + angleDiff(b.h, a.h) * f,
    v: a.v + (b.v - a.v) * f,
    steer: a.steer + (b.steer - a.steer) * f
  };
}
