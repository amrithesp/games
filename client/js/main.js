import * as THREE from 'three';
import '/socket.io/socket.io.js';
import { CARS, COLORS, MAX_PLAYERS } from '/shared/cars.js';
import { TRACK, pointAt } from '/shared/track.js';
import { stepCar, createState, constrain, DT } from '/shared/physics.js';
import { buildWorld } from './world.js';
import { createCar } from './car.js';
import { initControls, readInput, clearInput } from './controls.js';
import { unlockAudio, setSound, engineSound, beep } from './audio.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const store = (area, key, value) => {
  try {
    if (value === undefined) return JSON.parse(area.getItem(key));
    area.setItem(key, JSON.stringify(value));
  } catch { return null; }
};
const profile = { name: '', car: 'sleigh', color: COLORS[0], ...store(localStorage, 'cgp-profile') };
const settings = { sound: true, snow: true, shadows: true, ...store(localStorage, 'cgp-settings') };

const socket = window.io();
let screen = 'menu', room = null, myId = null, race = null, garageReturn = 'menu';

// ---------------------------------------------------------------- 3D
const renderer = new THREE.WebGLRenderer({ canvas: $('game'), antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.5, 900);
const world = buildWorld(scene);
const resize = () => {
  renderer.setSize(innerWidth, innerHeight, false);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
};
addEventListener('resize', resize);
resize();

let showcase = null, showcaseKey = '', cameraMode = 0;
const showSpot = pointAt(34, 0);
function updateShowcase() {
  const key = profile.car + profile.color;
  if (key === showcaseKey) return;
  if (showcase) scene.remove(showcase);
  showcase = createCar(profile.car, profile.color);
  showcase.position.set(showSpot.x, 0.05, showSpot.z);
  scene.add(showcase);
  showcaseKey = key;
}
updateShowcase();

// ---------------------------------------------------------------- screens
function show(name) {
  screen = name;
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === name));
  document.activeElement?.blur?.();
  if (name === 'menu') loadRecords();
}
let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2600);
}
const ask = (event, data = null) => new Promise(resolve => {
  socket.timeout(6000).emit(event, data, (err, reply) => {
    const result = err ? { success: false, message: 'No reply from the server' } : reply;
    if (!result.success) toast(result.message);
    resolve(result);
  });
});
const fmt = ms => ms === null || ms === undefined ? 'DNF'
  : `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(1).padStart(4, '0')}`;

async function loadRecords() {
  try {
    const rows = await (await fetch('/api/records')).json();
    $('records').replaceChildren(...(rows.length ? ['Fastest laps', ...rows.slice(0, 3).map((r, i) =>
      el('div', { textContent: `${i + 1}. ${r.name}  ${fmt(r.bestLapMs)}` }))] : []));
  } catch { /* records are optional */ }
}

// ---------------------------------------------------------------- menu, garage, settings
$('name').value = profile.name;
$('name').addEventListener('input', () => { profile.name = $('name').value; store(localStorage, 'cgp-profile', profile); });

document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.go === 'garage') { garageReturn = screen; renderGarage(); }
  show(b.dataset.go);
}));

function saveCar(change) {
  Object.assign(profile, change);
  store(localStorage, 'cgp-profile', profile);
  updateShowcase();
  renderGarage();
  if (room?.status === 'waiting') ask('update', change);
}
function renderGarage() {
  $('cars').replaceChildren(...Object.entries(CARS).map(([key, car]) =>
    el('button', { textContent: car.name, className: key === profile.car ? 'on' : '', onclick: () => saveCar({ car: key }) })));
  $('colors').replaceChildren(...COLORS.map(color => {
    const b = el('button', { className: color === profile.color ? 'on' : '', onclick: () => saveCar({ color }) });
    b.style.background = color;
    b.setAttribute('aria-label', `Colour ${color}`);
    return b;
  }));
  const car = CARS[profile.car];
  const bar = (label, value, min, max) => {
    const fill = el('i');
    fill.style.width = `${25 + 75 * (value - min) / (max - min)}%`;
    return [el('span', { textContent: label }), el('div', { className: 'bar' }, fill)];
  };
  $('specs').replaceChildren(el('p', { textContent: `${car.blurb}. Top speed ${Math.round(car.maxSpeed * 3.6)} km/h.` }),
    ...bar('Top speed', car.maxSpeed, 43, 50), ...bar('Acceleration', car.accel, 17, 23),
    ...bar('Handling', car.turn, 1.78, 2.2), ...bar('Snow grip', car.snowGrip || 0.55, 0.55, 0.72));
}
$('garageDone').onclick = () => show(room?.status === 'waiting' ? 'lobby' : garageReturn);

function applySettings() {
  setSound(settings.sound);
  world.snowfall.visible = settings.snow;
  world.moon.castShadow = settings.shadows;
  store(localStorage, 'cgp-settings', settings);
}
for (const key of ['sound', 'snow', 'shadows']) {
  $(key).checked = settings[key];
  $(key).onchange = () => { settings[key] = $(key).checked; applySettings(); };
}
applySettings();
addEventListener('pointerdown', unlockAudio);

// ---------------------------------------------------------------- rooms and lobby
const me = () => ({ name: profile.name, car: profile.car, color: profile.color });
function enter(reply) {
  myId = reply.playerId;
  room = reply.room;
  store(sessionStorage, 'cgp-session', { code: room.code, token: reply.token });
  history.replaceState(null, '', `?room=${room.code}`);
  renderLobby();
}
$('create').onclick = async () => {
  const r = await ask('createRoom', me());
  if (r.success) { enter(r); show('lobby'); }
};
$('join').onclick = async () => {
  const r = await ask('joinRoom', { ...me(), code: $('code').value });
  if (r.success) { enter(r); show('lobby'); }
};
$('code').addEventListener('keydown', e => { if (e.key === 'Enter') $('join').click(); });

function leaveRoom() {
  socket.emit('leaveRoom', null, () => {});
  room = null;
  store(sessionStorage, 'cgp-session', null);
  history.replaceState(null, '', location.pathname);
  endRaceScene();
  show('menu');
}
$('leave').onclick = leaveRoom;
$('resultsLeave').onclick = leaveRoom;
$('quit').onclick = () => { if (confirm('Quit this race?')) leaveRoom(); };
$('invite').onclick = async () => {
  const link = `${location.origin}${location.pathname}?room=${room.code}`;
  try { await navigator.clipboard.writeText(link); toast('Invite link copied'); }
  catch { prompt('Share this link with your friends', link); }
};
$('ready').onclick = () => ask('update', { ready: !room.players.find(p => p.id === myId)?.ready });
$('laps').onchange = () => ask('update', { laps: Number($('laps').value) });
$('addBots').onclick = () => ask('addBots');
$('removeBots').onclick = () => ask('removeBots');
$('start').onclick = () => ask('startRace');
$('again').onclick = () => ask('playAgain');

function renderLobby() {
  if (!room) return;
  const host = room.hostId === myId, n = room.players.length;
  $('roomCode').textContent = room.code;
  $('count').textContent = `${n} of ${room.max} racers, ${room.players.filter(p => p.ready).length} ready`;
  $('slots').replaceChildren(...Array.from({ length: MAX_PLAYERS }, (_, i) => {
    const p = room.players[i];
    if (!p) return el('li', { className: 'empty', textContent: i < room.min ? `${i + 1}. Needed to start` : `${i + 1}. Open` });
    const dot = el('span', { className: 'dot' });
    dot.style.background = p.color;
    const status = !p.connected ? 'reconnecting' : p.id === room.hostId ? (p.ready ? 'host, ready' : 'host') : p.ready ? 'ready' : 'not ready';
    return el('li', { className: p.id === myId ? 'me' : '' }, dot,
      el('span', { className: 'name', textContent: p.name }),
      el('span', { className: `tag${p.ready ? ' ok' : ''}`, textContent: status }));
  }));
  $('laps').value = room.laps;
  $('laps').disabled = !host;
  $('addBots').hidden = !host || !room.botsAllowed;
  $('removeBots').hidden = !host || !room.players.some(p => p.bot);
  $('addBots').disabled = n >= room.max;
  $('start').hidden = !host;
  $('start').disabled = n < room.min;
  $('ready').textContent = room.players.find(p => p.id === myId)?.ready ? 'Ready ✓' : "I'm ready";
  $('hint').textContent = n < room.min ? `Waiting for ${room.min - n} more racer(s).`
    : host ? 'You can start the race whenever you like.' : 'Waiting for the host to start.';
  $('again').hidden = !host;
  $('againHint').textContent = host ? '' : 'Waiting for the host to start another round.';
}

socket.on('room', next => {
  if (!room || next.code !== room.code) return;
  const was = room.status;
  room = next;
  renderLobby();
  if (was !== 'waiting' && room.status === 'waiting') { endRaceScene(); show('lobby'); }
});

// reconnect after a dropped connection or a page reload
socket.on('connect', () => {
  const session = store(sessionStorage, 'cgp-session');
  if (!session) {
    const invited = new URLSearchParams(location.search).get('room');
    if (invited && screen === 'menu') { $('code').value = invited; show('multiplayer'); }
    return;
  }
  socket.emit('rejoin', session, r => {
    if (!r.success) {
      store(sessionStorage, 'cgp-session', null);
      if (room) { room = null; endRaceScene(); show('menu'); toast('That room has closed'); }
      return;
    }
    enter(r);
    if (r.room.status === 'waiting') { endRaceScene(); show('lobby'); }
    else if (r.room.status === 'results') showResults(r.results);
    else if (!race) { beginRace(r.room.laps, r.room.players.map(p => p.id)); $('countdown').textContent = ''; }
  });
});
socket.on('disconnect', () => toast('Connection lost, reconnecting…'));

// ---------------------------------------------------------------- race
function beginRace(laps, grid, first) {
  endRaceScene();
  clearInput();
  showcase.visible = false;
  race = { laps, cars: new Map(), time: -4000, endsIn: null, order: [], acc: 0, seq: 0, history: new Map(), mine: null, finished: false };
  grid.forEach((id, slot) => {
    const p = room.players.find(p => p.id === id);
    if (!p) return;
    const mesh = createCar(p.car, p.color);
    const start = createState(slot);
    mesh.position.set(start.x, 0.05, start.z);
    mesh.rotation.y = start.h;
    scene.add(mesh);
    const label = el('span', { textContent: p.name });
    if (id !== myId) $('labels').append(label);
    race.cars.set(id, { player: p, mesh, label, buffer: [], steer: 0, v: 0 });
    if (id === myId) { race.mine = start; race.spec = CARS[p.car]; }
  });
  $('countdown').textContent = 'Get ready';
  $('notice').textContent = '';
  show('race');
  if (first) onSnapshot(first);
  camera.userData.snap = true;
}

function endRaceScene() {
  if (race) for (const car of race.cars.values()) scene.remove(car.mesh);
  race = null;
  $('labels').replaceChildren();
  if (showcase) showcase.visible = true;
  engineSound(null);
}

socket.on('raceStarting', data => beginRace(data.laps, data.grid, data.first));
socket.on('count', n => {
  if (!race) return;
  $('countdown').textContent = n || 'GO!';
  beep(n ? 440 : 880, n ? 0.18 : 0.5);
  if (!n) setTimeout(() => { $('countdown').textContent = ''; }, 900);
});

let hudAt = 0;
function onSnapshot(snap) {
  if (!race) return;
  race.time = snap.time;
  race.endsIn = snap.endsIn;
  race.order = snap.cars;
  const now = performance.now();
  for (const [id, x, z, h, v, steer, progress, finishMs, ack, gone] of snap.cars) {
    const car = race.cars.get(id);
    if (!car) continue;
    car.mesh.visible = !gone;
    if (gone) car.label.style.display = 'none';
    if (id !== myId) {
      car.buffer.push({ at: now, x, z, h, v, steer });
      if (car.buffer.length > 12) car.buffer.shift();
      continue;
    }
    if (finishMs !== null) race.finished = true;
    // Compare the server's answer with what we predicted for the same input, and ease out the difference.
    const mine = race.mine;
    const past = race.history.get(ack) || (race.time < 0 || race.finished || race.seq === 0 ? mine : null);
    if (!past) continue;
    const dx = x - past.x, dz = z - past.z;
    const dh = Math.atan2(Math.sin(h - past.h), Math.cos(h - past.h)), dv = v - past.v;
    const far = Math.hypot(dx, dz) > 12;
    const k = far || race.finished ? 1 : 0.12;
    if (far) {
      Object.assign(mine, { x, z, h, v, progress, steer });
      mine.idx = closestIndex(x, z);
      mine.along = 0;
      race.history.clear();
    } else {
      for (const s of new Set([mine, ...race.history.values()])) {
        s.x += dx * k; s.z += dz * k; s.h += dh * k; s.v += dv * k;
      }
      mine.progress += (progress - past.progress) * k;
    }
  }
}
socket.on('snapshot', onSnapshot);

function closestIndex(x, z) {
  let best = 0, bd = Infinity;
  TRACK.pts.forEach((p, i) => {
    const d = (p.x - x) ** 2 + (p.z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

function predict(dt) {
  race.acc = Math.min(0.25, race.acc + dt);
  while (race.acc >= DT) {
    race.acc -= DT;
    const input = readInput();
    socket.volatile.emit('input', [++race.seq, input.t, input.s]);
    if (race.time >= 0 && !race.finished && race.mine) {
      stepCar(race.mine, input, race.spec);
      race.history.set(race.seq, { ...race.mine });
      race.history.delete(race.seq - 180);
    }
  }
}
document.addEventListener('visibilitychange', () => {
  clearInput();
  if (document.hidden && race) socket.emit('input', [++race.seq, 0, 0]);
});

function drawCars(dt) {
  const now = performance.now() - 100; // other cars are drawn 100 ms in the past so they move smoothly
  for (const [id, car] of race.cars) {
    let x, z, h, v, steer;
    if (id === myId) {
      if (!race.mine) continue;
      ({ x, z, h, v, steer } = race.mine);
    } else {
      const b = car.buffer;
      if (!b.length) continue;
      let i = b.length - 1;
      while (i > 0 && b[i - 1].at > now) i--;
      const a = b[Math.max(0, i - 1)], c = b[i];
      const f = c.at === a.at ? 1 : Math.max(0, Math.min(1, (now - a.at) / (c.at - a.at)));
      x = a.x + (c.x - a.x) * f;
      z = a.z + (c.z - a.z) * f;
      h = a.h + Math.atan2(Math.sin(c.h - a.h), Math.cos(c.h - a.h)) * f;
      v = c.v; steer = c.steer;
    }
    car.mesh.position.set(x, 0.05, z);
    car.mesh.rotation.y = h;
    car.mesh.userData.animate(v, steer, dt);
  }
}

const tmp = new THREE.Vector3(), look = new THREE.Vector3();
function followCamera(dt) {
  const mine = race.mine;
  const [back, up] = [[11, 5], [19, 10], [0.2, 2.4]][cameraMode];
  const fx = Math.sin(mine.h), fz = Math.cos(mine.h);
  tmp.set(mine.x - fx * back, up, mine.z - fz * back);
  if (camera.userData.snap || cameraMode === 2) camera.position.copy(tmp);
  else camera.position.lerp(tmp, 1 - Math.exp(-7 * dt));
  camera.userData.snap = false;
  look.set(mine.x + fx * 7, 1.6, mine.z + fz * 7);
  camera.lookAt(look);
  race.cars.get(myId).mesh.visible = cameraMode !== 2;
}

function drawLabels() {
  for (const [id, car] of race.cars) {
    if (id === myId || !car.mesh.visible) continue;
    tmp.copy(car.mesh.position).setY(3.4);
    const distance = camera.position.distanceTo(tmp);
    tmp.project(camera);
    const visible = tmp.z < 1 && distance < 70;
    car.label.style.display = visible ? '' : 'none';
    if (visible) car.label.style.transform =
      `translate(${(tmp.x + 1) * innerWidth / 2}px, ${(1 - tmp.y) * innerHeight / 2}px) translate(-50%, -100%)`;
    car.label.style.left = car.label.style.top = '0';
  }
}

const mapCtx = $('map').getContext('2d');
const xs = TRACK.pts.map(p => p.x), zs = TRACK.pts.map(p => p.z);
const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
const mapPoint = (x, z) => [
  90 - (x - (Math.max(...xs) + Math.min(...xs)) / 2) / span * 164,
  90 - (z - (Math.max(...zs) + Math.min(...zs)) / 2) / span * 164
];
const outline = new Path2D();
TRACK.pts.forEach((p, i) => outline[i ? 'lineTo' : 'moveTo'](...mapPoint(p.x, p.z)));
outline.closePath();

function drawHud() {
  const lapOf = progress => Math.min(race.laps, Math.max(1, Math.floor(progress / TRACK.length) + 1));
  const index = race.order.findIndex(c => c[0] === myId);
  if (index >= 0) {
    $('position').textContent = `${index + 1} / ${race.order.length}`;
    $('lap').textContent = `${lapOf(race.order[index][6])} / ${race.laps}`;
    const done = race.order[index][7];
    $('timer').textContent = fmt(done ?? Math.max(0, race.time));
    $('notice').textContent = done !== null ? `Finished in position ${index + 1}!`
      : race.endsIn !== null ? `Winner is in: ${Math.ceil(race.endsIn / 1000)}s to finish` : '';
  }
  $('kmh').textContent = Math.round(Math.abs(race.mine?.v || 0) * 3.6);
  $('standings').replaceChildren(...race.order.map((c, i) => {
    const car = race.cars.get(c[0]);
    if (!car) return '';
    const dot = el('span', { className: 'dot' });
    dot.style.background = car.player.color;
    return el('li', { className: c[0] === myId ? 'me' : '' }, el('span', { textContent: i + 1 }), dot,
      el('span', { className: 'name', textContent: car.player.name }),
      el('span', { textContent: c[9] ? 'out' : c[7] !== null ? '🏁' : `L${lapOf(c[6])}` }));
  }));
  mapCtx.clearRect(0, 0, 180, 180);
  mapCtx.lineWidth = 8;
  mapCtx.strokeStyle = 'rgba(255,255,255,.55)';
  mapCtx.stroke(outline);
  for (const [id, car] of race.cars) {
    mapCtx.beginPath();
    mapCtx.arc(...mapPoint(car.mesh.position.x, car.mesh.position.z), id === myId ? 6 : 4, 0, Math.PI * 2);
    mapCtx.fillStyle = id === myId ? '#ffd166' : car.player.color;
    mapCtx.fill();
  }
}

// ---------------------------------------------------------------- results
function showResults(results) {
  if (!results) return;
  engineSound(null);
  const winner = results[0];
  $('winner').textContent = winner.totalMs === null ? 'Race over' : `🏆 ${winner.name} wins!`;
  $('resultRows').replaceChildren(...results.map(r => el('tr', { className: r.id === myId ? 'me' : '' },
    ...[r.position, r.name, fmt(r.totalMs), r.bestLapMs === null ? '-' : fmt(r.bestLapMs)].map(v => el('td', { textContent: v })))));
  renderLobby();
  show('results');
}
socket.on('results', results => { endRaceScene(); showResults(results); });

initControls(() => screen === 'race', () => { cameraMode = (cameraMode + 1) % 3; });

// ---------------------------------------------------------------- main loop
let last = performance.now(), orbit = 0;
renderer.setAnimationLoop(now => {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  let focus;
  if (race?.mine) {
    predict(dt);
    drawCars(dt);
    followCamera(dt);
    drawLabels();
    engineSound(race.mine.v);
    if (now - hudAt > 100) { hudAt = now; drawHud(); }
    focus = race.mine;
  } else {
    orbit += dt * 0.15;
    const garage = screen === 'garage';
    const r = garage ? 9 : 17;
    camera.position.set(showSpot.x + Math.sin(orbit) * r, garage ? 4 : 6.5, showSpot.z + Math.cos(orbit) * r);
    // in the garage the panel covers the bottom, so aim low to keep the car above it
    camera.lookAt(showSpot.x, garage ? -1.2 : 1.5, showSpot.z);
    focus = showSpot;
  }
  world.update(dt, focus);
  renderer.render(scene, camera);
});

show('menu');
