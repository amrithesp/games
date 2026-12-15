// Race records. Uses SQLite (built into Node 22.13+); falls back to a JSON file on older Node.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_MAP, MAPS } from '../shared/track.js';

const dir = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
mkdirSync(dir, { recursive: true });

const cleanMap = m => (Object.hasOwn(MAPS, m) ? m : DEFAULT_MAP);

let impl;
try {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'records.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY, room TEXT, map TEXT DEFAULT 'village', name TEXT, car TEXT, position INTEGER,
    laps INTEGER, total_ms INTEGER, best_lap_ms INTEGER, raced_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
  // Safe migration for existing databases created before per-map records existed.
  const cols = db.prepare('PRAGMA table_info(results)').all();
  if (!cols.some(c => c.name === 'map')) {
    db.exec(`ALTER TABLE results ADD COLUMN map TEXT DEFAULT 'village'`);
  }
  db.exec(`CREATE TABLE IF NOT EXISTS profiles (
    name TEXT PRIMARY KEY, xp INTEGER DEFAULT 0, races INTEGER DEFAULT 0,
    wins INTEGER DEFAULT 0, achievements TEXT DEFAULT '[]')`);
  const insert = db.prepare('INSERT INTO results (room,map,name,car,position,laps,total_ms,best_lap_ms) VALUES (?,?,?,?,?,?,?,?)');
  const getProf = db.prepare('SELECT name, xp, races, wins, achievements FROM profiles WHERE name = ?');
  const upsertProf = db.prepare(`INSERT INTO profiles (name, xp, races, wins, achievements) VALUES (?,?,?,?,?)
    ON CONFLICT(name) DO UPDATE SET xp=excluded.xp, races=excluded.races, wins=excluded.wins, achievements=excluded.achievements`);
  const bestByMap = db.prepare(`SELECT name, car, best_lap_ms, COALESCE(map, 'village') AS map
    FROM results WHERE best_lap_ms IS NOT NULL AND COALESCE(map, 'village') = ? ORDER BY best_lap_ms LIMIT 5`);
  const bestAll = db.prepare(`SELECT name, car, best_lap_ms, COALESCE(map, 'village') AS map
    FROM results WHERE best_lap_ms IS NOT NULL ORDER BY best_lap_ms LIMIT 5`);
  impl = {
    kind: 'sqlite',
    save: r => insert.run(r.room, cleanMap(r.map), r.name, r.car, r.position, r.laps, r.totalMs, r.bestLapMs),
    getProfile: name => {
      const row = getProf.get(String(name || 'Racer'));
      if (!row) return { name: String(name || 'Racer'), xp: 0, level: 1, races: 0, wins: 0, achievements: [] };
      const ach = JSON.parse(row.achievements || '[]');
      return { name: row.name, xp: row.xp, level: 1 + Math.floor(row.xp / 150), races: row.races, wins: row.wins, achievements: ach };
    },
    awardRace: (name, { won = false, podium = false, clean = false, gifts = 0, hitsLanded = 0, hitsTaken = 0 } = {}) => {
      const cur = impl.getProfile(name);
      const earned = new Set(cur.achievements);
      const added = [];
      const unlock = id => { if (!earned.has(id)) { earned.add(id); added.push(id); } };
      unlock('First Race');
      if (won) unlock('First Win');
      if (podium) unlock('Podium Finish');
      if (clean) unlock('No Crashes');
      if (gifts >= 2) unlock('Gift Collector');
      if (hitsLanded >= 3) unlock('Sharpshooter');
      if (hitsTaken === 0 && clean) unlock('Untouchable');
      const xpGain = 40 + (won ? 60 : podium ? 30 : 0) + (clean ? 25 : 0) + gifts * 10 + hitsLanded * 10;
      const nextXp = cur.xp + xpGain;
      const nextRaces = cur.races + 1;
      const nextWins = cur.wins + (won ? 1 : 0);
      const achList = [...earned];
      upsertProf.run(cur.name, nextXp, nextRaces, nextWins, JSON.stringify(achList));
      return { name: cur.name, xp: nextXp, xpGain, level: 1 + Math.floor(nextXp / 150), races: nextRaces, wins: nextWins, achievements: achList, newAchievements: added };
    },
    bestLaps: mapId => {
      if (mapId && Object.hasOwn(MAPS, mapId)) {
        return bestByMap.all(mapId).map(r => ({ name: r.name, car: r.car, bestLapMs: r.best_lap_ms, map: r.map }));
      }
      if (mapId === 'all') {
        const out = {};
        for (const id of Object.keys(MAPS)) {
          out[id] = bestByMap.all(id).map(r => ({ name: r.name, car: r.car, bestLapMs: r.best_lap_ms, map: r.map }));
        }
        return out;
      }
      return bestAll.all().map(r => ({ name: r.name, car: r.car, bestLapMs: r.best_lap_ms, map: r.map }));
    }
  };
} catch {
  const file = join(dir, 'records.json');
  const profFile = join(dir, 'profiles.json');
  let rows = [];
  let profiles = {};
  try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  try { profiles = JSON.parse(readFileSync(profFile, 'utf8')); } catch { /* first run */ }
  impl = {
    kind: 'json',
    save: r => { rows.push({ ...r, map: cleanMap(r.map) }); writeFileSync(file, JSON.stringify(rows)); },
    getProfile: name => {
      const k = String(name || 'Racer');
      const p = profiles[k] || { name: k, xp: 0, races: 0, wins: 0, achievements: [] };
      return { ...p, level: 1 + Math.floor(p.xp / 150) };
    },
    awardRace: (name, { won = false, podium = false, clean = false, gifts = 0, hitsLanded = 0, hitsTaken = 0 } = {}) => {
      const cur = impl.getProfile(name);
      const earned = new Set(cur.achievements);
      const added = [];
      const unlock = id => { if (!earned.has(id)) { earned.add(id); added.push(id); } };
      unlock('First Race');
      if (won) unlock('First Win');
      if (podium) unlock('Podium Finish');
      if (clean) unlock('No Crashes');
      if (gifts >= 2) unlock('Gift Collector');
      if (hitsLanded >= 3) unlock('Sharpshooter');
      if (hitsTaken === 0 && clean) unlock('Untouchable');
      const xpGain = 40 + (won ? 60 : podium ? 30 : 0) + (clean ? 25 : 0) + gifts * 10 + hitsLanded * 10;
      const next = { name: cur.name, xp: cur.xp + xpGain, races: cur.races + 1, wins: cur.wins + (won ? 1 : 0), achievements: [...earned] };
      profiles[cur.name] = next;
      writeFileSync(profFile, JSON.stringify(profiles));
      return { ...next, xpGain, level: 1 + Math.floor(next.xp / 150), newAchievements: added };
    },
    bestLaps: mapId => {
      const pick = list => list.filter(r => r.bestLapMs).sort((a, b) => a.bestLapMs - b.bestLapMs).slice(0, 5)
        .map(({ name, car, bestLapMs, map }) => ({ name, car, bestLapMs, map: map || DEFAULT_MAP }));
      if (mapId && Object.hasOwn(MAPS, mapId)) {
        return pick(rows.filter(r => (r.map || DEFAULT_MAP) === mapId));
      }
      if (mapId === 'all') {
        const out = {};
        for (const id of Object.keys(MAPS)) out[id] = pick(rows.filter(r => (r.map || DEFAULT_MAP) === id));
        return out;
      }
      return pick(rows);
    }
  };
}
export const database = impl;
