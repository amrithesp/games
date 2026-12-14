// Race records. Uses SQLite (built into Node 22.13+); falls back to a JSON file on older Node.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
mkdirSync(dir, { recursive: true });

let impl;
try {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(dir, 'records.sqlite'));
  db.exec(`CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY, room TEXT, name TEXT, car TEXT, position INTEGER,
    laps INTEGER, total_ms INTEGER, best_lap_ms INTEGER, raced_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
  const insert = db.prepare('INSERT INTO results (room,name,car,position,laps,total_ms,best_lap_ms) VALUES (?,?,?,?,?,?,?)');
  const best = db.prepare('SELECT name, car, best_lap_ms FROM results WHERE best_lap_ms IS NOT NULL ORDER BY best_lap_ms LIMIT 5');
  impl = {
    kind: 'sqlite',
    save: r => insert.run(r.room, r.name, r.car, r.position, r.laps, r.totalMs, r.bestLapMs),
    bestLaps: () => best.all().map(r => ({ name: r.name, car: r.car, bestLapMs: r.best_lap_ms }))
  };
} catch {
  const file = join(dir, 'records.json');
  let rows = [];
  try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  impl = {
    kind: 'json',
    save: r => { rows.push(r); writeFileSync(file, JSON.stringify(rows)); },
    bestLaps: () => rows.filter(r => r.bestLapMs).sort((a, b) => a.bestLapMs - b.bestLapMs).slice(0, 5)
      .map(({ name, car, bestLapMs }) => ({ name, car, bestLapMs }))
  };
}
export const database = impl;
