import express from 'express';
import http from 'node:http';
import os from 'node:os';
import { Server } from 'socket.io';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomManager } from './roomManager.js';
import { database } from './database.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = express();
app.use(express.static(join(root, 'client')));
app.use('/shared', express.static(join(root, 'shared')));
app.use('/vendor/three/addons', express.static(join(root, 'node_modules', 'three', 'examples', 'jsm')));
app.use('/vendor/three', express.static(join(root, 'node_modules', 'three', 'build')));
app.get('/health', (req, res) => {
  res.json({ ok: true, uptime: Math.round(process.uptime()), rooms: rooms.rooms.size });
});
app.get('/api/records', (req, res) => {
  try { res.json(database.bestLaps(req.query.map)); }
  catch (err) { console.error('/api/records', err); res.status(500).json([]); }
});
app.get('/api/profile', (req, res) => {
  try { res.json(database.getProfile(req.query.name)); }
  catch (err) { console.error('/api/profile', err); res.status(500).json({ xp: 0, level: 1, achievements: [] }); }
});

const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 4096,
  transports: ['websocket'],
  perMessageDeflate: false,
  pingInterval: 10000,
  pingTimeout: 10000
});
const rooms = new RoomManager(io);

io.on('connection', socket => {
  const on = (event, handler) => socket.on(event, (data, callback) => {
    try {
      const reply = handler(data);
      if (typeof callback === 'function') callback(reply);
    } catch (err) {
      console.error(event, err);
      if (typeof callback === 'function') callback({ success: false, message: 'Server error' });
    }
  });
  on('createRoom', d => rooms.create(socket, d));
  on('joinRoom', d => rooms.join(socket, d));
  on('rejoin', d => rooms.rejoin(socket, d));
  on('update', d => rooms.update(socket, d));
  on('addBots', () => rooms.fillBots(socket, false));
  on('removeBots', () => rooms.fillBots(socket, true));
  on('startRace', () => rooms.start(socket));
  on('playAgain', () => rooms.playAgain(socket));
  on('resetCar', () => rooms.resetCar(socket));
  on('useItem', () => rooms.useItem(socket));
  on('emote', d => rooms.emote(socket, d));
  on('leaveRoom', () => { rooms.leave(socket); return { success: true }; });
  socket.on('pingCheck', (ts, cb) => { if (typeof cb === 'function') cb(ts); });
  socket.on('input', msg => { try { rooms.input(socket, msg); } catch (err) { console.error('input', err); } });
  socket.on('disconnect', () => { try { rooms.disconnect(socket); } catch (err) { console.error('disconnect', err); } });
});

const PORT = Number(process.env.PORT || 3000);
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\nChristmas Grand Prix is running (records: ${database.kind})`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces()))
    for (const n of list || [])
      if (n.family === 'IPv4' && !n.internal) console.log(`  Same Wi-Fi:     http://${n.address}:${PORT}`);
});
