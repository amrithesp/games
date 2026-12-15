// Compact binary ArrayBuffer snapshot codec + median-5 clock sync helper.
// Shared between server (encode) and browser/tests (decode).

const VERSION = 1;
const HEADER_BYTES = 14;
const FULL_CAR_BYTES = 21;
const LOW_CAR_BYTES = 15;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapAngle = a => {
  if (!Number.isFinite(a)) return 0;
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
};

/**
 * Encodes a race snapshot into a compact binary Uint8Array:
 * - Header: 14 bytes (version, tick, timeMs, endsIn, tickMs, fullCount, lowCount)
 * - Full-detail cars (nearest ~8): 21 bytes/car (1/20 unit pos, 1/1000 rad heading, 1/10 speed)
 * - Low-detail cars (distant): 15 bytes/car (1/10 unit pos, 1/1000 rad heading, 1/2 speed)
 * Optional `outBuf` avoids per-tick ArrayBuffer allocations on the server.
 */
export function encodeSnapshot(snap, fullCount, lowCount, outBuf = null) {
  const total = HEADER_BYTES + fullCount * FULL_CAR_BYTES + lowCount * LOW_CAR_BYTES;
  const view = outBuf && outBuf.byteLength >= total
    ? new DataView(outBuf.buffer, outBuf.byteOffset, total)
    : new DataView(new ArrayBuffer(total));

  view.setUint8(0, VERSION);
  view.setUint32(1, snap.tick >>> 0, true);
  view.setInt32(5, Math.round(snap.time || 0), true);
  view.setUint16(9, snap.endsIn === null || snap.endsIn === undefined
    ? 0xFFFF
    : clamp(Math.round(snap.endsIn / 10), 0, 0xFFFE), true);
  view.setUint8(11, clamp(Math.round((snap.tickMs || 0) * 20), 0, 255));
  view.setUint8(12, fullCount);
  view.setUint8(13, lowCount);

  let off = HEADER_BYTES;
  const cars = snap.cars;
  for (let i = 0; i < fullCount; i++) {
    const c = cars[i];
    const flags = (c[10] & 0xE0FF) | (c[9] ? 256 : 0) | ((c[12] & 0x0F) << 9);
    view.setUint8(off, c[13] & 0xFF); // slot index in grid
    view.setInt16(off + 1, clamp(Math.round((c[1] || 0) * 20), -32767, 32767), true);
    view.setInt16(off + 3, clamp(Math.round((c[2] || 0) * 20), -32767, 32767), true);
    view.setInt16(off + 5, clamp(Math.round(wrapAngle(c[3]) * 1000), -32767, 32767), true);
    view.setInt16(off + 7, clamp(Math.round((c[4] || 0) * 10), -32767, 32767), true);
    view.setInt8(off + 9, clamp(Math.round((c[5] || 0) * 100), -127, 127));
    view.setInt32(off + 10, clamp(Math.round((c[6] || 0) * 10), -2147483647, 2147483647), true);
    view.setUint16(off + 14, flags, true);
    view.setInt8(off + 16, clamp(Math.round((c[11] || 0) * 10), -127, 127));
    view.setUint16(off + 17, (c[8] || 0) & 0xFFFF, true);
    view.setUint16(off + 19, c[7] === null || c[7] === undefined
      ? 0xFFFF
      : clamp(Math.round(c[7] / 10), 0, 0xFFFE), true);
    off += FULL_CAR_BYTES;
  }

  for (let i = 0; i < lowCount; i++) {
    const c = cars[fullCount + i];
    const flags = (c[10] & 0xE0FF) | (c[9] ? 256 : 0) | ((c[12] & 0x0F) << 9);
    view.setUint8(off, c[13] & 0xFF);
    view.setInt16(off + 1, clamp(Math.round((c[1] || 0) * 10), -32767, 32767), true);
    view.setInt16(off + 3, clamp(Math.round((c[2] || 0) * 10), -32767, 32767), true);
    view.setInt16(off + 5, clamp(Math.round(wrapAngle(c[3]) * 1000), -32767, 32767), true);
    view.setInt8(off + 7, clamp(Math.round((c[4] || 0) * 2), -127, 127));
    view.setInt16(off + 8, clamp(Math.round((c[6] || 0) * 2), -32767, 32767), true);
    view.setUint16(off + 10, flags, true);
    view.setUint16(off + 12, c[7] === null || c[7] === undefined
      ? 0xFFFF
      : clamp(Math.round(c[7] / 10), 0, 0xFFFE), true);
    view.setUint8(off + 14, 0); // reserved alignment
    off += LOW_CAR_BYTES;
  }

  return new Uint8Array(view.buffer, view.byteOffset, total);
}

/**
 * Decodes a binary snapshot back into `{ tick, time, endsIn, tickMs, cars }` sorted in race ranking order.
 */
export function decodeSnapshot(raw, gridIds = []) {
  const view = ArrayBuffer.isView(raw)
    ? new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
    : raw instanceof ArrayBuffer
      ? new DataView(raw)
      : null;
  if (!view || view.byteLength < HEADER_BYTES) return null;
  if (view.getUint8(0) !== VERSION) return null;

  const tick = view.getUint32(1, true);
  const time = view.getInt32(5, true);
  const endsRaw = view.getUint16(9, true);
  const endsIn = endsRaw === 0xFFFF ? null : endsRaw * 10;
  const tickMs = view.getUint8(11) / 20;
  const fullCount = view.getUint8(12);
  const lowCount = view.getUint8(13);

  const expected = HEADER_BYTES + fullCount * FULL_CAR_BYTES + lowCount * LOW_CAR_BYTES;
  if (view.byteLength < expected) return null;

  const cars = new Array(fullCount + lowCount);
  let off = HEADER_BYTES;

  for (let i = 0; i < fullCount; i++) {
    const slot = view.getUint8(off);
    const x = view.getInt16(off + 1, true) / 20;
    const z = view.getInt16(off + 3, true) / 20;
    const h = view.getInt16(off + 5, true) / 1000;
    const v = view.getInt16(off + 7, true) / 10;
    const steer = view.getInt8(off + 9) / 100;
    const progress = view.getInt32(off + 10, true) / 10;
    const rawFlags = view.getUint16(off + 14, true);
    const vl = view.getInt8(off + 16) / 10;
    const ack = view.getUint16(off + 17, true);
    const finRaw = view.getUint16(off + 19, true);
    const finishMs = finRaw === 0xFFFF ? null : finRaw * 10;
    const gone = (rawFlags & 256) ? 1 : 0;
    const itemIdx = (rawFlags >> 9) & 0x0F;
    const flags = rawFlags & 0xE0FF;
    cars[i] = [gridIds[slot] ?? slot, x, z, h, v, steer, progress, finishMs, ack, gone, flags, vl, itemIdx, slot];
    off += FULL_CAR_BYTES;
  }

  for (let i = 0; i < lowCount; i++) {
    const slot = view.getUint8(off);
    const x = view.getInt16(off + 1, true) / 10;
    const z = view.getInt16(off + 3, true) / 10;
    const h = view.getInt16(off + 5, true) / 1000;
    const v = view.getInt8(off + 7) / 2;
    const progress = view.getInt16(off + 8, true) / 2;
    const rawFlags = view.getUint16(off + 10, true);
    const finRaw = view.getUint16(off + 12, true);
    const finishMs = finRaw === 0xFFFF ? null : finRaw * 10;
    const gone = (rawFlags & 256) ? 1 : 0;
    const itemIdx = (rawFlags >> 9) & 0x0F;
    const flags = rawFlags & 0xE0FF;
    cars[fullCount + i] = [gridIds[slot] ?? slot, x, z, h, v, 0, progress, finishMs, 0, gone, flags, 0, itemIdx, slot];
    off += LOW_CAR_BYTES;
  }

  // Restore authoritative race ranking order on client
  cars.sort((a, b) => {
    if (a[7] !== null || b[7] !== null) {
      const diff = (a[7] ?? Infinity) - (b[7] ?? Infinity);
      if (diff !== 0) return diff;
    }
    if (a[9] !== b[9]) return a[9] ? 1 : -1;
    const pd = b[6] - a[6];
    if (Math.abs(pd) > 1e-4) return pd;
    return a[13] - b[13];
  });

  return { tick, time, endsIn, tickMs, cars };
}

/**
 * Median-5 clock synchronization helper: smooths RTT and server-to-client clock offset
 * while rejecting transient network spikes.
 */
export class ClockSync {
  constructor(windowSize = 5) {
    this.windowSize = windowSize;
    this.samples = [];
    this.rtt = 0;
    this.jitter = 0;
    this.offset = 0;
    this.hasSync = false;
  }

  addSample(t0ClientMs, serverNowMs, t1ClientMs) {
    const rtt = Math.max(0, t1ClientMs - t0ClientMs);
    const offset = serverNowMs - (t0ClientMs + rtt * 0.5);
    if (this.samples.length) {
      const d = Math.abs(rtt - this.rtt);
      this.jitter = this.jitter === 0 ? d : this.jitter * 0.8 + d * 0.2;
    }
    this.samples.push({ rtt, offset });
    if (this.samples.length > this.windowSize) this.samples.shift();

    const rtts = this.samples.map(s => s.rtt).sort((a, b) => a - b);
    const offsets = this.samples.map(s => s.offset).sort((a, b) => a - b);
    const mid = Math.floor(this.samples.length / 2);
    const medRtt = rtts[mid];
    const medOff = offsets[mid];

    if (!this.hasSync) {
      this.rtt = medRtt;
      this.offset = medOff;
      this.hasSync = true;
    } else {
      this.rtt = this.rtt * 0.65 + medRtt * 0.35;
      this.offset = this.offset * 0.7 + medOff * 0.3;
    }
    return { rtt: this.rtt, offset: this.offset, jitter: this.jitter };
  }

  serverNow(clientNowMs = Date.now()) {
    return clientNowMs + this.offset;
  }
}
