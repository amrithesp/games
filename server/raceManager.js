// One race: authoritative physics, collisions, obstacles, boost pads, items, ghosting, checkpoints, bots, and rankings.
import { DEFAULT_MAP, getTrack, pointAt, nearestGlobal } from '../shared/track.js';
import { CARS, ITEMS, COLLISION_MODES, DEFAULT_COLLISION, OBSTACLE_MODES, DEFAULT_OBSTACLES } from '../shared/cars.js';
import {
  COLLISION, OBSTACLES, createState, stepCar, collide, checkObstacles,
  checkBoostPads, checkItemBoxes, applyItemHit, getActiveObstacles, isOnIce, DT
} from '../shared/physics.js';

const COUNTDOWN_MS = 4000;
const FINISH_GRACE_MS = 40000;   // time allowed after the winner crosses the line
const MAX_RACE_MS = 10 * 60000;
const STUCK_MS = 4000;
const AUTO_RESET_MS = 7500;
const RESET_PENALTY_MS = 2000;

export class Race {
  constructor(players, laps, emit, onEnd, mapId = DEFAULT_MAP, collisionMode = DEFAULT_COLLISION, obstacleMode = DEFAULT_OBSTACLES, itemsEnabled = true) {
    this.track = getTrack(mapId);
    this.laps = Math.max(1, Math.min(10, Number(laps) || 3));
    this.collisionMode = COLLISION_MODES.includes(collisionMode) ? collisionMode : DEFAULT_COLLISION;
    this.obstacleMode = OBSTACLE_MODES.includes(obstacleMode) ? obstacleMode : DEFAULT_OBSTACLES;
    this.itemsEnabled = Boolean(itemsEnabled);
    this.emit = emit;
    this.onEnd = onEnd;
    this.tick = 0;
    this.time = -COUNTDOWN_MS;
    this.lastCount = null;
    this.firstFinish = null;
    this.ended = false;
    this.pairCooldowns = new Map();
    this.obsRespawn = new Map();
    this.boxRespawn = new Map();
    this.pendingHits = [];
    this.pendingObsHits = [];
    this.pendingBoxHits = [];
    this.pendingItemEvents = [];
    this.avgTickMs = 0;

    const maxLane = this.track.halfWidth * 0.55;
    this.entries = players.map((p, slot) => {
      const state = createState(this.track, slot, p.id);
      state.ghostUntil = COLLISION.ghostStartMs;
      return {
        player: p,
        slot,
        spec: CARS[p.car] || CARS.sleigh,
        state,
        queue: [],
        input: { t: 0, s: 0 },
        ack: 0,
        finishMs: null,
        lapStart: 0,
        lapsDone: 0,
        cp: 0,
        lastSafeProgress: 0,
        penaltyMs: 0,
        wrongWayMs: 0,
        stuckMs: 0,
        resetCooldownUntil: 0,
        lastWallHitAt: -Infinity,
        bestLapMs: null,
        gone: false,
        skill: 0.85 + Math.random() * 0.12,
        lane: Math.max(-maxLane, Math.min(maxLane, ((slot % 5) - 2) * 2.5)),
        avoidLane: 0,
        item: null,
        itemPickedAt: 0,
        crashes: 0,
        gifts: 0
      };
    });
    this.byId = new Map(this.entries.map(e => [e.player.id, e]));
    this._activeEntries = [];
    this._ranked = [...this.entries];
    this._snapRows = this.entries.map(() => new Array(13));
  }

  start() {
    let last = performance.now(), acc = 0;
    this.timer = setInterval(() => {
      try {
        const now = performance.now();
        acc += Math.min(250, Math.max(0, now - last));
        last = now;
        while (acc >= DT * 1000 && this.timer) {
          acc -= DT * 1000;
          this.step();
        }
      } catch (err) {
        console.error('Race loop error:', err);
      }
    }, 8);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  pushInput(id, msg) {
    const e = this.byId.get(id);
    if (!e || !Array.isArray(msg) || msg.length < 3) return;
    const seq = Number(msg[0]), rawT = Number(msg[1]), rawS = Number(msg[2]);
    if (!Number.isFinite(seq) || !Number.isFinite(rawT) || !Number.isFinite(rawS)) return;
    const t = Math.max(-1, Math.min(1, rawT));
    const s = Math.max(-1, Math.min(1, rawS));
    e.queue.push({ seq: Math.trunc(seq), t, s });
    // One input is consumed per server tick, so flooding cannot make a car faster.
    if (e.queue.length > 10) e.queue.splice(0, e.queue.length - 3);
  }

  requestReset(id) {
    const e = this.byId.get(id);
    if (!e || e.gone || e.finishMs !== null || this.time < 0) return false;
    if (this.time < e.resetCooldownUntil) return false;
    if (e.wrongWayMs < STUCK_MS && e.stuckMs < STUCK_MS) return false;
    this.resetEntryToTrack(e, true);
    return true;
  }

  resetEntryToTrack(e, applyPenalty) {
    const targetDist = Math.max(0, e.lastSafeProgress);
    const pt = pointAt(this.track, targetDist, 0);
    e.state.x = pt.x;
    e.state.z = pt.z;
    e.state.h = pt.heading;
    e.state.v = 0;
    e.state.vl = 0;
    e.state.spin = 0;
    e.state.steer = 0;
    e.state.driftCharge = 0;
    e.state.idx = nearestGlobal(this.track, pt.x, pt.z);
    const p = this.track.pts[e.state.idx];
    e.state.along = (e.state.x - p.x) * p.tx + (e.state.z - p.z) * p.tz;
    e.state.progress = targetDist;
    e.state.ghostUntil = this.time + COLLISION.ghostResetMs;
    e.wrongWayMs = 0;
    e.stuckMs = 0;
    e.resetCooldownUntil = this.time + 3000;
    if (applyPenalty) e.penaltyMs += RESET_PENALTY_MS;
  }

  useItem(id) {
    const e = this.byId.get(id);
    if (!e || !this.itemsEnabled || !e.item || e.gone || e.finishMs !== null || this.time < 0) return false;
    const item = e.item;
    e.item = null;

    if (item === 'jingle') {
      e.state.boostUntil = Math.max(e.state.boostUntil, this.time + 1600);
      e.state.v = Math.min(e.spec.maxSpeed + 12, e.state.v + 9);
      this.pendingItemEvents.push({ item, from: id, to: id, x: Math.round(e.state.x), z: Math.round(e.state.z), blocked: 0 });
      return true;
    }

    if (item === 'shield') {
      e.state.shieldUntil = this.time + 6000;
      this.pendingItemEvents.push({ item, from: id, to: id, x: Math.round(e.state.x), z: Math.round(e.state.z), blocked: 0 });
      return true;
    }

    // Candy Rocket / Snowball: find nearest active car ahead on track
    let target = null;
    let bestAhead = item === 'rocket' ? 140 : 75;
    for (const other of this.entries) {
      if (other === e || other.gone || other.finishMs !== null) continue;
      const d = other.state.progress - e.state.progress;
      if (d > 2 && d < bestAhead) {
        bestAhead = d;
        target = other;
      }
    }
    if (target) {
      const res = applyItemHit(target.state, item, this.time);
      this.pendingItemEvents.push({
        item,
        from: id,
        to: target.player.id,
        x: Math.round(target.state.x),
        z: Math.round(target.state.z),
        blocked: res.blocked ? 1 : 0
      });
    } else {
      this.pendingItemEvents.push({ item, from: id, to: null, x: Math.round(e.state.x), z: Math.round(e.state.z), blocked: 0 });
    }
    return true;
  }

  drop(id) {
    const e = this.byId.get(id);
    if (e) {
      e.gone = true;
      e.queue = [];
      e.input = { t: 0, s: 0 };
    }
  }

  leadHumanProgress() {
    let best = null;
    for (const e of this.entries) {
      if (!e.player.bot && !e.gone) {
        if (best === null || e.state.progress > best) best = e.state.progress;
      }
    }
    return best;
  }

  botInput(e, humanLead) {
    const s = e.state;
    const p = this.track.pts[s.idx] || this.track.pts[0];
    const lat = (s.x - p.x) * p.nx + (s.z - p.z) * p.nz;

    // Gentle avoidance offset when a slower car or upcoming obstacle is ahead
    let avoidTarget = 0;
    let closestAhead = 24;
    for (const other of this.entries) {
      if (other === e || other.gone || other.finishMs !== null) continue;
      const dProg = other.state.progress - s.progress;
      if (dProg <= 1.5 || dProg >= closestAhead) continue;
      if (other.state.v >= s.v + 2) continue;
      const op = this.track.pts[other.state.idx] || p;
      const oLat = (other.state.x - op.x) * op.nx + (other.state.z - op.z) * op.nz;
      if (Math.abs(oLat - lat) < 3.4) {
        closestAhead = dProg;
        avoidTarget = oLat >= lat ? -3.4 : 3.4;
      }
    }
    // Check upcoming road obstacles (higher-skill bots dodge more reliably)
    if (this.obstacleMode !== 'off') {
      const obsList = getActiveObstacles(this.track, this.obstacleMode);
      const carLapDist = ((s.idx * this.track.step) % this.track.length + this.track.length) % this.track.length;
      const reactDist = 14 + e.skill * 16;
      for (let i = 0; i < obsList.length; i++) {
        const o = obsList[i];
        const readyAt = this.obsRespawn.get(o.id);
        if (readyAt && this.time < readyAt) continue;
        let dAhead = o.d - carLapDist;
        if (dAhead < 0) dAhead += this.track.length;
        if (dAhead > 1 && dAhead < reactDist && dAhead < closestAhead) {
          const clearance = (OBSTACLES.types[o.type]?.radius || 1.5) + 1.8;
          if (Math.abs(o.lat - lat) < clearance) {
            closestAhead = dAhead;
            avoidTarget = o.lat >= 0 ? -Math.max(3.8, o.lat + 1.2) : Math.max(3.8, -o.lat + 1.2);
          }
        }
      }
    }
    e.avoidLane += (avoidTarget - e.avoidLane) * 0.22;

    const maxBotLane = this.track.halfWidth * 0.7;
    const baseLane = Math.abs(lat) > this.track.halfWidth * 0.85 ? 0 : e.lane;
    const lane = Math.max(-maxBotLane, Math.min(maxBotLane, baseLane + e.avoidLane));

    const look = 11 + Math.max(0, s.v) * 0.34;
    const aim = pointAt(this.track, s.progress + look, lane);
    const want = Math.atan2(aim.x - s.x, aim.z - s.z);
    const diff = Math.atan2(Math.sin(want - s.h), Math.cos(want - s.h));

    const hNear = pointAt(this.track, s.progress + 4).heading;
    let sharp = 0;
    for (const d of [18, 34, 52]) {
      const bend = pointAt(this.track, s.progress + d).heading - hNear;
      sharp = Math.max(sharp, Math.abs(Math.atan2(Math.sin(bend), Math.cos(bend))));
    }
    const iceAhead = isOnIce(this.track, s.progress + 10) || isOnIce(this.track, s.progress + 34);
    const iceFactor = iceAhead ? 0.84 : 1;
    const recoveryFactor = Math.abs(diff) > 0.65 || Math.abs(s.vl) > 3.5 ? 0.72 : 1;

    // Bot-only catch-up rubber-banding (never affects human players)
    let catchUp = 1;
    if (humanLead !== null) {
      const gap = humanLead - s.progress;
      if (gap > 90) catchUp = 1.07;
      else if (gap < -90) catchUp = 0.94;
    }

    const target = e.spec.maxSpeed * e.skill * (1 - Math.min(0.55, sharp * 0.36)) * iceFactor * recoveryFactor * catchUp;

    // Bot item usage after holding an item for >= 1.2s
    if (e.item && this.time - e.itemPickedAt > 1200) {
      if (e.item === 'jingle' || e.item === 'shield' || closestAhead < 22) {
        this.useItem(e.player.id);
      }
    }

    return {
      t: s.v < target ? 1 : (s.v > target + 5 ? -1 : 0),
      s: Math.max(-1, Math.min(1, diff * 2.9))
    };
  }

  updateHealth(e) {
    const s = e.state;
    const p = this.track.pts[s.idx] || this.track.pts[0];
    const align = Math.cos(s.h - p.heading);
    const forwardVel = (Math.sin(s.h) * p.tx + Math.cos(s.h) * p.tz) * s.v;
    const wrong = align < -0.45 || forwardVel < -2.5;
    e.wrongWayMs = wrong ? e.wrongWayMs + DT * 1000 : 0;

    const trying = e.player.bot || Math.abs(e.input.t) > 0.1;
    if (Math.abs(s.v) < 1.8 && trying) e.stuckMs += DT * 1000;
    else e.stuckMs = Math.max(0, e.stuckMs - DT * 2000);

    if (e.player.bot && (e.wrongWayMs >= STUCK_MS || e.stuckMs >= STUCK_MS)) {
      this.resetEntryToTrack(e, false);
    } else if (!e.player.bot && (e.wrongWayMs >= AUTO_RESET_MS || e.stuckMs >= AUTO_RESET_MS)) {
      this.resetEntryToTrack(e, true);
    }
  }

  queueHit(ids, strength, x, z, isWall) {
    const r1 = v => Math.round(v * 10) / 10;
    const r2 = v => Math.round(v * 100) / 100;
    this.pendingHits.push({ ids, s: r2(strength), x: r1(x), z: r1(z), w: isWall ? 1 : 0 });
  }

  step() {
    if (this.ended) return;
    const tStart = performance.now();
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
    const activeEntries = this._activeEntries;
    activeEntries.length = 0;
    const humanLead = racing ? this.leadHumanProgress() : null;

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.queue.length) { const q = e.queue.shift(); e.input = q; e.ack = q.seq; }
      if (!racing || e.gone) continue;
      let input = e.input;
      if (e.player.bot) input = this.botInput(e, humanLead);
      else if (!e.player.connected) input = { t: 0, s: 0 };
      if (e.finishMs !== null) input = { t: e.state.v > 8 ? -1 : 0, s: this.botInput(e, null).s };
      stepCar(this.track, e.state, input, e.spec, DT, this.time);

      const obsHit = checkObstacles(this.track, e.state, e.spec, this.time, this.obstacleMode, this.obsRespawn);
      if (obsHit) {
        if (obsHit.obs.type === 'gift') e.gifts++;
        else if (!obsHit.blocked && obsHit.obs.type !== 'ice') e.crashes++;
        this.pendingObsHits.push({
          id: obsHit.obs.id,
          type: obsHit.obs.type,
          carId: e.player.id,
          x: Math.round(obsHit.x * 10) / 10,
          z: Math.round(obsHit.z * 10) / 10,
          respawnAt: this.obsRespawn.get(obsHit.obs.id) || 0,
          blocked: obsHit.blocked ? 1 : 0
        });
      }

      checkBoostPads(this.track, e.state, e.spec, this.time);

      if (this.itemsEnabled && !e.item && e.finishMs === null) {
        const box = checkItemBoxes(this.track, e.state, this.time, this.boxRespawn);
        if (box) {
          e.item = ITEMS[Math.floor(Math.random() * ITEMS.length)];
          e.itemPickedAt = this.time;
          this.pendingBoxHits.push({ id: box.id, carId: e.player.id, item: e.item });
        }
      }

      if (e.state.wallHit >= 0.14 && this.time - e.lastWallHitAt > 160) {
        e.lastWallHitAt = this.time;
        if (e.state.wallHit > 0.35) e.crashes++;
        this.queueHit([e.player.id], e.state.wallHit, e.state.x, e.state.z, true);
      }
      if (e.finishMs === null) {
        this.updateHealth(e);
        if (e.finishMs === null && !e.gone) activeEntries.push(e);
      }
    }
    if (racing) {
      collide(activeEntries, {
        track: this.track,
        dt: DT,
        mode: this.collisionMode,
        timeMs: this.time,
        pairCooldowns: this.pairCooldowns,
        onHit: ({ a, b, x, z, strength }) => {
          if (strength > 0.45) {
            const ea = this.byId.get(a.id), eb = this.byId.get(b.id);
            if (ea) ea.crashes++;
            if (eb) eb.crashes++;
          }
          this.queueHit([a.id, b.id], strength, x, z, false);
        }
      });
      this.updateLaps();
    }
    if (this.tick % 3 === 0) {
      this.emit('snapshot', this.snapshot());
      if (this.pendingHits.length) {
        this.pendingHits.sort((a, b) => b.s - a.s);
        this.emit('hit', this.pendingHits.slice(0, 6));
        this.pendingHits.length = 0;
      }
      if (this.pendingObsHits.length) {
        this.emit('obsHit', this.pendingObsHits.slice(0, 6));
        this.pendingObsHits.length = 0;
      }
      if (this.pendingBoxHits.length) {
        this.emit('boxHit', this.pendingBoxHits.slice(0, 6));
        this.pendingBoxHits.length = 0;
      }
      if (this.pendingItemEvents.length) {
        this.emit('itemEvent', this.pendingItemEvents.slice(0, 6));
        this.pendingItemEvents.length = 0;
      }
    }

    const stepCost = performance.now() - tStart;
    this.avgTickMs = this.avgTickMs === 0 ? stepCost : this.avgTickMs * 0.92 + stepCost * 0.08;

    let remaining = 0;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.gone && e.finishMs === null) remaining++;
    }
    if (racing && (!remaining || this.time > MAX_RACE_MS ||
        (this.firstFinish !== null && this.time - this.firstFinish > FINISH_GRACE_MS))) {
      this.ended = true;
      this.stop();
      this.onEnd(this.results());
    }
  }

  updateLaps() {
    const cps = this.track.checkpoints;
    const len = this.track.length;
    for (const e of this.entries) {
      if (e.finishMs !== null || e.gone) continue;
      while (e.cp < cps.length) {
        const target = e.lapsDone * len + cps[e.cp];
        if (e.state.progress >= target) {
          e.lastSafeProgress = target;
          e.cp++;
        } else break;
      }
      if (e.cp === cps.length && e.state.progress >= (e.lapsDone + 1) * len) {
        const lap = this.time - e.lapStart;
        e.lapStart = this.time;
        e.lapsDone++;
        e.cp = 0;
        e.lastSafeProgress = e.lapsDone * len;
        e.bestLapMs = e.bestLapMs === null ? Math.round(lap) : Math.min(e.bestLapMs, Math.round(lap));
        if (e.lapsDone >= this.laps) {
          e.finishMs = Math.round(this.time) + e.penaltyMs;
          if (this.firstFinish === null) this.firstFinish = this.time;
        }
      }
    }
  }

  ranking() {
    return this._ranked.sort((a, b) => {
      if (a.finishMs !== null || b.finishMs !== null) {
        const diff = (a.finishMs ?? Infinity) - (b.finishMs ?? Infinity);
        if (diff !== 0) return diff;
      }
      if (a.gone !== b.gone) return a.gone ? 1 : -1;
      const progDiff = b.state.progress - a.state.progress;
      if (Math.abs(progDiff) > 1e-6) return progDiff;
      return a.slot - b.slot;
    });
  }

  snapshot() {
    const r2 = v => Math.round(v * 100) / 100;
    const r1 = v => Math.round(v * 10) / 10;
    const ranked = this.ranking();
    for (let i = 0; i < ranked.length; i++) {
      const e = ranked[i];
      const s = e.state;
      const wrong = e.wrongWayMs > 600 ? 1 : 0;
      const canReset = (e.wrongWayMs >= STUCK_MS || e.stuckMs >= STUCK_MS) && this.time >= e.resetCooldownUntil ? 2 : 0;
      const ice = (isOnIce(this.track, s.idx * this.track.step) || s.iceUntil > this.time) ? 4 : 0;
      const ghost = (s.ghostUntil && this.time < s.ghostUntil) ? 8 : 0;
      const scrape = s.wallScrape > 0.1 ? 16 : 0;
      const slowed = s.slowUntil > this.time ? 32 : 0;
      const boost = s.boostUntil > this.time ? 64 : 0;
      const shield = s.shieldUntil > this.time ? 128 : 0;
      const flags = wrong | canReset | ice | ghost | scrape | slowed | boost | shield;
      const itemIdx = e.item ? ITEMS.indexOf(e.item) + 1 : 0;
      const row = this._snapRows[i];
      row[0] = e.player.id;
      row[1] = r2(s.x);
      row[2] = r2(s.z);
      row[3] = r2(s.h);
      row[4] = r1(s.v);
      row[5] = r1(s.steer);
      row[6] = r1(s.progress);
      row[7] = e.finishMs;
      row[8] = e.ack;
      row[9] = e.gone ? 1 : 0;
      row[10] = flags;
      row[11] = r1(s.vl || 0);
      row[12] = itemIdx;
    }
    return {
      time: Math.round(this.time),
      endsIn: this.firstFinish === null ? null : Math.max(0, Math.round(FINISH_GRACE_MS - (this.time - this.firstFinish))),
      tickMs: r2(this.avgTickMs),
      // ranking order: [id, x, z, heading, speed, steer, progress, finishMs, ackSeq, gone, flags, vl, itemIdx]
      cars: this._snapRows
    };
  }

  results() {
    return this.ranking().map((e, i) => ({
      id: e.player.id,
      name: e.player.name,
      car: e.player.car,
      color: e.player.color,
      bot: e.player.bot,
      position: i + 1,
      totalMs: e.finishMs,
      bestLapMs: e.bestLapMs,
      laps: this.laps,
      crashes: e.crashes,
      gifts: e.gifts
    }));
  }
}
