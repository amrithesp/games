import express from 'express';
import http from 'node:http';
import os from 'node:os';
import zlib from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { Server } from 'socket.io';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomManager } from './roomManager.js';
import { database } from './database.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = express();
app.disable('x-powered-by');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};
const staticCache = new Map();

// Lightweight Brotli / Gzip static asset middleware (zero extra dependencies, static assets only)
function compressedStatic(urlPrefix, baseDir, maxAgeSec) {
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const rel = req.path === '/' ? '/index.html' : req.path;
    const ext = extname(rel);
    if (!MIME[ext]) return next();

    const safeRel = normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const fullPath = join(baseDir, safeRel);
    if (!fullPath.startsWith(baseDir)) return next();

    let entry = staticCache.get(fullPath);
    if (!entry) {
      try {
        const raw = await readFile(fullPath);
        entry = {
          raw,
          br: zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }),
          gz: zlib.gzipSync(raw, { level: 6 })
        };
        if (process.env.NODE_ENV === 'production') staticCache.set(fullPath, entry);
      } catch {
        return next();
      }
    }

    const ae = req.headers['accept-encoding'] || '';
    res.setHeader('Content-Type', MIME[ext]);
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Cache-Control', ext === '.html' ? 'public, max-age=300' : `public, max-age=${maxAgeSec}`);

    if (ae.includes('br')) {
      res.setHeader('Content-Encoding', 'br');
      return res.send(entry.br);
    }
    if (ae.includes('gzip')) {
      res.setHeader('Content-Encoding', 'gzip');
      return res.send(entry.gz);
    }
    return res.send(entry.raw);
  };
}

app.use('/', compressedStatic('/', join(root, 'client'), 3600));
app.use('/shared', compressedStatic('/shared', join(root, 'shared'), 3600));
app.use('/vendor/three/addons', compressedStatic('/vendor/three/addons', join(root, 'node_modules', 'three', 'examples', 'jsm'), 604800));
app.use('/vendor/three', compressedStatic('/vendor/three', join(root, 'node_modules', 'three', 'build'), 604800));

app.use(express.static(join(root, 'client'), { maxAge: '1h' }));
app.use('/shared', express.static(join(root, 'shared'), { maxAge: '1h' }));
app.use('/vendor/three/addons', express.static(join(root, 'node_modules', 'three', 'examples', 'jsm'), { maxAge: '7d' }));
app.use('/vendor/three', express.static(join(root, 'node_modules', 'three', 'build'), { maxAge: '7d' }));

const server = http.createServer(app);
// Disable Nagle's algorithm so small real-time packets are sent immediately
server.on('connection', sock => {
  try { sock.setNoDelay(true); } catch { /* ignore */ }
});

const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean)
  : null;

const io = new Server(server, {
  maxHttpBufferSize: 4096,
  transports: ['websocket', 'polling'],
  perMessageDeflate: false,
  pingInterval: 10000,
  pingTimeout: 10000,
  cors: allowedOrigins ? { origin: allowedOrigins, methods: ['GET', 'POST'] } : undefined
});
const rooms = new RoomManager(io);

app.get('/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, uptime: Math.round(process.uptime()), rooms: rooms.rooms.size });
});

app.get('/stats', (req, res) => {
  const secret = process.env.STATS_SECRET;
  const given = req.headers['x-stats-secret'] || req.query.secret;
  if (!secret || given !== secret) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  res.setHeader('Cache-Control', 'no-store');
  const mem = process.memoryUsage();
  res.json({
    uptimeSec: Math.round(process.uptime()),
    ...rooms.getStats(),
    memoryMB: {
      rss: Math.round(mem.rss / 1048576),
      heapUsed: Math.round(mem.heapUsed / 1048576)
    }
  });
});

app.get('/api/records', (req, res) => {
  try { res.json(database.bestLaps(req.query.map)); }
  catch (err) { console.error('/api/records', err); res.status(500).json([]); }
});
app.get('/api/profile', (req, res) => {
  try { res.json(database.getProfile(req.query.name)); }
  catch (err) { console.error('/api/profile', err); res.status(500).json({ xp: 0, level: 1, achievements: [] }); }
});

io.on('connection', socket => {
  const rawSock = socket.conn?.transport?.socket?._socket;
  if (rawSock?.setNoDelay) {
    try { rawSock.setNoDelay(true); } catch { /* ignore */ }
  }
  socket.conn.on('upgrade', transport => {
    const upSock = transport?.socket?._socket;
    if (upSock?.setNoDelay) {
      try { upSock.setNoDelay(true); } catch { /* ignore */ }
    }
  });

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
  on('useItem', d => rooms.useItem(socket, d));
  on('emote', d => rooms.emote(socket, d));
  on('leaveRoom', () => { rooms.leave(socket); return { success: true }; });
  socket.on('netMode', mode => { try { rooms.setNetMode(socket, mode); } catch { /* ignore */ } });
  socket.on('pingCheck', (ts, cb) => { if (typeof cb === 'function') cb(ts); });
  socket.on('clockSync', (t0, cb) => {
    if (typeof cb === 'function') cb({ t0, serverNow: Date.now() });
  });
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
