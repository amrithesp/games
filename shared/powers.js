// Centralized configuration & weight tables for the 10-power kart system.
// Shared between server (authoritative simulation) and client (HUD, prediction, visuals).

export const POWER_MODES = ['off', 'normal', 'chaos'];
export const DEFAULT_POWERS = 'normal';

export const POWER_LIST = [
  { id: 'rocket',    icon: '🚀', name: 'Candy Rocket',     kind: 'attack', rear: true,  desc: 'Fires forward or backward, spinning out the target' },
  { id: 'snowflake', icon: '❄️', name: 'Homing Snowflake', kind: 'attack', rear: false, desc: 'Locks onto the car ahead and freezes it' },
  { id: 'snowballs', icon: '☃️', name: 'Triple Snowballs', kind: 'attack', rear: true,  desc: 'Fires 3 fast snowballs in a spread' },
  { id: 'cocoa',     icon: '☕', name: 'Cocoa Slick',      kind: 'hazard', rear: true,  desc: 'Drops a slippery hot-cocoa puddle' },
  { id: 'bomb',      icon: '💣', name: 'Jingle Bomb',      kind: 'hazard', rear: true,  desc: 'Arms after 1s and blasts nearby cars' },
  { id: 'blizzard',  icon: '🌨️', name: 'Blizzard Blast',   kind: 'attack', rear: false, desc: 'Freezing shockwave slows cars ahead' },
  { id: 'shield',    icon: '🛡️', name: "Santa's Shield",   kind: 'defense',rear: false, desc: 'Blocks the next attack for 8 seconds' },
  { id: 'boost',     icon: '⚡', name: 'Reindeer Boost',   kind: 'speed',  rear: false, desc: 'Strong 2.5s top-speed and accel burst' },
  { id: 'bells',     icon: '🔔', name: 'Sleigh Bells',     kind: 'attack', rear: false, desc: 'Flashes & dazzles the 3 cars ahead' },
  { id: 'teleport',  icon: '✨', name: 'Magic Teleport',   kind: 'speed',  rear: false, desc: 'Swaps safely with the car ahead' }
];

export const POWER_IDS = POWER_LIST.map(p => p.id);
export const POWER_BY_ID = Object.fromEntries(POWER_LIST.map((p, i) => [p.id, { ...p, index: i + 1 }]));

export const POWERS = {
  boxRespawnMs: 5000,
  chaosBoxRespawnMs: 2800,
  coinRespawnMs: 6000,
  coinTarget: 10,             // 10 candy coins per lap grants combo speed bonus
  coinBonusSpeed: 2.6,        // +m/s top speed bonus after reaching coinTarget
  coinMagnetRadius: 2.6,
  boxRadius: 2.35,
  useCooldownMs: 400,         // minimum 0.4 s between uses
  invulnMs: 1500,             // stun/hit invulnerability window (no endless chain-stuns)
  maxLeaderHitsInRow: 2,      // same attacker cannot hit leader more than 2x in a row
  minSpeedAfterHit: 9.0,      // floor speed (m/s)
  maxProjectiles: 40,
  maxHazards: 32,

  effects: {
    rocket:    { speed: 78, lifeMs: 3200, radius: 1.9, slowRatio: 0.50, durationMs: 1200, spin: 0.92 },
    snowflake: { speed: 56, lifeMs: 5000, radius: 2.1, turnRate: 2.2, slowRatio: 0.44, durationMs: 1500, lockRange: 130 },
    snowballs: { speed: 68, lifeMs: 2200, radius: 1.5, spreadRad: 0.16, slowRatio: 0.24, durationMs: 600, spin: 0.28 },
    cocoa:     { lifeMs: 12000, radius: 2.7, durationMs: 1000, spin: 0.85 },
    bomb:      { armMs: 1000, lifeMs: 15000, triggerRadius: 3.1, blastRadius: 7.5, slowRatio: 0.38, durationMs: 1100, launchLateral: 6.5 },
    blizzard:  { range: 60, durationMs: 1500, slowRatio: 0.42 },
    shield:    { durationMs: 8000 },
    boost:     { durationMs: 2500, bonusSpeed: 13, accelMul: 1.6 },
    bells:     { targets: 3, range: 110, durationMs: 2000 },
    teleport:  { safeClearance: 2.8 }
  },

  chaosScale: {
    durationMul: 1.2,
    strengthMul: 1.15
  },

  // Position-based catch-up luck table (front: top 25%, mid: 25..65%, back: bottom 35%)
  // Blizzard is reserved for the last 3 racers; Teleport is reserved for the back half.
  weights: {
    front: {
      rocket: 10, snowflake: 8, snowballs: 22, cocoa: 24, bomb: 20,
      blizzard: 0, shield: 30, boost: 12, bells: 8, teleport: 0
    },
    mid: {
      rocket: 20, snowflake: 18, snowballs: 18, cocoa: 14, bomb: 14,
      blizzard: 0, shield: 16, boost: 22, bells: 14, teleport: 0
    },
    back: {
      rocket: 20, snowflake: 22, snowballs: 10, cocoa: 5, bomb: 6,
      blizzard: 18, shield: 10, boost: 30, bells: 16, teleport: 14
    }
  }
};

/**
 * Picks a weighted power ID based on normalised race position (`rank` 1..`total`).
 * Respects front/back restrictions (Blizzard only for last 3; Teleport only for back half).
 */
export function rollPower(rank, total, mode = 'normal', rng = Math.random) {
  const n = Math.max(1, total);
  const pos = Math.max(1, Math.min(n, rank));
  const frac = n <= 1 ? 0.5 : (pos - 1) / (n - 1);
  const tier = frac <= 0.25 ? 'front' : frac <= 0.65 ? 'mid' : 'back';
  const base = POWERS.weights[tier];

  const isLastThree = pos > n - 3;
  const isBackHalf = pos > Math.ceil(n / 2);

  let sum = 0;
  const eligible = [];
  for (let i = 0; i < POWER_IDS.length; i++) {
    const id = POWER_IDS[i];
    if (id === 'blizzard' && !isLastThree) continue;
    if (id === 'teleport' && !isBackHalf) continue;
    let w = base[id] || 0;
    if (mode === 'chaos' && (id === 'rocket' || id === 'blizzard' || id === 'bomb' || id === 'teleport')) {
      w *= 1.35;
    }
    if (w > 0) {
      sum += w;
      eligible.push([id, sum]);
    }
  }
  if (!eligible.length) return 'boost';
  const r = rng() * sum;
  for (let i = 0; i < eligible.length; i++) {
    if (r <= eligible[i][1]) return eligible[i][0];
  }
  return eligible[eligible.length - 1][0];
}
