// Car specs used by BOTH the server (real physics) and the browser (prediction + garage).
export const CARS = {
  sleigh:      { name: 'Red Sleigh GT',       blurb: 'Balanced all-rounder',                      maxSpeed: 46, accel: 19,   turn: 2.0,  length: 4.2, width: 2.3, mass: 1.0  },
  comet:       { name: 'Comet',               blurb: 'High top speed, wider turns',               maxSpeed: 50, accel: 17,   turn: 1.78, length: 4.8, width: 2.2, mass: 1.05 },
  elf:         { name: 'Elf Sprint',          blurb: 'Quick off the line, light frame',           maxSpeed: 43, accel: 23,   turn: 2.2,  length: 3.5, width: 2.1, mass: 0.82 },
  blizzard:    { name: 'Blizzard 4x4',        blurb: 'Heavyweight, wins snow & bumps',            maxSpeed: 45, accel: 19,   turn: 1.95, length: 4.1, width: 2.4, mass: 1.38, snowGrip: 0.72 },
  rocket:      { name: 'Reindeer Rocket',     blurb: 'Blistering top speed, wide turns, light',   maxSpeed: 52, accel: 17.5, turn: 1.68, length: 4.9, width: 2.0, mass: 0.78 },
  gingerbread: { name: 'Gingerbread Buggy',   blurb: 'Great grip & accel, modest top speed',      maxSpeed: 42, accel: 24,   turn: 2.28, length: 3.7, width: 2.2, mass: 0.90, snowGrip: 0.62 },
  snowmobile:  { name: 'Snowmobile Express',  blurb: 'No off-road snow penalty, slower on road',  maxSpeed: 42, accel: 20,   turn: 2.05, length: 4.0, width: 2.0, mass: 0.88, snowGrip: 1.0  },
  monster:     { name: "Santa's Monster Sled",blurb: 'Heavy tank: shrugs off hits & obstacles',   maxSpeed: 46, accel: 15.5, turn: 1.82, length: 4.5, width: 2.6, mass: 1.65, snowGrip: 0.78, obstacleResist: 0.35 }
};

export const COLORS = ['#d7263d', '#1b8a5a', '#2667ff', '#f4b400', '#8e44ad', '#ff6b35', '#e8eef5', '#161a22', '#00b3c4', '#ff5fa2'];
export const MIN_PLAYERS = 6;
export const MAX_PLAYERS = 18;

export const COLLISION_MODES = ['off', 'light', 'full'];
export const DEFAULT_COLLISION = 'full';

export const OBSTACLE_MODES = ['off', 'few', 'many'];
export const DEFAULT_OBSTACLES = 'few';

export const WEATHER_MODES = ['auto', 'light', 'blizzard', 'aurora'];
export const DEFAULT_WEATHER = 'auto';

import { POWER_IDS, POWER_MODES, DEFAULT_POWERS } from './powers.js';

export { POWER_MODES, DEFAULT_POWERS };
export const ITEMS = POWER_IDS;
export const EMOTES = ['Merry Christmas!', 'GG!', 'Oops!'];
