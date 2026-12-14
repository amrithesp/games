// Rooms, lobby membership and the race rules (6-18 players, host-only start, no late joining).
import { randomInt, randomUUID } from 'node:crypto';
import { CARS, COLORS, MIN_PLAYERS, MAX_PLAYERS, COLLISION_MODES, DEFAULT_COLLISION, OBSTACLE_MODES, DEFAULT_OBSTACLES, WEATHER_MODES, DEFAULT_WEATHER, EMOTES } from '../shared/cars.js';
import { DEFAULT_MAP, MAPS } from '../shared/track.js';
import { Race } from './raceManager.js';
import { database } from './database.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BOT_NAMES = ['Rudolph', 'Frosty', 'Jingle', 'Tinsel', 'Cocoa', 'Pudding', 'Holly', 'Nutmeg', 'Biscuit',
  'Mittens', 'Sprout', 'Cracker', 'Ginger', 'Snowdrop', 'Marzipan', 'Pinecone', 'Sparkle', 'Toffee'];

export const GRACE_MS = Number(process.env.RECONNECT_MS || 30000);
const ALLOW_BOTS = process.env.ALLOW_BOTS !== '0';

export class RoomManager {
  constructor(io) { this.io = io; this.rooms = new Map(); }

  cleanName(name) {
    return String(name ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) || 'Racer';
  }

  newPlayer(profile, extra = {}) {
    return {
      id: randomUUID().slice(0, 8), token: randomUUID(), name: this.cleanName(profile?.name),
      car: Object.hasOwn(CARS, profile?.car) ? profile.car : 'sleigh',
      color: COLORS.includes(profile?.color) ? profile.color : COLORS[0],
      ready: false, bot: false, connected: true, socketId: null, dropTimer: null, ...extra
    };
  }

  publicRoom(room) {
    return {
      code: room.code, status: room.status, hostId: room.hostId, laps: room.laps, map: room.map,
      collision: room.collision, obstacles: room.obstacles, weather: room.weather, items: room.items, botsAllowed: ALLOW_BOTS,
      min: MIN_PLAYERS, max: MAX_PLAYERS,
      players: room.players.map(({ id, name, car, color, ready, bot, connected }) => ({ id, name, car, color, ready, bot, connected }))
    };
  }

  broadcast(room) { this.io.to(room.code).emit('room', this.publicRoom(room)); }

  attach(socket, room, player) {
    player.socketId = socket.id;
    player.connected = true;
    clearTimeout(player.dropTimer);
    socket.join(room.code);
    socket.data.code = room.code;
    socket.data.playerId = player.id;
  }

  session(room, player) {
    return { success: true, playerId: player.id, token: player.token, room: this.publicRoom(room) };
  }

  context(socket) {
    const room = this.rooms.get(socket.data.code);
    const player = room?.players.find(p => p.id === socket.data.playerId);
    return room && player ? { room, player } : {};
  }

  create(socket, profile) {
    this.leave(socket);
    let code;
    do code = Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    while (this.rooms.has(code));
    const player = this.newPlayer(profile);
    const room = { code, status: 'waiting', hostId: player.id, laps: 3, map: DEFAULT_MAP, collision: DEFAULT_COLLISION, obstacles: DEFAULT_OBSTACLES, weather: DEFAULT_WEATHER, items: true, players: [player], race: null, results: null };
    this.rooms.set(code, room);
    this.attach(socket, room, player);
    return this.session(room, player);
  }

  join(socket, data) {
    const code = String(data?.code ?? '').trim().toUpperCase();
    const room = this.rooms.get(code);
    if (!room) return fail('Room not found');
    if (room.status !== 'waiting') return fail('Race already started');
    if (room.players.length >= MAX_PLAYERS) {
      // A practice bot gives up its seat to a real person.
      const bot = room.players.findLast(p => p.bot);
      if (!bot) return fail('Room is full');
      room.players.splice(room.players.indexOf(bot), 1);
    }
    this.leave(socket);
    const player = this.newPlayer(data);
    room.players.push(player);
    this.attach(socket, room, player);
    this.broadcast(room);
    return this.session(room, player);
  }

  rejoin(socket, data) {
    const room = this.rooms.get(String(data?.code ?? ''));
    const player = room?.players.find(p => !p.bot && p.token === data?.token);
    if (!player) return fail('Session expired');
    this.attach(socket, room, player);
    this.broadcast(room);
    return { ...this.session(room, player), results: room.results };
  }

  update(socket, data) {
    const { room, player } = this.context(socket);
    if (!room || room.status !== 'waiting') return fail('Not in a lobby');
    if (Object.hasOwn(CARS, data?.car)) player.car = data.car;
    if (COLORS.includes(data?.color)) player.color = data.color;
    if (typeof data?.ready === 'boolean') player.ready = data.ready;
    if (room.hostId === player.id && [1, 2, 3, 5].includes(data?.laps)) room.laps = data.laps;
    if (room.hostId === player.id && Object.hasOwn(MAPS, data?.map)) room.map = data.map;
    if (room.hostId === player.id && COLLISION_MODES.includes(data?.collision)) room.collision = data.collision;
    if (room.hostId === player.id && OBSTACLE_MODES.includes(data?.obstacles)) room.obstacles = data.obstacles;
    if (room.hostId === player.id && WEATHER_MODES.includes(data?.weather)) room.weather = data.weather;
    if (room.hostId === player.id && typeof data?.items === 'boolean') room.items = data.items;
    this.broadcast(room);
    return { success: true };
  }

  hostOnly(socket) {
    const { room, player } = this.context(socket);
    if (!room) return { error: fail('Room not found') };
    if (room.hostId !== player.id) return { error: fail('Only the host can do that') };
    return { room };
  }

  fillBots(socket, remove) {
    const { room, error } = this.hostOnly(socket);
    if (error) return error;
    if (room.status !== 'waiting') return fail('Race already started');
    if (remove) room.players = room.players.filter(p => !p.bot);
    else {
      if (!ALLOW_BOTS) return fail('Bots are disabled on this server');
      // First press fills to the minimum of 6; each later press adds one more.
      const target = Math.min(MAX_PLAYERS, Math.max(MIN_PLAYERS, room.players.length + 1));
      while (room.players.length < target) {
        const used = new Set(room.players.map(p => p.name));
        const name = BOT_NAMES.map(n => `${n} (bot)`).find(n => !used.has(n)) || `Bot ${room.players.length}`;
        const carKeys = Object.keys(CARS);
        room.players.push(this.newPlayer({
          car: carKeys[randomInt(carKeys.length)], color: COLORS[randomInt(COLORS.length)]
        }, { name, bot: true, ready: true }));
      }
    }
    this.broadcast(room);
    return { success: true };
  }

  start(socket) {
    const { room, error } = this.hostOnly(socket);
    if (error) return error;
    if (room.status !== 'waiting') return fail('Race already started');
    // Anyone who is currently disconnected is not taken into the race.
    const racers = room.players.filter(p => p.connected);
    if (racers.length < MIN_PLAYERS) return fail(`At least ${MIN_PLAYERS} players required`);
    room.players.filter(p => !p.connected).forEach(p => clearTimeout(p.dropTimer));
    room.players = racers;
    room.status = 'racing';
    room.results = null;
    room.race = new Race(room.players, room.laps,
      (event, payload) => this.io.to(room.code).emit(event, payload),
      results => this.finish(room, results),
      room.map,
      room.collision,
      room.obstacles,
      room.items);
    this.broadcast(room);
    this.io.to(room.code).emit('raceStarting', {
      laps: room.laps, map: room.map, collision: room.collision, obstacles: room.obstacles,
      weather: room.weather, items: room.items,
      grid: room.players.map(p => p.id), first: room.race.snapshot()
    });
    room.race.start();
    return { success: true };
  }

  finish(room, results) {
    room.status = 'results';
    room.results = results;
    room.race = null;
    for (const r of results) {
      if (r.bot || r.totalMs === null) continue;
      try {
        database.save({ ...r, room: room.code, map: room.map });
        const xpRes = database.awardRace(r.name, {
          won: r.position === 1,
          podium: r.position <= 3,
          clean: r.crashes === 0,
          gifts: r.gifts || 0
        });
        const player = room.players.find(p => p.id === r.id);
        if (player?.socketId) this.io.to(player.socketId).emit('xpUpdate', xpRes);
      } catch (err) { console.error('Could not save record:', err.message); }
    }
    this.broadcast(room);
    this.io.to(room.code).emit('results', results);
  }

  playAgain(socket) {
    const { room, error } = this.hostOnly(socket);
    if (error) return error;
    if (room.status !== 'results') return fail('Race is not over');
    room.status = 'waiting';
    room.results = null;
    room.players.forEach(p => { p.ready = p.bot; });
    this.broadcast(room);
    return { success: true };
  }

  input(socket, msg) {
    const { room, player } = this.context(socket);
    room?.race?.pushInput(player.id, msg);
  }

  resetCar(socket) {
    const { room, player } = this.context(socket);
    if (!room?.race) return fail('Not in a race');
    return { success: room.race.requestReset(player.id) };
  }

  useItem(socket) {
    const { room, player } = this.context(socket);
    if (!room?.race) return fail('Not in a race');
    return { success: room.race.useItem(player.id) };
  }

  emote(socket, idx) {
    const { room, player } = this.context(socket);
    if (!room) return fail('Not in a room');
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0 || i >= EMOTES.length) return fail('Invalid emote');
    const now = Date.now();
    if (now - (player.lastEmoteAt || 0) < 2500) return fail('Slow down');
    player.lastEmoteAt = now;
    this.io.to(room.code).emit('emote', { id: player.id, idx: i, text: EMOTES[i] });
    return { success: true };
  }

  passHost(room) {
    const next = room.players.find(p => !p.bot && p.connected);
    if (next) room.hostId = next.id;
  }

  leave(socket) {
    const { room, player } = this.context(socket);
    if (!room) return;
    socket.leave(room.code);
    socket.data.code = socket.data.playerId = null;
    this.remove(room, player);
  }

  /** A dropped connection keeps its seat for a short while so the player can come back. */
  disconnect(socket) {
    const { room, player } = this.context(socket);
    if (!room || player.socketId !== socket.id) return;
    player.connected = false;
    if (room.hostId === player.id) this.passHost(room);
    player.dropTimer = setTimeout(() => this.remove(room, player), GRACE_MS);
    this.broadcast(room);
  }

  remove(room, player) {
    clearTimeout(player.dropTimer);
    if (!room.players.includes(player)) return;
    room.race?.drop(player.id);
    room.players = room.players.filter(p => p !== player);
    if (!room.players.some(p => !p.bot)) {
      room.race?.stop();
      room.players.forEach(p => clearTimeout(p.dropTimer));
      this.rooms.delete(room.code);
      return;
    }
    if (room.hostId === player.id) this.passHost(room);
    this.broadcast(room);
  }
}

function fail(message) { return { success: false, message }; }
