// Car specs used by BOTH the server (real physics) and the browser (prediction + garage).
export const CARS = {
  sleigh:  { name: 'Red Sleigh GT', blurb: 'Balanced all-rounder', maxSpeed: 46, accel: 19, turn: 2.0 },
  comet:   { name: 'Comet',         blurb: 'Highest top speed, wider turns', maxSpeed: 50, accel: 17, turn: 1.78 },
  elf:     { name: 'Elf Sprint',    blurb: 'Quick off the line, sharp steering', maxSpeed: 43, accel: 23, turn: 2.2 },
  blizzard:{ name: 'Blizzard 4x4',  blurb: 'Loses less speed in deep snow', maxSpeed: 45, accel: 19, turn: 1.95, snowGrip: 0.72 }
};
export const COLORS = ['#d7263d', '#1b8a5a', '#2667ff', '#f4b400', '#8e44ad', '#ff6b35', '#e8eef5', '#161a22', '#00b3c4', '#ff5fa2'];
export const MIN_PLAYERS = 6;
export const MAX_PLAYERS = 18;
