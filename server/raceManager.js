// Authoritative 60 Hz race loop: high-res scheduling, zero-alloc snapshots, interest management,
// adaptive snapshot rate, physics, collisions, obstacles, boost pads, items, and bots.
import { DEFAULT_MAP, getTrack, pointAt, nearest, nearestGlobal } from '../shared/track.js';
import { CARS, COLLISION_MODES, DEFAULT_COLLISION, OBSTACLE_MODES, DEFAULT_OBSTACLES } from '../shared/cars.js';
import { POWER_MODES, DEFAULT_POWERS, POWER_IDS, POWER_BY_ID, POWERS, rollPower } from '../shared/powers.js';
import {
  COLLISION, OBSTACLES, createState, stepCar, collide, checkObstacles,
  checkBoostPads, checkPowerBoxes, checkCoins, getActivePowerBoxes,
  applyPowerHit, clearPowerStatuses, safeTeleportSwap, getActiveObstacles, isOnIce, DT
} from '../shared/physics.js';
import { encodeSnapshot } from '../shared/snapshotCodec.js';

const COUNTDOWN_MS = 4000;
const FINISH_GRACE_MS = 40000;
const MAX_RACE_MS = 10 * 60000;
const STUCK_MS = 4000;
const AUTO_RESET_MS = 7500;
const RESET_PENALTY_MS = 2000;
const TICK_NS = BigInt(Math.round(DT * 1e9)); // 16,666,667 ns
const MAX_CATCHUP_TICKS = 3;
const FULL_DETAIL_LIMIT = 8;

export class Race {
  constructor(players, laps, emit, onEnd, mapId = DEFAULT_MAP, collisionMode = DEFAULT_COLLISION, obstacleMode = DEFAULT_OBSTACLES, powerMode = DEFAULT_POWERS, emitTo = null) {
    this.track = getTrack(mapId);
    this.laps = Math.max(1, Math.min(10, Number(laps) || 3));
    this.collisionMode = COLLISION_MODES.includes(collisionMode) ? collisionMode : DEFAULT_COLLISION;
    this.obstacleMode = OBSTACLE_MODES.includes(obstacleMode) ? obstacleMode : DEFAULT_OBSTACLES;
    this.powerMode = POWER_MODES.includes(powerMode)
      ? powerMode
      : (powerMode === false ? 'off' : DEFAULT_POWERS);
    this.itemsEnabled = this.powerMode !== 'off';
    this.emit = emit;
    this.emitTo = emitTo;
    this.onEnd = onEnd;
    this.tick = 0;
    this.time = -COUNTDOWN_MS;
    this.lastCount = null;
    this.firstFinish = null;
    this.ended = false;
    this.running = false;
    this.timer = null;

    this.pairCooldowns = new Map();
    this.obsRespawn = new Map();
    this.boxRespawn = new Map();
    this.coinRespawn = new Map();
    this.projectiles = [];
    this.hazards = [];
    this.nextProjId = 1;
    this.nextHazardId = 1;
    this.pendingHits = [];
    this.pendingObsHits = [];
    this.pendingBoxHits = [];
    this.pendingPowerEvents = [];
    this.leaderAttackerId = null;
    this.leaderAttackerStreak = 0;

    // Tick timing & bandwidth telemetry (zero-alloc ring buffer)
    this.avgTickMs = 0;
    this.p99TickMs = 0;
    this._tickSamples = new Float64Array(256);
    this._tickSorted = new Float64Array(256);
    this._tickHead = 0;
    this._tickCount = 0;
    this._lastWarnAt = 0;
    this._bytesWindow = 0;
    this._bytesWindowAt = performance.now();
    this.bytesPerSec = 0;

    const maxLane = this.track.halfWidth * 0.55;
    this.entries = players.map((p, slot) => {
      const state = createState(this.track, slot, p.id);
      state.ghostUntil = COLLISION.ghostStartMs;
      return {
        player: p,
        slot,
        spec: CARS[p.car] || CARS.sleigh,
        state,
        input: { t: 0, s: 0 },
        lastSeq: -1,
        ack: 0,
        netMode: 'auto', // 'high' (30 Hz) | 'auto' (20 Hz) | 'low' (15 Hz)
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
        cachedCurveIdx: -1,
        cachedCurveFactor: 1,
        power: null,
        powerPickedAt: 0,
        lastPowerUsedAt: -Infinity,
        botUseDelayMs: 900,
        powersUsed: 0,
        hitsLanded: 0,
        hitsTaken: 0,
        crashes: 0,
        gifts: 0
      };
    });
    this.byId = new Map(this.entries.map(e => [e.player.id, e]));

    // Pre-allocated scratch buffers (no per-tick allocations)
    const n = this.entries.length;
    this._activeEntries = [];
    this._ranked = [...this.entries];
    this._snapRows = this.entries.map(() => new Array(14));
    this._orderedRows = new Array(n);
    this._distSq = new Float64Array(n);
    this._orderIdx = new Int32Array(n);
    this._encodeScratch = new Uint8Array(64 + n * 24);
  }

  start() {
    this.running = true;
    let lastNs = process.hrtime.bigint();
    let accNs = 0n;

    const loop = () => {
      if (!this.running || this.ended) return;
      try {
        const nowNs = process.hrtime.bigint();
        let deltaNs = nowNs - lastNs;
        lastNs = nowNs;
        if (deltaNs > 250_000_000n) deltaNs = 250_000_000n;
        if (deltaNs < 0n) deltaNs = 0n;
        accNs += deltaNs;

        let caughtUp = 0;
        while (accNs >= TICK_NS && caughtUp < MAX_CATCHUP_TICKS && this.running && !this.ended) {
          accNs -= TICK_NS;
          caughtUp++;
          this.step();
        }
        // Prevent spiral of death if CPU stalled
        if (accNs > TICK_NS * 2n) accNs = TICK_NS;

        if (!this.running || this.ended) return;
        const remainNs = TICK_NS - accNs;
        if (remainNs > 2_500_000n) {
          const delayMs = Math.max(1, Number((remainNs - 1_500_000n) / 1_000_000n));
          this.timer = setTimeout(loop, delayMs);
        } else {
          this.timer = setImmediate(loop);
        }
      } catch (err) {
        console.error('Race loop error:', err);
        if (this.running && !this.ended) this.timer = setTimeout(loop, 16);
      }
    };
    this.timer = setTimeout(loop, 8);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    clearImmediate(this.timer);
    this.timer = null;
    this.projectiles.length = 0;
    this.hazards.length = 0;
  }

  setNetMode(id, mode) {
    const e = this.byId.get(id);
    if (e) e.netMode = mode;
  }

  pushInput(id, msg) {
    const e = this.byId.get(id);
    if (!e || !Array.isArray(msg) || msg.length < 3) return;
    const seq = Number(msg[0]), rawT = Number(msg[1]), rawS = Number(msg[2]);
    if (!Number.isFinite(seq) || !Number.isFinite(rawT) || !Number.isFinite(rawS)) return;
    const iseq = Math.trunc(seq);
    // Ignore stale out-of-order packets unless the client reconnected and reset seq
    if (iseq <= e.lastSeq && e.lastSeq - iseq < 120) return;
    e.lastSeq = iseq;
    e.ack = iseq;
    e.input.t = Math.max(-1, Math.min(1, rawT));
    e.input.s = Math.max(-1, Math.min(1, rawS));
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
    e.power = null;
    clearPowerStatuses(e.state);
    e.wrongWayMs = 0;
    e.stuckMs = 0;
    e.resetCooldownUntil = this.time + 3000;
    if (applyPenalty) e.penaltyMs += RESET_PENALTY_MS;
  }

  getRankOf(id) {
    const ranked = this.ranking();
    const idx = ranked.findIndex(x => x.player.id === id);
    return { rank: idx >= 0 ? idx + 1 : ranked.length, total: ranked.length, ranked };
  }

  syncLapCheckpoints(e) {
    const len = this.track.length;
    const cps = this.track.checkpoints;
    e.lapsDone = Math.max(0, Math.floor(e.state.progress / len));
    const inLap = ((e.state.progress % len) + len) % len;
    let cp = 0;
    while (cp < cps.length && inLap >= cps[cp]) cp++;
    e.cp = cp;
    e.lastSafeProgress = e.lapsDone * len + (cp > 0 ? cps[cp - 1] : 0);
  }

  recordPowerImpact(attackerId, targetEntry, kind, x, z, bypassInvuln = false) {
    if (!targetEntry || targetEntry.gone || targetEntry.finishMs !== null) return null;
    const ranked = this.ranking();
    const isLeader = ranked[0] && ranked[0].player.id === targetEntry.player.id;

    // Leader cannot be hit by more than 2 powers in a row from the same attacker
    if (isLeader && attackerId && attackerId !== targetEntry.player.id) {
      if (this.leaderAttackerId === attackerId && this.leaderAttackerStreak >= POWERS.maxLeaderHitsInRow) {
        return { hit: false, blocked: false, invuln: true };
      }
    }

    const res = applyPowerHit(targetEntry.state, kind, this.time, {
      spec: targetEntry.spec,
      mode: this.powerMode,
      bypassInvuln
    });

    if (res.blocked) {
      this.emit('shieldPop', { id: targetEntry.player.id, by: attackerId, kind, x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10 });
      return res;
    }

    if (res.hit) {
      if (attackerId && attackerId !== targetEntry.player.id) {
        const atk = this.byId.get(attackerId);
        if (atk) atk.hitsLanded++;
        if (isLeader) {
          if (this.leaderAttackerId === attackerId) this.leaderAttackerStreak++;
          else { this.leaderAttackerId = attackerId; this.leaderAttackerStreak = 1; }
        }
      }
      targetEntry.hitsTaken++;
      this.emit('powerHit', {
        id: targetEntry.player.id,
        by: attackerId,
        kind,
        x: Math.round(x * 10) / 10,
        z: Math.round(z * 10) / 10
      });
    }
    return res;
  }

  useItem(id, data = null) {
    const e = this.byId.get(id);
    if (!e || this.powerMode === 'off' || !e.power || e.gone || e.finishMs !== null || this.time < 0) return false;
    if (this.time - e.lastPowerUsedAt < POWERS.useCooldownMs) return false;

    const power = e.power;
    const meta = POWER_BY_ID[power];
    if (!meta) return false;

    const rear = Boolean(data && typeof data === 'object' && data.rear) && meta.rear;
    e.power = null;
    e.lastPowerUsedAt = this.time;
    e.powersUsed++;

    const s = e.state;
    const dirSign = rear ? -1 : 1;
    const chaosDur = this.powerMode === 'chaos' ? POWERS.chaosScale.durationMul : 1;

    this.emit('powerUsed', {
      id,
      power,
      rear,
      x: Math.round(s.x * 10) / 10,
      z: Math.round(s.z * 10) / 10,
      h: Math.round(s.h * 1000) / 1000
    });

    if (power === 'boost') {
      const dur = Math.round(POWERS.effects.boost.durationMs * chaosDur);
      s.boostUntil = Math.max(s.boostUntil, this.time + dur);
      s.v = Math.min(e.spec.maxSpeed + POWERS.effects.boost.bonusSpeed, Math.max(s.v + 9, e.spec.maxSpeed * 0.95));
      return true;
    }

    if (power === 'shield') {
      const dur = Math.round(POWERS.effects.shield.durationMs * chaosDur);
      s.shieldUntil = Math.max(s.shieldUntil, this.time + dur);
      return true;
    }

    if (power === 'rocket') {
      if (this.projectiles.length < POWERS.maxProjectiles) {
        const cfg = POWERS.effects.rocket;
        const fx = Math.sin(s.h) * dirSign;
        const fz = Math.cos(s.h) * dirSign;
        const p = {
          id: this.nextProjId++,
          kind: 'rocket',
          typeIdx: 1,
          ownerId: id,
          targetId: null,
          x: s.x + fx * 3.1,
          z: s.z + fz * 3.1,
          h: Math.atan2(fx, fz),
          speed: cfg.speed,
          radius: cfg.radius,
          idx: s.idx,
          bornAt: this.time,
          expiresAt: this.time + cfg.lifeMs
        };
        this.projectiles.push(p);
        this.emit('projSpawn', [p.id, p.typeIdx, Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10, Math.round(p.h * 1000) / 1000, p.speed, id]);
      }
      return true;
    }

    if (power === 'snowflake') {
      if (this.projectiles.length < POWERS.maxProjectiles) {
        const cfg = POWERS.effects.snowflake;
        let targetId = null;
        let bestProg = cfg.lockRange;
        for (let i = 0; i < this.entries.length; i++) {
          const other = this.entries[i];
          if (other === e || other.gone || other.finishMs !== null) continue;
          const dp = other.state.progress - s.progress;
          if (dp > 1.5 && dp < bestProg) {
            bestProg = dp;
            targetId = other.player.id;
          }
        }
        const fx = Math.sin(s.h), fz = Math.cos(s.h);
        const p = {
          id: this.nextProjId++,
          kind: 'snowflake',
          typeIdx: 2,
          ownerId: id,
          targetId,
          x: s.x + fx * 3.0,
          z: s.z + fz * 3.0,
          h: s.h,
          speed: cfg.speed,
          radius: cfg.radius,
          idx: s.idx,
          bornAt: this.time,
          expiresAt: this.time + cfg.lifeMs
        };
        this.projectiles.push(p);
        this.emit('projSpawn', [p.id, p.typeIdx, Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10, Math.round(p.h * 1000) / 1000, p.speed, id]);
      }
      return true;
    }

    if (power === 'snowballs') {
      const cfg = POWERS.effects.snowballs;
      const baseH = rear ? Math.atan2(-Math.sin(s.h), -Math.cos(s.h)) : s.h;
      for (const angleOff of [-cfg.spreadRad, 0, cfg.spreadRad]) {
        if (this.projectiles.length >= POWERS.maxProjectiles) break;
        const ah = baseH + angleOff;
        const fx = Math.sin(ah), fz = Math.cos(ah);
        const p = {
          id: this.nextProjId++,
          kind: 'snowballs',
          typeIdx: 3,
          ownerId: id,
          targetId: null,
          x: s.x + fx * 2.8,
          z: s.z + fz * 2.8,
          h: ah,
          speed: cfg.speed,
          radius: cfg.radius,
          idx: s.idx,
          bornAt: this.time,
          expiresAt: this.time + cfg.lifeMs
        };
        this.projectiles.push(p);
        this.emit('projSpawn', [p.id, p.typeIdx, Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10, Math.round(p.h * 1000) / 1000, p.speed, id]);
      }
      return true;
    }

    if (power === 'cocoa' || power === 'bomb') {
      if (this.hazards.length >= POWERS.maxHazards) {
        const old = this.hazards.shift();
        if (old) this.emit('hazardRemove', old.id);
      }
      const cfg = POWERS.effects[power];
      const dropDist = power === 'cocoa' ? (rear ? -4.2 : -3.4) : (rear ? -4.4 : -3.4);
      const hx = s.x + Math.sin(s.h) * dropDist;
      const hz = s.z + Math.cos(s.h) * dropDist;
      const hzObj = {
        id: this.nextHazardId++,
        kind: power,
        ownerId: id,
        x: hx,
        z: hz,
        bornAt: this.time,
        armsAt: this.time + (cfg.armMs || 650),
        expiresAt: this.time + Math.round(cfg.lifeMs * chaosDur)
      };
      this.hazards.push(hzObj);
      this.emit('hazardSpawn', { id: hzObj.id, kind: power, x: Math.round(hx * 10) / 10, z: Math.round(hz * 10) / 10 });
      return true;
    }

    if (power === 'blizzard') {
      const range = POWERS.effects.blizzard.range;
      for (let i = 0; i < this.entries.length; i++) {
        const other = this.entries[i];
        if (other === e || other.gone || other.finishMs !== null) continue;
        const dp = other.state.progress - s.progress;
        if (dp > 0 && dp <= range) {
          this.recordPowerImpact(id, other, 'blizzard', other.state.x, other.state.z);
        }
      }
      return true;
    }

    if (power === 'bells') {
      const ahead = [];
      for (let i = 0; i < this.entries.length; i++) {
        const other = this.entries[i];
        if (other === e || other.gone || other.finishMs !== null) continue;
        const dp = other.state.progress - s.progress;
        if (dp > 0 && dp <= POWERS.effects.bells.range) ahead.push({ e: other, dp });
      }
      ahead.sort((a, b) => a.dp - b.dp);
      for (let i = 0; i < Math.min(POWERS.effects.bells.targets, ahead.length); i++) {
        const t = ahead[i].e;
        this.recordPowerImpact(id, t, 'bells', t.state.x, t.state.z, true);
      }
      return true;
    }

    if (power === 'teleport') {
      const ranked = this.ranking();
      const myRankIdx = ranked.indexOf(e);
      if (myRankIdx > 0) {
        const target = ranked[myRankIdx - 1];
        if (target && !target.gone && target.finishMs === null) {
          const allStates = this.entries.filter(x => !x.gone).map(x => x.state);
          safeTeleportSwap(this.track, e.state, target.state, allStates, this.time);
          this.syncLapCheckpoints(e);
          this.syncLapCheckpoints(target);
          e.hitsLanded++;
          this.emit('powerHit', {
            id: target.player.id,
            by: id,
            kind: 'teleport',
            x: Math.round(e.state.x * 10) / 10,
            z: Math.round(e.state.z * 10) / 10
          });
        }
      }
      return true;
    }

    return true;
  }

  stepProjectiles() {
    if (!this.projectiles.length) return;
    const active = this._activeEntries;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      if (this.time >= p.expiresAt) {
        this.projectiles.splice(i, 1);
        this.emit('projRemove', { id: p.id, reason: 'expire', x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10 });
        continue;
      }

      if (p.kind === 'snowflake' && p.targetId) {
        const target = this.byId.get(p.targetId);
        if (target && !target.gone && target.finishMs === null) {
          const want = Math.atan2(target.state.x - p.x, target.state.z - p.z);
          const diff = Math.atan2(Math.sin(want - p.h), Math.cos(want - p.h));
          const maxTurn = POWERS.effects.snowflake.turnRate * DT;
          p.h += Math.max(-maxTurn, Math.min(maxTurn, diff));
        }
      }

      p.x += Math.sin(p.h) * p.speed * DT;
      p.z += Math.cos(p.h) * p.speed * DT;
      p.idx = nearest(this.track, p.x, p.z, p.idx);
      const cp = this.track.pts[p.idx];
      const lat = Math.abs((p.x - cp.x) * cp.nx + (p.z - cp.z) * cp.nz);
      if (lat > this.track.wall) {
        this.projectiles.splice(i, 1);
        this.emit('projRemove', { id: p.id, reason: 'wall', x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10 });
        continue;
      }

      const ownerGrace = this.time - p.bornAt < 300;
      const hitRSq = (p.radius + 1.15) ** 2;
      let hitTarget = null;
      for (let j = 0; j < active.length; j++) {
        const c = active[j];
        if (ownerGrace && c.player.id === p.ownerId) continue;
        if (c.state.ghostUntil && this.time < c.state.ghostUntil) continue;
        const dx = c.state.x - p.x, dz = c.state.z - p.z;
        if (dx * dx + dz * dz <= hitRSq) {
          hitTarget = c;
          break;
        }
      }
      if (hitTarget) {
        this.recordPowerImpact(p.ownerId, hitTarget, p.kind, p.x, p.z);
        this.projectiles.splice(i, 1);
        this.emit('projRemove', { id: p.id, reason: 'hit', x: Math.round(p.x * 10) / 10, z: Math.round(p.z * 10) / 10 });
      }
    }
  }

  stepHazards() {
    if (!this.hazards.length) return;
    const active = this._activeEntries;
    for (let i = this.hazards.length - 1; i >= 0; i--) {
      const hz = this.hazards[i];
      if (this.time >= hz.expiresAt) {
        this.hazards.splice(i, 1);
        if (hz.kind === 'bomb') {
          this.detonateBomb(hz);
        }
        this.emit('hazardRemove', { id: hz.id, kind: hz.kind, x: Math.round(hz.x * 10) / 10, z: Math.round(hz.z * 10) / 10 });
        continue;
      }
      if (this.time < hz.armsAt) continue;

      const trigR = hz.kind === 'bomb' ? POWERS.effects.bomb.triggerRadius : POWERS.effects.cocoa.radius;
      const trigRSq = trigR * trigR;
      let triggered = false;
      for (let j = 0; j < active.length; j++) {
        const c = active[j];
        if (c.player.id === hz.ownerId && this.time - hz.bornAt < 1100) continue;
        if (c.state.ghostUntil && this.time < c.state.ghostUntil) continue;
        const dx = c.state.x - hz.x, dz = c.state.z - hz.z;
        if (dx * dx + dz * dz <= trigRSq) {
          if (hz.kind === 'bomb') {
            this.detonateBomb(hz);
            triggered = true;
            break;
          } else {
            this.recordPowerImpact(hz.ownerId, c, 'cocoa', hz.x, hz.z);
            triggered = true;
            break;
          }
        }
      }
      if (triggered) {
        this.hazards.splice(i, 1);
        this.emit('hazardRemove', { id: hz.id, kind: hz.kind, x: Math.round(hz.x * 10) / 10, z: Math.round(hz.z * 10) / 10 });
      }
    }
  }

  detonateBomb(hz) {
    const rSq = POWERS.effects.bomb.blastRadius ** 2;
    const active = this._activeEntries;
    for (let i = 0; i < active.length; i++) {
      const c = active[i];
      if (c.state.ghostUntil && this.time < c.state.ghostUntil) continue;
      const dx = c.state.x - hz.x, dz = c.state.z - hz.z;
      if (dx * dx + dz * dz <= rSq) {
        this.recordPowerImpact(hz.ownerId, c, 'bomb', hz.x, hz.z);
      }
    }
  }

  drop(id) {
    const e = this.byId.get(id);
    if (e) {
      e.gone = true;
      e.input.t = 0;
      e.input.s = 0;
      e.power = null;
      clearPowerStatuses(e.state);
      for (let i = this.hazards.length - 1; i >= 0; i--) {
        if (this.hazards[i].ownerId === id) {
          const old = this.hazards.splice(i, 1)[0];
          this.emit('hazardRemove', { id: old.id, kind: old.kind, x: Math.round(old.x * 10) / 10, z: Math.round(old.z * 10) / 10 });
        }
      }
    }
  }

  leadHumanProgress() {
    let best = null;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e.player.bot && !e.gone) {
        if (best === null || e.state.progress > best) best = e.state.progress;
      }
    }
    return best;
  }

  botInput(e, humanLead) {
    const s = e.state;
    const pts = this.track.pts;
    const p = pts[s.idx] || pts[0];
    const lat = (s.x - p.x) * p.nx + (s.z - p.z) * p.nz;

    let avoidTarget = 0;
    let closestAhead = 24;
    for (let i = 0; i < this.entries.length; i++) {
      const other = this.entries[i];
      if (other === e || other.gone || other.finishMs !== null) continue;
      const dProg = other.state.progress - s.progress;
      if (dProg <= 1.5 || dProg >= closestAhead) continue;
      if (other.state.v >= s.v + 2) continue;
      const op = pts[other.state.idx] || p;
      const oLat = (other.state.x - op.x) * op.nx + (other.state.z - op.z) * op.nz;
      if (Math.abs(oLat - lat) < 3.4) {
        closestAhead = dProg;
        avoidTarget = oLat >= lat ? -3.4 : 3.4;
      }
    }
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

    // Cache upcoming track curvature + ice check per track sample index
    if (e.cachedCurveIdx !== s.idx) {
      e.cachedCurveIdx = s.idx;
      const count = this.track.count;
      const hNear = pts[(s.idx + 2) % count].heading;
      let sharp = 0;
      for (const stepOff of [9, 17, 26]) {
        const bend = pts[(s.idx + stepOff) % count].heading - hNear;
        const absB = Math.abs(Math.atan2(Math.sin(bend), Math.cos(bend)));
        if (absB > sharp) sharp = absB;
      }
      const iceAhead = isOnIce(this.track, s.progress + 10) || isOnIce(this.track, s.progress + 34);
      e.cachedCurveFactor = (1 - Math.min(0.55, sharp * 0.36)) * (iceAhead ? 0.84 : 1);
    }

    const recoveryFactor = Math.abs(diff) > 0.65 || Math.abs(s.vl) > 3.5 ? 0.72 : 1;
    let catchUp = 1;
    if (humanLead !== null) {
      const gap = humanLead - s.progress;
      if (gap > 90) catchUp = 1.07;
      else if (gap < -90) catchUp = 0.94;
    }

    const target = e.spec.maxSpeed * e.skill * e.cachedCurveFactor * recoveryFactor * catchUp;

    if (e.power && this.time - e.powerPickedAt > e.botUseDelayMs && this.time - e.lastPowerUsedAt >= 2600) {
      // Defend with Shield immediately when an enemy projectile is closing in
      let threatClose = false;
      for (let i = 0; i < this.projectiles.length; i++) {
        const pr = this.projectiles[i];
        if (pr.ownerId === e.player.id) continue;
        if ((pr.x - s.x) ** 2 + (pr.z - s.z) ** 2 < 28 * 28) { threatClose = true; break; }
      }
      // Check if an opponent is close ahead or close behind for rear-fire / hazard drops
      let aheadDist = Infinity, rearDist = Infinity;
      for (let i = 0; i < this.entries.length; i++) {
        const other = this.entries[i];
        if (other === e || other.gone || other.finishMs !== null) continue;
        const dp = other.state.progress - s.progress;
        if (dp > 2 && dp < aheadDist) aheadDist = dp;
        if (dp < -2 && -dp < rearDist) rearDist = -dp;
      }

      if (e.power === 'shield' && (threatClose || rearDist < 32)) {
        this.useItem(e.player.id);
      } else if ((e.power === 'boost' || e.power === 'teleport') && Math.abs(diff) < 0.25) {
        this.useItem(e.player.id);
      } else if ((e.power === 'blizzard' || e.power === 'bells') && aheadDist < 58) {
        this.useItem(e.player.id);
      } else if (e.power === 'snowflake' && aheadDist < 120) {
        this.useItem(e.player.id);
      } else if ((e.power === 'rocket' || e.power === 'snowballs')) {
        if (aheadDist < 42) this.useItem(e.player.id, { rear: false });
        else if (rearDist < 26) this.useItem(e.player.id, { rear: true });
      } else if ((e.power === 'cocoa' || e.power === 'bomb') && (rearDist < 34 || aheadDist < 12)) {
        this.useItem(e.player.id);
      } else if (this.time - e.powerPickedAt > 7500) {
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

  recordTickCost(costMs) {
    this._tickSamples[this._tickHead] = costMs;
    this._tickHead = (this._tickHead + 1) & 255;
    if (this._tickCount < 256) this._tickCount++;
    this.avgTickMs = this.avgTickMs === 0 ? costMs : this.avgTickMs * 0.94 + costMs * 0.06;

    if (this.tick % 60 === 0 && this._tickCount > 0) {
      const len = this._tickCount;
      for (let i = 0; i < len; i++) this._tickSorted[i] = this._tickSamples[i];
      this._tickSorted.subarray(0, len).sort();
      this.p99TickMs = this._tickSorted[Math.min(len - 1, Math.floor(len * 0.99))];

      const now = performance.now();
      const dtSec = (now - this._bytesWindowAt) / 1000;
      if (dtSec >= 0.5) {
        this.bytesPerSec = this._bytesWindow / dtSec;
        this._bytesWindow = 0;
        this._bytesWindowAt = now;
      }
      if ((this.avgTickMs > 2.0 || this.p99TickMs > 8.0) && now - this._lastWarnAt > 1000) {
        this._lastWarnAt = now;
        console.warn(`[Race tick budget] avg=${this.avgTickMs.toFixed(2)}ms p99=${this.p99TickMs.toFixed(2)}ms`);
      }
    }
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

      if (this.powerMode !== 'off') {
        const box = checkPowerBoxes(this.track, e.state, this.time, this.boxRespawn, this.powerMode);
        if (box) {
          const respawnMs = this.powerMode === 'chaos' ? POWERS.chaosBoxRespawnMs : POWERS.boxRespawnMs;
          if (!e.power) {
            const { rank, total } = this.getRankOf(e.player.id);
            e.power = rollPower(rank, total, this.powerMode);
            e.powerPickedAt = this.time;
            e.botUseDelayMs = 800 + Math.random() * 1400;
            this.pendingBoxHits.push({ id: box.id, carId: e.player.id, power: e.power, respawnMs });
          } else {
            e.state.coinCount = Math.min(POWERS.coinTarget, (e.state.coinCount || 0) + 1);
            this.pendingBoxHits.push({ id: box.id, carId: e.player.id, power: null, coin: e.state.coinCount, respawnMs });
          }
        }
        const coin = checkCoins(this.track, e.state, this.time, this.coinRespawn);
        if (coin) {
          this.emit('coinGot', { id: coin.id, carId: e.player.id, coins: e.state.coinCount, respawnMs: POWERS.coinRespawnMs });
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
      this.stepProjectiles();
      this.stepHazards();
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

    this.dispatchSnapshots();

    if (this.tick % 3 === 0) {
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
        this.emit('powerGot', this.pendingBoxHits.slice(0, 8));
        this.emit('boxHit', this.pendingBoxHits.slice(0, 8));
        this.pendingBoxHits.length = 0;
      }
      if (this.projectiles.length) {
        const syncList = this.projectiles.map(p => [
          p.id, p.typeIdx,
          Math.round(p.x * 10) / 10, Math.round(p.z * 10) / 10,
          Math.round(p.h * 1000) / 1000, p.speed
        ]);
        this.emit('projSync', syncList);
      }
    }

    this.recordTickCost(performance.now() - tStart);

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

  fillSnapshotRows() {
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const s = e.state;
      const wrong = e.wrongWayMs > 600 ? 1 : 0;
      const canReset = (e.wrongWayMs >= STUCK_MS || e.stuckMs >= STUCK_MS) && this.time >= e.resetCooldownUntil ? 2 : 0;
      const ice = (isOnIce(this.track, s.idx * this.track.step) || s.iceUntil > this.time) ? 4 : 0;
      const ghost = (s.ghostUntil && this.time < s.ghostUntil) ? 8 : 0;
      const scrape = s.wallScrape > 0.1 ? 16 : 0;
      const slowed = s.slowUntil > this.time ? 32 : 0;
      const boost = s.boostUntil > this.time ? 64 : 0;
      const shield = s.shieldUntil > this.time ? 128 : 0;
      const frozen = s.freezeUntil > this.time ? 8192 : 0;
      const stunned = s.stunUntil > this.time ? 16384 : 0;
      const blinded = s.blindUntil > this.time ? 32768 : 0;
      const flags = wrong | canReset | ice | ghost | scrape | slowed | boost | shield | frozen | stunned | blinded;
      const itemIdx = e.power ? (POWER_BY_ID[e.power]?.index || 0) : 0;
      const row = this._snapRows[i];
      row[0] = e.player.id;
      row[1] = s.x;
      row[2] = s.z;
      row[3] = s.h;
      row[4] = s.v;
      row[5] = s.steer;
      row[6] = s.progress;
      row[7] = e.finishMs;
      row[8] = e.ack;
      row[9] = e.gone ? 1 : 0;
      row[10] = flags;
      row[11] = s.vl || 0;
      row[12] = itemIdx;
      row[13] = e.slot;
    }
  }

  encodeGlobal() {
    this.fillSnapshotRows();
    const snap = {
      tick: this.tick,
      time: Math.round(this.time),
      endsIn: this.firstFinish === null ? null : Math.max(0, Math.round(FINISH_GRACE_MS - (this.time - this.firstFinish))),
      tickMs: this.avgTickMs,
      cars: this._snapRows
    };
    const encoded = encodeSnapshot(snap, this.entries.length, 0, this._encodeScratch);
    return encoded.slice();
  }

  encodeForEntry(viewer) {
    const n = this.entries.length;
    const vx = viewer.state.x, vz = viewer.state.z;
    for (let i = 0; i < n; i++) {
      const s = this.entries[i].state;
      const dx = s.x - vx, dz = s.z - vz;
      this._distSq[i] = i === viewer.slot ? -1 : dx * dx + dz * dz;
      this._orderIdx[i] = i;
    }
    // Partial selection sort for the nearest FULL_DETAIL_LIMIT cars (zero allocations)
    const fullCount = Math.min(FULL_DETAIL_LIMIT, n);
    for (let i = 0; i < fullCount; i++) {
      let best = i;
      for (let j = i + 1; j < n; j++) {
        if (this._distSq[this._orderIdx[j]] < this._distSq[this._orderIdx[best]]) best = j;
      }
      if (best !== i) {
        const tmp = this._orderIdx[i];
        this._orderIdx[i] = this._orderIdx[best];
        this._orderIdx[best] = tmp;
      }
    }
    for (let i = 0; i < n; i++) {
      this._orderedRows[i] = this._snapRows[this._orderIdx[i]];
    }
    const snap = {
      tick: this.tick,
      time: Math.round(this.time),
      endsIn: this.firstFinish === null ? null : Math.max(0, Math.round(FINISH_GRACE_MS - (this.time - this.firstFinish))),
      tickMs: this.avgTickMs,
      cars: this._orderedRows
    };
    const encoded = encodeSnapshot(snap, fullCount, n - fullCount, this._encodeScratch);
    return encoded.slice();
  }

  dispatchSnapshots() {
    const t = this.tick;
    const do30 = t % 2 === 0;
    const do20 = t % 3 === 0;
    const do15 = t % 4 === 0;
    if (!do30 && !do20 && !do15) return;

    let filled = false;
    if (!this.emitTo) {
      if (do20) {
        const buf = this.encodeGlobal();
        this._bytesWindow += buf.byteLength;
        this.emit('snapshot', buf);
      }
      return;
    }

    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.player.bot || !e.player.connected) continue;
      const send = e.netMode === 'high' ? do30 : e.netMode === 'low' ? do15 : do20;
      if (!send) continue;
      if (!filled) { this.fillSnapshotRows(); filled = true; }
      const buf = this.encodeForEntry(e);
      this._bytesWindow += buf.byteLength;
      this.emitTo(e.player.id, 'snapshot', buf, true);
    }
  }

  updateLaps() {
    const cps = this.track.checkpoints;
    const len = this.track.length;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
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
        e.state.coinCount = 0;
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
    this.fillSnapshotRows();
    this.ranking();
    return {
      tick: this.tick,
      time: Math.round(this.time),
      endsIn: this.firstFinish === null ? null : Math.max(0, Math.round(FINISH_GRACE_MS - (this.time - this.firstFinish))),
      tickMs: Math.round(this.avgTickMs * 100) / 100,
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
      gifts: e.gifts,
      powersUsed: e.powersUsed,
      hitsLanded: e.hitsLanded,
      hitsTaken: e.hitsTaken
    }));
  }
}
