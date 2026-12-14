// One race: authoritative physics, laps, finish times and rankings.
import { TRACK, pointAt } from '../shared/track.js';
import { CARS } from '../shared/cars.js';
import { createState, stepCar, collide, DT } from '../shared/physics.js';

const COUNTDOWN_MS = 4000;
const FINISH_GRACE_MS = 40000;   // time allowed after the winner crosses the line
const MAX_RACE_MS = 10 * 60000;

export class Race {
  constructor(players, laps, emit, onEnd) {
    this.laps = laps;
    this.emit = emit;
    this.onEnd = onEnd;
    this.tick = 0;
    this.time = -COUNTDOWN_MS;
    this.lastCount = null;
    this.firstFinish = null;
    this.entries = players.map((p, slot) => ({
      player: p, slot, spec: CARS[p.car], state: createState(slot),
      queue: [], input: { t: 0, s: 0 }, ack: 0,
      finishMs: null, lapStart: 0, lapsDone: 0, bestLapMs: null, gone: false,
      skill: 0.84 + Math.random() * 0.13, lane: ((slot % 5) - 2) * 2.6
    }));
    this.byId = new Map(this.entries.map(e => [e.player.id, e]));
  }

  start() {
    let last = performance.now(), acc = 0;
    this.timer = setInterval(() => {
      const now = performance.now();
      acc += Math.min(250, now - last);
      last = now;
      while (acc >= DT * 1000 && this.timer) { acc -= DT * 1000; this.step(); }
    }, 8);
  }

  stop() { clearInterval(this.timer); this.timer = null; }

  pushInput(id, msg) {
    const e = this.byId.get(id);
    if (!e || !Array.isArray(msg)) return;
    const [seq, t, s] = msg.map(Number);
    if (![seq, t, s].every(Number.isFinite)) return;
    e.queue.push({ seq, t, s });
    // One input is consumed per server tick, so flooding cannot make a car faster.
    if (e.queue.length > 10) e.queue.splice(0, e.queue.length - 3);
  }

  drop(id) {
    const e = this.byId.get(id);
    if (e) { e.gone = true; e.queue = []; e.input = { t: 0, s: 0 }; }
  }

  botInput(e) {
    const s = e.state;
    const look = 10 + Math.max(0, s.v) * 0.35;
    const aim = pointAt(s.progress + look, e.lane);
    const want = Math.atan2(aim.x - s.x, aim.z - s.z);
    const diff = Math.atan2(Math.sin(want - s.h), Math.cos(want - s.h));
    const bend = pointAt(s.progress + 40).heading - pointAt(s.progress + 8).heading;
    const sharp = Math.abs(Math.atan2(Math.sin(bend), Math.cos(bend)));
    const target = e.spec.maxSpeed * e.skill * (1 - Math.min(0.42, sharp * 0.32));
    return { t: s.v < target ? 1 : (s.v > target + 6 ? -1 : 0), s: Math.max(-1, Math.min(1, diff * 2.8)) };
  }

  step() {
    this.time += DT * 1000;
    this.tick++;
    if (this.time < 0) {
      const n = Math.ceil(-this.time / 1000);
      if (n <= 3 && n !== this.lastCount) { this.lastCount = n; this.emit('count', n); }
    } else if (this.lastCount !== 0) {
      this.lastCount = 0;
      this.emit('count', 0);
    }

    const racing = this.time >= 0;
    for (const e of this.entries) {
      if (e.queue.length) { const q = e.queue.shift(); e.input = q; e.ack = q.seq; }
      if (!racing || e.gone) continue;
      let input = e.input;
      if (e.player.bot) input = this.botInput(e);
      else if (!e.player.connected) input = { t: 0, s: 0 };
      if (e.finishMs !== null) input = { t: e.state.v > 8 ? -1 : 0, s: this.botInput(e).s };
      stepCar(e.state, input, e.spec);
    }
    if (racing) {
      collide(this.entries.filter(e => !e.gone && e.finishMs === null).map(e => e.state));
      this.updateLaps();
    }
    if (this.tick % 3 === 0) this.emit('snapshot', this.snapshot());

    const active = this.entries.filter(e => !e.gone && e.finishMs === null);
    if (racing && (!active.length || this.time > MAX_RACE_MS ||
        (this.firstFinish !== null && this.time - this.firstFinish > FINISH_GRACE_MS))) {
      this.stop();
      this.onEnd(this.results());
    }
  }

  updateLaps() {
    for (const e of this.entries) {
      if (e.finishMs !== null || e.gone) continue;
      if (e.state.progress >= (e.lapsDone + 1) * TRACK.length) {
        const lap = this.time - e.lapStart;
        e.lapStart = this.time;
        e.lapsDone++;
        e.bestLapMs = e.bestLapMs === null ? Math.round(lap) : Math.min(e.bestLapMs, Math.round(lap));
        if (e.lapsDone >= this.laps) {
          e.finishMs = Math.round(this.time);
          if (this.firstFinish === null) this.firstFinish = this.time;
        }
      }
    }
  }

  ranking() {
    return [...this.entries].sort((a, b) => {
      if (a.finishMs !== null || b.finishMs !== null) return (a.finishMs ?? Infinity) - (b.finishMs ?? Infinity);
      if (a.gone !== b.gone) return a.gone ? 1 : -1;
      return b.state.progress - a.state.progress;
    });
  }

  snapshot() {
    const r = v => Math.round(v * 1000) / 1000;
    return {
      time: Math.round(this.time),
      endsIn: this.firstFinish === null ? null : Math.max(0, Math.round(FINISH_GRACE_MS - (this.time - this.firstFinish))),
      // ranking order: [id, x, z, heading, speed, steer, progress, finishMs, ackSeq, gone]
      cars: this.ranking().map(e => {
        const s = e.state;
        return [e.player.id, r(s.x), r(s.z), r(s.h), r(s.v), r(s.steer), r(s.progress), e.finishMs, e.ack, e.gone ? 1 : 0];
      })
    };
  }

  results() {
    return this.ranking().map((e, i) => ({
      id: e.player.id, name: e.player.name, car: e.player.car, color: e.player.color, bot: e.player.bot,
      position: i + 1, totalMs: e.finishMs, bestLapMs: e.bestLapMs, laps: this.laps
    }));
  }
}
