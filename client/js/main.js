import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { VignetteShader } from 'three/addons/shaders/VignetteShader.js';
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js';
import '/socket.io/socket.io.js';
import { CARS, COLORS, MAX_PLAYERS, ITEMS, DEFAULT_COLLISION, DEFAULT_OBSTACLES, DEFAULT_WEATHER } from '/shared/cars.js';
import { MAPS, DEFAULT_MAP, getTrack, pointAt, nearestGlobal } from '/shared/track.js';
import { stepCar, createState, checkObstacles, checkBoostPads, checkItemBoxes, OBSTACLES, isOnIce, DT } from '/shared/physics.js';
import { buildWorld } from './world.js';
import { createCar, disposeCar } from './car.js';
import { buildPodiumData } from '/shared/podiumData.js';
import { startPodiumCeremony } from './podium.js';
import { initControls, readInput, clearInput } from './controls.js';
import {
  unlockAudio, setSound, getAudioConfig, setAudioConfig,
  engineSound, updateOpponentAudio, collisionSound, setScrapeSound, obstacleSound,
  boostSound, itemPickupSound, itemUseSound,
  beep, lapChime, finishFanfare, uiClick
} from './audio.js';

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

const showFatalError = msg => {
  const banner = $('errorBanner');
  if (!banner) return;
  $('errorText').textContent = String(msg || 'Unexpected error');
  banner.hidden = false;
};
window.addEventListener('error', e => {
  console.error('Unhandled error:', e.error || e.message);
  showFatalError(e.message || 'Render or script error occurred.');
});
window.addEventListener('unhandledrejection', e => {
  console.error('Unhandled rejection:', e.reason);
  showFatalError(e.reason?.message || 'Unexpected async error occurred.');
});
$('errorReload').onclick = () => location.reload();

const profile = { name: '', car: 'sleigh', color: COLORS[0], ...store(localStorage, 'cgp-profile') };
const isCoarsePointer = matchMedia?.('(pointer: coarse)')?.matches || false;
const settings = {
  quality: 'auto',
  postfx: true,
  snow: true,
  shadows: true,
  reduceMotion: false,
  ...store(localStorage, 'cgp-settings')
};

const socket = window.io({
  transports: ['websocket'],
  reconnection: true,
  reconnectionDelay: 1000,
  reconnectionDelayMax: 8000
});
let screen = 'menu', room = null, myId = null, race = null, garageReturn = 'menu';

// Cold-start /health probe & wake-up notice (helpful on Render free instances)
let wakeTimer = setTimeout(() => { if (!socket.connected) $('wakeBanner').hidden = false; }, 1200);
fetch('/health').then(r => { if (r.ok && socket.connected) $('wakeBanner').hidden = true; }).catch(() => {});

let pingMs = 0, snapCount = 0, snapHz = 0, lastSnapBytes = 0, serverTickMs = 0, debugOn = false;
setInterval(() => {
  if (!socket.connected) return;
  const t0 = performance.now();
  socket.timeout(4000).emit('pingCheck', t0, err => {
    if (!err) {
      pingMs = Math.round(performance.now() - t0);
      const badge = $('pingBadge');
      if (badge) badge.textContent = `${pingMs} ms`;
    }
  });
}, 2000);
addEventListener('keydown', e => {
  if (e.code === 'F3') {
    e.preventDefault();
    debugOn = !debugOn;
    $('debugOverlay').hidden = !debugOn;
  }
});

// ---------------------------------------------------------------- 3D & Post-processing
const canvas = $('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, 1, 0.5, 920);
let currentTrack = getTrack(DEFAULT_MAP);
let world = buildWorld(scene, currentTrack);

// Post-processing pipeline (can be toggled off or auto-scaled down on low FPS)
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.32, 0.45, 0.85);
const vignettePass = new ShaderPass(VignetteShader);
vignettePass.uniforms.offset.value = 0.94;
vignettePass.uniforms.darkness.value = 0.82;
const outputPass = new OutputPass();
const fxaaPass = new ShaderPass(FXAAShader);
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(vignettePass);
composer.addPass(outputPass);
composer.addPass(fxaaPass);

let effectiveQuality = settings.quality === 'auto' ? (isCoarsePointer ? 'medium' : 'high') : settings.quality;
let contextLost = false;

function resize() {
  const w = Math.max(1, innerWidth);
  const h = Math.max(1, innerHeight);
  const maxDpr = isCoarsePointer ? 1.5 : 2;
  const dprCap = effectiveQuality === 'low' ? 1 : effectiveQuality === 'medium' ? Math.min(1.35, maxDpr) : maxDpr;
  const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  composer.setPixelRatio(dpr);
  composer.setSize(w, h);
  bloomPass.setSize(w, h);
  fxaaPass.uniforms.resolution.value.set(1 / (w * dpr), 1 / (h * dpr));
  camera.aspect = w / h;
  camera.updateProjectionMatrix();

  const sl = $('speedLines');
  if (sl) { sl.width = w; sl.height = h; }
}
addEventListener('resize', resize);
addEventListener('orientationchange', () => setTimeout(resize, 120));

canvas.addEventListener('webglcontextlost', e => {
  e.preventDefault();
  contextLost = true;
  toast('Graphics context paused, restoring…');
});
canvas.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  resize();
  toast('Graphics restored');
});

let showcase = null, showcaseKey = '', cameraMode = 0;
let showSpot = pointAt(currentTrack, 34, 0);
function updateShowcase() {
  const key = profile.car + profile.color;
  if (key === showcaseKey) return;
  if (showcase) { scene.remove(showcase); disposeCar(showcase); }
  showcase = createCar(profile.car, profile.color, { isPlayer: false, number: 1 });
  showcase.position.set(showSpot.x, 0.05, showSpot.z);
  showcase.rotation.y = showSpot.heading;
  scene.add(showcase);
  showcaseKey = key;
}
updateShowcase();

function rebuildWorld(mapId) {
  const next = getTrack(mapId);
  if (next.id === currentTrack.id && world) return;
  if (showcase) { scene.remove(showcase); disposeCar(showcase); showcase = null; showcaseKey = ''; }
  if (world?.dispose) world.dispose();
  currentTrack = next;
  world = buildWorld(scene, currentTrack);
  showSpot = pointAt(currentTrack, 34, 0);
  updateShowcase();
  applySettings();
  rebuildMapOutline(currentTrack);
}

// ---------------------------------------------------------------- screens & UI helpers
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
    if (!result.success && result.message) toast(result.message);
    resolve(result);
  });
});
const fmt = ms => ms === null || ms === undefined ? 'DNF'
  : `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(1).padStart(4, '0')}`;

async function loadRecords() {
  try {
    const all = await (await fetch('/api/records?map=all')).json();
    const lines = [];
    for (const [id, def] of Object.entries(MAPS)) {
      const top = all[id]?.[0];
      if (top) lines.push(el('div', { textContent: `${def.name}: ${top.name} (${fmt(top.bestLapMs)})` }));
    }
    $('records').replaceChildren(...(lines.length ? ['Fastest laps', ...lines] : []));
  } catch { /* records are optional */ }
  try {
    const p = await (await fetch(`/api/profile?name=${encodeURIComponent(profile.name || 'Racer')}`)).json();
    const achs = p.achievements?.length ? ` · ${p.achievements.join(', ')}` : '';
    $('xpBadge').textContent = `Level ${p.level || 1} (${p.xp || 0} XP)${achs}`;
  } catch { /* optional */ }
}

// ---------------------------------------------------------------- menu, garage, settings
$('name').value = profile.name;
$('name').addEventListener('input', () => {
  profile.name = $('name').value;
  store(localStorage, 'cgp-profile', profile);
});

document.addEventListener('click', e => {
  if (e.target.closest('button')) { unlockAudio(e); uiClick(); }
});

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
    ...bar('Top speed', car.maxSpeed, 42, 52), ...bar('Acceleration', car.accel, 15.5, 24),
    ...bar('Handling', car.turn, 1.68, 2.28), ...bar('Snow grip', car.snowGrip || 0.55, 0.55, 1.0),
    ...bar('Weight', car.mass || 1.0, 0.78, 1.65));
}
$('garageDone').onclick = () => show(room?.status === 'waiting' ? 'lobby' : garageReturn);

function usePostFX() {
  return settings.postfx && effectiveQuality !== 'low';
}

function applySettings() {
  if (settings.quality !== 'auto') effectiveQuality = settings.quality;
  renderer.shadowMap.enabled = settings.shadows && effectiveQuality !== 'low';
  world.moon.castShadow = renderer.shadowMap.enabled;
  world.setSnowVisible(settings.snow);
  world.setQuality(effectiveQuality);
  bloomPass.enabled = usePostFX();
  vignettePass.enabled = usePostFX();
  fxaaPass.enabled = usePostFX() && effectiveQuality === 'high';
  resize();
  store(localStorage, 'cgp-settings', settings);
}

$('quality').value = settings.quality;
$('quality').onchange = () => {
  settings.quality = $('quality').value;
  if (settings.quality === 'auto') effectiveQuality = isCoarsePointer ? 'medium' : 'high';
  applySettings();
};
for (const key of ['postfx', 'snow', 'shadows', 'reduceMotion']) {
  $(key).checked = settings[key];
  $(key).onchange = () => { settings[key] = $(key).checked; applySettings(); };
}

// Audio controls
const initAudioControls = () => {
  const cfg = getAudioConfig();
  $('sound').checked = !cfg.muted;
  $('sound').onchange = () => setSound($('sound').checked);
  const sliders = [
    ['volMaster', 'valMaster', 'master'],
    ['volEngine', 'valEngine', 'engine'],
    ['volEffects', 'valEffects', 'effects'],
    ['volMusic', 'valMusic', 'music']
  ];
  for (const [id, labelId, key] of sliders) {
    const pct = Math.round((cfg[key] ?? 0.5) * 100);
    $(id).value = pct;
    $(labelId).textContent = `${pct}%`;
    $(id).oninput = () => {
      const v = Number($(id).value);
      $(labelId).textContent = `${v}%`;
      setAudioConfig({ [key]: v / 100 });
    };
  }
};
initAudioControls();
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
  stopPodium();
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
$('collisionMode').onchange = () => ask('update', { collision: $('collisionMode').value });
$('obstacleMode').onchange = () => ask('update', { obstacles: $('obstacleMode').value });
$('weatherMode').onchange = () => ask('update', { weather: $('weatherMode').value });
$('itemsOn').onchange = () => ask('update', { items: $('itemsOn').checked });
$('itemSlot').onclick = () => { if (race?.myItem) ask('useItem'); };
document.querySelectorAll('#emoteBar button').forEach(b => {
  b.onclick = () => { if (room) ask('emote', Number(b.dataset.emote)); };
});
$('specPrev').onclick = () => cycleSpectate(-1);
$('specNext').onclick = () => cycleSpectate(1);
$('addBots').onclick = () => ask('addBots');
$('removeBots').onclick = () => ask('removeBots');
$('start').onclick = () => ask('startRace');
$('again').onclick = () => ask('playAgain');
$('resetBtn').onclick = () => { if (race) ask('resetCar'); };

function drawTrackPreview(canvasEl, track) {
  const ctx2 = canvasEl.getContext('2d');
  const w = canvasEl.width, h = canvasEl.height;
  ctx2.clearRect(0, 0, w, h);
  const xs = track.pts.map(p => p.x), zs = track.pts.map(p => p.z);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const spanX = maxX - minX || 1, spanZ = maxZ - minZ || 1;
  const scale = Math.min((w - 16) / spanX, (h - 16) / spanZ);
  const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
  ctx2.beginPath();
  track.pts.forEach((p, i) => {
    const px = w / 2 - (p.x - cx) * scale;
    const py = h / 2 - (p.z - cz) * scale;
    if (i === 0) ctx2.moveTo(px, py); else ctx2.lineTo(px, py);
  });
  ctx2.closePath();
  ctx2.lineWidth = 3;
  ctx2.strokeStyle = '#ffd166';
  ctx2.stroke();
}

function renderMapPicker(host) {
  const selected = room?.map || DEFAULT_MAP;
  const cards = Object.values(MAPS).map(def => {
    const track = getTrack(def.id);
    const btn = el('button', {
      type: 'button',
      className: `map-card${selected === def.id ? ' on' : ''}`,
      disabled: !host,
      onclick: () => ask('update', { map: def.id })
    });
    const head = el('div', { className: 'map-head' },
      el('strong', { textContent: def.name }),
      el('span', { className: 'map-diff', textContent: def.difficulty }));
    const preview = el('canvas', { width: 160, height: 64 });
    drawTrackPreview(preview, track);
    const blurb = el('span', { className: 'map-blurb', textContent: def.blurb });
    btn.append(head, preview, blurb);
    return btn;
  });
  $('mapPicker').replaceChildren(...cards);
}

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
  $('collisionMode').value = room.collision || DEFAULT_COLLISION;
  $('collisionMode').disabled = !host;
  $('obstacleMode').value = room.obstacles || DEFAULT_OBSTACLES;
  $('obstacleMode').disabled = !host;
  $('weatherMode').value = room.weather || DEFAULT_WEATHER;
  $('weatherMode').disabled = !host;
  $('itemsOn').checked = room.items !== false;
  $('itemsOn').disabled = !host;
  renderMapPicker(host);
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
  if (was !== 'waiting' && room.status === 'waiting') { stopPodium(); endRaceScene(); show('lobby'); }
});

socket.on('connect', () => {
  clearTimeout(wakeTimer);
  $('wakeBanner').hidden = true;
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
    else if (!race) { beginRace(r.room.laps, r.room.players.map(p => p.id), null, r.room.map, r.room.obstacles, r.room.weather, r.room.items); $('countdown').textContent = ''; }
  });
});
socket.on('disconnect', () => {
  toast('Connection lost, reconnecting…');
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => { if (!socket.connected) $('wakeBanner').hidden = false; }, 1500);
});

// ---------------------------------------------------------------- race
function beginRace(laps, grid, first, mapId = DEFAULT_MAP, obstacleMode = DEFAULT_OBSTACLES, weatherMode = DEFAULT_WEATHER, itemsEnabled = true) {
  endRaceScene();
  clearInput();
  rebuildWorld(mapId);
  world.setStartLight(null);
  world.setObstacleMode(obstacleMode);
  world.setWeather(weatherMode);
  world.setItemsEnabled(itemsEnabled !== false);
  if (showcase) showcase.visible = false;
  const savedGhost = store(localStorage, `cgp-ghost-${mapId}`);
  let ghostMesh = null;
  if (Array.isArray(savedGhost) && savedGhost.length > 5) {
    ghostMesh = createCar(profile.car, '#ffffff', { isPlayer: false, number: 0 });
    ghostMesh.userData.setGhost?.(true);
    scene.add(ghostMesh);
  }
  race = {
    track: currentTrack,
    laps,
    obstacleMode,
    weatherMode,
    itemsEnabled: itemsEnabled !== false,
    obsRespawn: new Map(),
    boxRespawn: new Map(),
    cars: new Map(),
    time: -4000,
    endsIn: null,
    order: [],
    acc: 0,
    seq: 0,
    history: new Map(),
    mine: null,
    finished: false,
    wrongWay: false,
    canReset: false,
    onIce: false,
    slowed: false,
    boosting: false,
    shielded: false,
    myItem: null,
    spectateId: myId,
    myLap: 1,
    lapStartMs: 0,
    curLapSamples: [],
    bestLapMs: Infinity,
    ghostMesh,
    ghostSamples: Array.isArray(savedGhost) ? savedGhost : null,
    lastSampleAt: 0,
    shake: 0,
    prevSpeed: 0,
    skidAcc: 0,
    corrX: 0,
    corrZ: 0,
    corrH: 0,
    scrape: 0,
    bumpUntil: 0,
    slowUntil: 0
  };
  grid.forEach((id, slot) => {
    const p = room.players.find(p => p.id === id);
    if (!p) return;
    const isMe = id === myId;
    const mesh = createCar(p.car, p.color, { isPlayer: isMe, number: slot + 1 });
    const start = createState(currentTrack, slot);
    mesh.position.set(start.x, 0.05, start.z);
    mesh.rotation.y = start.h;
    scene.add(mesh);
    const label = el('span', { textContent: p.name });
    if (!isMe) $('labels').append(label);
    race.cars.set(id, {
      player: p, mesh, label, buffer: [],
      steer: 0, v: 0, prevX: start.x, prevZ: start.z, vx: 0, vz: 0
    });
    if (isMe) { race.mine = start; race.spec = CARS[p.car] || CARS.sleigh; }
  });
  $('mapBadge').textContent = currentTrack.name;
  $('countdown').textContent = 'Get ready';
  $('notice').textContent = '';
  $('wrongWay').hidden = true;
  $('resetBtn').hidden = true;
  $('iceBadge').hidden = true;
  $('shieldBadge').hidden = true;
  $('slowBadge').hidden = true;
  $('bumpBadge').hidden = true;
  $('itemSlot').hidden = true;
  $('spectateBar').hidden = true;
  show('race');
  if (first) onSnapshot(first);
  camera.userData.snap = true;
}

function endRaceScene() {
  if (race) {
    for (const car of race.cars.values()) {
      scene.remove(car.mesh);
      disposeCar(car.mesh);
    }
    if (race.ghostMesh) {
      scene.remove(race.ghostMesh);
      disposeCar(race.ghostMesh);
    }
  }
  race = null;
  $('labels').replaceChildren();
  $('wrongWay').hidden = true;
  $('resetBtn').hidden = true;
  $('iceBadge').hidden = true;
  $('shieldBadge').hidden = true;
  $('slowBadge').hidden = true;
  $('bumpBadge').hidden = true;
  $('itemSlot').hidden = true;
  $('spectateBar').hidden = true;
  const sl = $('speedLines');
  if (sl) sl.style.opacity = '0';
  if (showcase) showcase.visible = true;
  setScrapeSound(0);
  engineSound(null);
}

socket.on('raceStarting', data => beginRace(data.laps, data.grid, data.first, data.map, data.obstacles, data.weather, data.items));
socket.on('count', n => {
  if (!race) return;
  const cd = $('countdown');
  cd.textContent = n || 'GO!';
  cd.classList.remove('pop');
  void cd.offsetWidth;
  cd.classList.add('pop');
  world.setStartLight(n);
  beep(n ? 440 : 880, n ? 0.18 : 0.5);
  if (!n) setTimeout(() => { cd.textContent = ''; }, 900);
});

let hudAt = 0;
function onSnapshot(snap) {
  if (!race) return;
  snapCount++;
  if (typeof snap.tickMs === 'number') serverTickMs = snap.tickMs;
  if (debugOn) lastSnapBytes = JSON.stringify(snap).length;
  race.time = snap.time;
  race.endsIn = snap.endsIn;
  race.order = snap.cars;
  const now = performance.now();
  for (const [id, x, z, h, v, steer, progress, finishMs, ack, gone, flags = 0, vl = 0, itemIdx = 0] of snap.cars) {
    const car = race.cars.get(id);
    if (!car) continue;
    car.mesh.visible = !gone;
    car.mesh.userData.setGhost?.(Boolean(flags & 8));
    if (gone) car.label.style.display = 'none';
    if (id !== myId) {
      car.buffer.push({ at: now, x, z, h, v, steer });
      if (car.buffer.length > 12) car.buffer.shift();
      continue;
    }
    race.wrongWay = Boolean(flags & 1);
    race.canReset = Boolean(flags & 2);
    race.onIce = Boolean(flags & 4);
    race.scrape = (flags & 16) ? Math.max(race.scrape, 0.55) : race.scrape;
    race.slowed = Boolean(flags & 32);
    race.boosting = Boolean(flags & 64);
    race.shielded = Boolean(flags & 128);
    race.myItem = itemIdx > 0 ? ITEMS[itemIdx - 1] : null;
    if (finishMs !== null && !race.finished) {
      race.finished = true;
      finishFanfare();
    }
    const mine = race.mine;
    const past = race.history.get(ack) || (race.time < 0 || race.finished || race.seq === 0 ? mine : null);
    if (!past) continue;
    const dx = x - past.x, dz = z - past.z;
    const dh = Math.atan2(Math.sin(h - past.h), Math.cos(h - past.h)), dv = v - past.v;
    const dvl = vl - (past.vl || 0);
    const errDist = Math.hypot(dx, dz);
    const far = errDist > 12;
    if (far) {
      Object.assign(mine, { x, z, h, v, vl, progress, steer });
      mine.idx = nearestGlobal(race.track, x, z);
      mine.along = 0;
      race.corrX = 0; race.corrZ = 0; race.corrH = 0;
      race.history.clear();
    } else if (errDist > 0.03 || Math.abs(dh) > 0.01) {
      // Smoothly blend position & heading corrections over ~120ms so bumps never rubber-band visibly
      const prevVisX = mine.x + race.corrX;
      const prevVisZ = mine.z + race.corrZ;
      const prevVisH = mine.h + race.corrH;
      const k = errDist > 1.8 ? 0.55 : 0.25;
      for (const s of new Set([mine, ...race.history.values()])) {
        s.x += dx * k; s.z += dz * k; s.h += dh * k; s.v += dv * k;
        s.vl = (s.vl || 0) + dvl * k;
      }
      mine.progress += (progress - past.progress) * k;
      race.corrX = prevVisX - mine.x;
      race.corrZ = prevVisZ - mine.z;
      race.corrH = Math.atan2(Math.sin(prevVisH - mine.h), Math.cos(prevVisH - mine.h));
    }
  }
}
socket.on('snapshot', onSnapshot);

socket.on('hit', hits => {
  if (!race || !Array.isArray(hits)) return;
  for (const h of hits) {
    const strength = Math.max(0.08, Math.min(1, Number(h.s) || 0.3));
    const isWall = Boolean(h.w);
    const involvesMe = Array.isArray(h.ids) && h.ids.includes(myId);
    world.spawnImpact(h.x, h.z, Math.round(8 + strength * 14), true);

    if (Array.isArray(h.ids)) {
      for (const id of h.ids) {
        race.cars.get(id)?.mesh.userData.onHit?.(strength);
      }
    }

    if (involvesMe) {
      if (!settings.reduceMotion) race.shake = Math.max(race.shake, strength * 0.58);
      collisionSound(strength, isWall);
      race.bumpUntil = performance.now() + 550;
      if (!isWall) race.scrape = Math.max(race.scrape, strength * 0.5);
    } else if (race.mine) {
      const distSq = (h.x - race.mine.x) ** 2 + (h.z - race.mine.z) ** 2;
      if (distSq < 95 * 95) {
        collisionSound(strength * 0.85, isWall, { x: h.x, z: h.z });
      }
    }
  }
});

socket.on('obsHit', list => {
  if (!race || !Array.isArray(list)) return;
  for (const h of list) {
    const respawnMs = h.type === 'gift' ? OBSTACLES.giftRespawnMs : 0;
    world.onObstacleHit(h.id, h.type, h.x, h.z, respawnMs);
    if (h.carId === myId) {
      obstacleSound(h.type);
      if (!settings.reduceMotion && h.type !== 'ice') race.shake = Math.max(race.shake, 0.36);
      if (h.type !== 'ice' && !h.blocked) race.slowUntil = performance.now() + 950;
      if (respawnMs > 0) race.obsRespawn.set(h.id, race.time + respawnMs);
    }
  }
});

socket.on('boxHit', list => {
  if (!race || !Array.isArray(list)) return;
  for (const b of list) {
    world.onBoxHit(b.id, 8000);
    if (b.carId === myId) {
      race.boxRespawn.set(b.id, race.time + 8000);
      itemPickupSound();
    }
  }
});

socket.on('itemEvent', list => {
  if (!race || !Array.isArray(list)) return;
  for (const ev of list) {
    world.spawnImpact(ev.x, ev.z, 14, true);
    if (ev.from === myId || ev.to === myId) {
      itemUseSound(ev.item);
      if (ev.to === myId && ev.from !== myId && !ev.blocked) {
        if (!settings.reduceMotion) race.shake = Math.max(race.shake, 0.45);
        toast(ev.item === 'rocket' ? 'Hit by Candy Rocket!' : 'Hit by Snowball!');
      }
    }
  }
});

socket.on('emote', ({ id, text }) => {
  if (!race) return;
  const car = race.cars.get(id);
  if (!car) return;
  car.emoteText = text;
  car.emoteUntil = performance.now() + 2000;
  if (id === myId) toast(text);
});

socket.on('xpUpdate', xp => {
  if (!xp) return;
  if (xp.newAchievements?.length) toast(`Unlocked: ${xp.newAchievements.join(', ')} (+${xp.xpGain} XP)`);
  else toast(`+${xp.xpGain} XP (Level ${xp.level})`);
});

function cycleSpectate(dir) {
  if (!race) return;
  const active = [...race.cars.values()].filter(c => c.mesh.visible).map(c => c.player.id);
  if (!active.length) return;
  const idx = Math.max(0, active.indexOf(race.spectateId));
  race.spectateId = active[(idx + dir + active.length) % active.length];
}

function predict(dt) {
  race.acc = Math.min(0.25, race.acc + dt);
  let lastInput = readInput();
  while (race.acc >= DT) {
    race.acc -= DT;
    lastInput = readInput();
    socket.volatile.emit('input', [++race.seq, lastInput.t, lastInput.s]);
    if (race.time >= 0 && !race.finished && race.mine) {
      stepCar(race.track, race.mine, lastInput, race.spec, DT, race.time);
      const localObs = checkObstacles(race.track, race.mine, race.spec, race.time, race.obstacleMode, race.obsRespawn);
      if (localObs) {
        obstacleSound(localObs.obs.type);
        if (!settings.reduceMotion && localObs.obs.type !== 'ice') race.shake = Math.max(race.shake, 0.32);
        if (localObs.obs.type !== 'ice' && !localObs.blocked) race.slowUntil = performance.now() + 950;
      }
      if (checkBoostPads(race.track, race.mine, race.spec, race.time)) {
        boostSound();
      }
      if (race.itemsEnabled && !race.myItem) {
        checkItemBoxes(race.track, race.mine, race.time, race.boxRespawn);
      }
      if (race.mine.wallHit >= 0.14) {
        const hit = Math.min(1, race.mine.wallHit);
        if (!settings.reduceMotion) race.shake = Math.max(race.shake, hit * 0.48);
        world.spawnImpact(race.mine.x, race.mine.z, 10, true);
        collisionSound(hit * 0.75, true);
        race.cars.get(myId)?.mesh.userData.onHit?.(hit);
      }
      if (race.mine.wallScrape > 0.08) {
        race.scrape = Math.max(race.scrape, race.mine.wallScrape);
      }
      race.history.set(race.seq, { ...race.mine });
      race.history.delete(race.seq - 180);
    }
  }
  return lastInput;
}

document.addEventListener('visibilitychange', () => {
  clearInput();
  if (document.hidden && race) socket.emit('input', [++race.seq, 0, 0]);
});

function drawCars(dt, myInput) {
  const now = performance.now() - 100;
  const nearby = [];
  const mine = race.mine;

  for (const [id, car] of race.cars) {
    let x, z, h, v, steer, throttle = 0;
    if (id === myId) {
      if (!mine) continue;
      // Decay visual reconciliation offset over ~120ms so server collision corrections never snap
      const corrDecay = Math.exp(-18 * dt);
      race.corrX *= corrDecay;
      race.corrZ *= corrDecay;
      race.corrH *= corrDecay;
      x = mine.x + race.corrX;
      z = mine.z + race.corrZ;
      h = mine.h + race.corrH;
      ({ v, steer } = mine);
      throttle = race.time >= 0 && !race.finished ? myInput.t : 0;
      const p = race.track.pts[mine.idx];
      const lat = p ? Math.abs((x - p.x) * p.nx + (z - p.z) * p.nz) : 0;
      const offRoad = lat > race.track.halfWidth;
      race.prevSpeed = v;

      if (race.time >= 0) {
        world.spawnWheelSpray(x, z, h, v, offRoad);
        if (race.mine.driftCharge > 0.35 || race.mine.boostUntil > race.time) {
          world.spawnGlitter(x, z);
        }
        if ((offRoad || (throttle < -0.2 && v > 8) || (Math.abs(steer) > 0.75 && v > 24)) && Math.abs(v) > 5) {
          race.skidAcc += Math.abs(v) * dt;
          if (race.skidAcc > 1.6) {
            race.skidAcc = 0;
            world.addSkidMark(x, z, h);
          }
        }
      }
      // Record ghost lap samples & animate personal best ghost car
      if (race.time >= 0 && !race.finished && race.time - race.lastSampleAt >= 65) {
        race.lastSampleAt = race.time;
        race.curLapSamples.push([Math.round(race.time - race.lapStartMs), Math.round(x * 100) / 100, Math.round(z * 100) / 100, Math.round(h * 100) / 100]);
      }
      if (race.ghostMesh && race.ghostSamples && race.time >= 0) {
        const lapT = race.time - race.lapStartMs;
        const gs = race.ghostSamples;
        let gi = 0;
        while (gi < gs.length - 1 && gs[gi + 1][0] <= lapT) gi++;
        const a = gs[gi], b = gs[Math.min(gs.length - 1, gi + 1)];
        const f = b[0] === a[0] ? 0 : Math.max(0, Math.min(1, (lapT - a[0]) / (b[0] - a[0])));
        race.ghostMesh.position.set(a[1] + (b[1] - a[1]) * f, 0.05, a[2] + (b[2] - a[2]) * f);
        race.ghostMesh.rotation.y = a[3] + Math.atan2(Math.sin(b[3] - a[3]), Math.cos(b[3] - a[3])) * f;
      }
      car.mesh.userData.animate(v, steer, dt, { throttle, offRoad, onIce: race.onIce });
      race.scrape *= Math.exp(-10 * dt);
      setScrapeSound(race.scrape);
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
      car.vx = (x - car.prevX) / Math.max(0.001, dt);
      car.vz = (z - car.prevZ) / Math.max(0.001, dt);
      car.prevX = x; car.prevZ = z;
      if (car.mesh.visible && Math.abs(v) > 10) world.spawnWheelSpray(x, z, h, v, false);
      car.mesh.userData.animate(v, steer, dt, { braking: v < a.v - 0.8 });

      if (mine && car.mesh.visible) {
        const dx = x - mine.x, dz = z - mine.z;
        const distSq = dx * dx + dz * dz;
        if (distSq < 85 * 85) nearby.push({ x, z, vx: car.vx, vz: car.vz, speed: v, distSq });
      }
    }
    car.mesh.position.set(x, 0.05, z);
    car.mesh.rotation.y = h;
  }

  if (mine) {
    nearby.sort((a, b) => a.distSq - b.distSq);
    const fx = Math.sin(mine.h), fz = Math.cos(mine.h);
    updateOpponentAudio(
      { x: mine.x, z: mine.z },
      { x: fx, z: fz },
      { x: fx * mine.v, z: fz * mine.v },
      nearby
    );
  }
}

const tmp = new THREE.Vector3(), look = new THREE.Vector3();
function followCamera(dt) {
  const targetCar = (race.finished && race.spectateId && race.cars.get(race.spectateId)?.mesh.visible)
    ? race.cars.get(race.spectateId) : null;
  const mine = targetCar
    ? { x: targetCar.mesh.position.x, z: targetCar.mesh.position.z, h: targetCar.mesh.rotation.y, v: race.mine.v }
    : race.mine;
  const [back, up] = [[11, 5], [19, 10], [0.2, 2.4]][cameraMode];
  const fx = Math.sin(mine.h), fz = Math.cos(mine.h);
  tmp.set(mine.x - fx * back, up, mine.z - fz * back);
  if (camera.userData.snap || cameraMode === 2) camera.position.copy(tmp);
  else camera.position.lerp(tmp, 1 - Math.exp(-7 * dt));
  camera.userData.snap = false;

  // Collision camera shake
  if (race.shake > 0.005) {
    camera.position.x += (Math.random() - 0.5) * race.shake;
    camera.position.y += (Math.random() - 0.5) * race.shake * 0.6;
    camera.position.z += (Math.random() - 0.5) * race.shake;
    race.shake *= Math.exp(-9 * dt);
  }

  // Dynamic FOV boost at high speed
  const speedRatio = Math.max(0, Math.min(1, (Math.abs(mine.v) - 18) / 32));
  const targetFov = 62 + speedRatio * 10;
  if (Math.abs(targetFov - camera.fov) > 0.05) {
    camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-6 * dt));
    camera.updateProjectionMatrix();
  }

  look.set(mine.x + fx * 7, 1.6, mine.z + fz * 7);
  camera.lookAt(look);
  race.cars.get(myId).mesh.visible = cameraMode !== 2 || Boolean(targetCar);
}

const slCtx = $('speedLines')?.getContext('2d');
function drawSpeedLines(speed) {
  const sl = $('speedLines');
  if (!slCtx || !sl) return;
  const ratio = Math.max(0, Math.min(1, (Math.abs(speed) - 32) / 18));
  if (ratio <= 0.02 || effectiveQuality === 'low') {
    sl.style.opacity = '0';
    return;
  }
  sl.style.opacity = String((ratio * 0.55).toFixed(2));
  const w = sl.width, h = sl.height;
  slCtx.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2;
  const maxR = Math.hypot(cx, cy);
  slCtx.strokeStyle = 'rgba(225, 240, 255, 0.45)';
  slCtx.lineWidth = 1.5;
  slCtx.beginPath();
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2 + (performance.now() * 0.003);
    const r0 = maxR * (0.64 + ((i * 37) % 10) * 0.02);
    slCtx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    slCtx.lineTo(cx + Math.cos(a) * maxR, cy + Math.sin(a) * maxR);
  }
  slCtx.stroke();
}

function drawLabels() {
  const nowMs = performance.now();
  for (const [id, car] of race.cars) {
    if (id === myId || !car.mesh.visible) continue;
    tmp.copy(car.mesh.position).setY(3.3);
    const distance = camera.position.distanceTo(tmp);
    tmp.project(camera);
    const visible = tmp.z < 1 && distance < 75;
    car.label.style.display = visible ? '' : 'none';
    if (visible) {
      const emote = car.emoteUntil > nowMs ? ` · ${car.emoteText}` : '';
      car.label.textContent = `${car.player.name}${emote}`;
      car.label.style.transform =
        `translate(${(tmp.x + 1) * innerWidth / 2}px, ${(1 - tmp.y) * innerHeight / 2}px) translate(-50%, -100%)`;
    }
    car.label.style.left = car.label.style.top = '0';
  }
}

const mapCtx = $('map').getContext('2d');
let mapPoint = () => [90, 90];
let outline = new Path2D();
function rebuildMapOutline(track) {
  const xs = track.pts.map(p => p.x), zs = track.pts.map(p => p.z);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const span = Math.max(maxX - minX, maxZ - minZ) || 1;
  const cx = (maxX + minX) / 2, cz = (maxZ + minZ) / 2;
  mapPoint = (x, z) => [90 - (x - cx) / span * 164, 90 - (z - cz) / span * 164];
  outline = new Path2D();
  track.pts.forEach((p, i) => outline[i ? 'lineTo' : 'moveTo'](...mapPoint(p.x, p.z)));
  outline.closePath();
}
rebuildMapOutline(currentTrack);

function drawHud() {
  const lapOf = progress => Math.min(race.laps, Math.max(1, Math.floor(progress / race.track.length) + 1));
  const index = race.order.findIndex(c => c[0] === myId);
  if (index >= 0) {
    const curLap = lapOf(race.order[index][6]);
    if (curLap > race.myLap && !race.finished) {
      const lapTime = race.time - race.lapStartMs;
      if (lapTime < race.bestLapMs && race.curLapSamples.length > 10) {
        race.bestLapMs = lapTime;
        store(localStorage, `cgp-ghost-${race.track.id}`, race.curLapSamples);
      }
      race.curLapSamples = [];
      race.lapStartMs = race.time;
      race.myLap = curLap;
      lapChime();
      toast(`Lap ${curLap} / ${race.laps}`);
    }
    $('position').textContent = `${index + 1} / ${race.order.length}`;
    $('lap').textContent = `${curLap} / ${race.laps}`;
    const done = race.order[index][7];
    $('timer').textContent = fmt(done ?? Math.max(0, race.time));
    $('notice').textContent = done !== null ? `Finished in position ${index + 1}!`
      : race.endsIn !== null ? `Winner is in: ${Math.ceil(race.endsIn / 1000)}s to finish` : '';
  }
  $('wrongWay').hidden = !race.wrongWay || race.finished;
  $('resetBtn').hidden = !race.canReset || race.finished;
  $('iceBadge').hidden = !race.onIce || race.finished;
  $('shieldBadge').hidden = !race.shielded || race.finished;
  $('slowBadge').hidden = (!race.slowed && performance.now() > race.slowUntil) || race.finished;
  $('bumpBadge').hidden = performance.now() > race.bumpUntil || race.finished;
  $('spectateBar').hidden = !race.finished;
  if (race.finished) {
    const sc = race.cars.get(race.spectateId);
    $('specName').textContent = sc ? `Watching: ${sc.player.name}` : 'Spectating';
  }
  const itemNames = { rocket: ['🚀', 'Candy Rocket'], snowball: ['❄️', 'Snowball'], shield: ['🛡️', "Santa's Shield"], jingle: ['🔔', 'Jingle Boost'] };
  const itemMeta = race.myItem ? itemNames[race.myItem] : null;
  $('itemSlot').hidden = !itemMeta || race.finished;
  if (itemMeta) {
    $('itemIcon').textContent = itemMeta[0];
    $('itemName').textContent = itemMeta[1];
  }
  $('driftFill').style.width = `${Math.round((race.mine?.driftCharge || 0) * 100)}%`;

  const spd = Math.abs(race.mine?.v || 0);
  $('kmh').textContent = Math.round(spd * 3.6);
  const gear = spd < 12 ? 1 : spd < 22 ? 2 : spd < 32 ? 3 : spd < 41 ? 4 : 5;
  $('gearBadge').textContent = `G${gear}`;
  $('rpmFill').style.width = `${Math.min(100, Math.round((spd / (race.spec?.maxSpeed || 46)) * 100))}%`;

  const listEl = $('standings');
  while (listEl.children.length < race.order.length) {
    const posEl = el('span'), dot = el('span', { className: 'dot' }),
      nameEl = el('span', { className: 'name' }), lapEl = el('span');
    listEl.appendChild(el('li', {}, posEl, dot, nameEl, lapEl));
  }
  while (listEl.children.length > race.order.length) listEl.lastChild.remove();
  for (let i = 0; i < race.order.length; i++) {
    const c = race.order[i];
    const car = race.cars.get(c[0]);
    const li = listEl.children[i];
    if (!car) { li.style.display = 'none'; continue; }
    li.style.display = '';
    li.className = c[0] === myId ? 'me' : '';
    li.children[0].textContent = i + 1;
    li.children[1].style.background = car.player.color;
    li.children[2].textContent = car.player.name;
    li.children[3].textContent = c[9] ? 'out' : c[7] !== null ? '🏁' : `L${lapOf(c[6])}`;
  }

  mapCtx.clearRect(0, 0, 180, 180);
  mapCtx.lineWidth = 8;
  mapCtx.strokeStyle = 'rgba(255,255,255,.55)';
  mapCtx.stroke(outline);
  const startPt = mapPoint(race.track.pts[0].x, race.track.pts[0].z);
  mapCtx.fillStyle = '#ffffff';
  mapCtx.fillRect(startPt[0] - 4, startPt[1] - 4, 8, 8);
  for (const [id, car] of race.cars) {
    if (!car.mesh.visible && id !== myId) continue;
    mapCtx.beginPath();
    mapCtx.arc(...mapPoint(car.mesh.position.x, car.mesh.position.z), id === myId ? 6 : 4, 0, Math.PI * 2);
    mapCtx.fillStyle = id === myId ? '#ffd166' : car.player.color;
    mapCtx.fill();
  }
}

let podium = null, pendingResults = null;

function stopPodium() {
  if (podium) {
    try { podium.dispose(); } catch { /* ignore */ }
    podium = null;
  }
}

function finishCeremony() {
  stopPodium();
  if (showcase) showcase.visible = true;
  if (pendingResults) {
    const res = pendingResults;
    pendingResults = null;
    showResults(res);
  }
}

$('podiumSkip').onclick = finishCeremony;
$('podiumPhoto').onclick = () => {
  try {
    if (usePostFX()) composer.render();
    else renderer.render(scene, camera);
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `christmas-gp-podium-${Date.now()}.png`;
    a.click();
    toast('Photo saved!');
  } catch { toast('Could not capture screenshot'); }
};

function startCeremony(results) {
  stopPodium();
  pendingResults = results;
  try {
    const data = buildPodiumData(results, myId);
    if (!data.top3.length || contextLost) { finishCeremony(); return; }
    if (showcase) showcase.visible = false;
    $('podiumTitle').textContent = `🏆 ${data.winnerName} wins!`;
    $('podiumSub').textContent = data.myLabel || 'Awarding trophies…';
    show('podium');
    podium = startPodiumCeremony({
      scene,
      camera,
      track: currentTrack,
      podiumData: data,
      onAwardBanner: txt => { $('podiumTitle').textContent = txt; },
      onComplete: finishCeremony
    });
  } catch (err) {
    console.error('Podium skipped:', err);
    finishCeremony();
  }
}

// ---------------------------------------------------------------- results
function showResults(results) {
  if (!results) return;
  stopPodium();
  engineSound(null);
  const winner = results[0];
  $('winner').textContent = winner.totalMs === null ? 'Race over' : `🏆 ${winner.name} wins!`;
  $('resultRows').replaceChildren(...results.map(r => el('tr', { className: r.id === myId ? 'me' : '' },
    ...[r.position, r.name, fmt(r.totalMs), r.bestLapMs === null ? '-' : fmt(r.bestLapMs)].map(v => el('td', { textContent: v })))));
  renderLobby();
  show('results');
}
socket.on('results', results => { endRaceScene(); startCeremony(results); });

initControls(
  () => screen === 'race',
  () => { cameraMode = (cameraMode + 1) % 3; },
  () => { if (race?.canReset) ask('resetCar'); },
  () => { if (race?.myItem && !race.finished) ask('useItem'); }
);

// ---------------------------------------------------------------- main loop & Auto quality scaler
let last = performance.now(), orbit = 0;
let fpsFrames = 0, fpsElapsed = 0;
let dbgFrames = 0, dbgElapsed = 0, curFps = 60;

renderer.setAnimationLoop(now => {
  const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
  last = now;
  if (contextLost || document.hidden) return;

  dbgFrames++;
  dbgElapsed += dt;
  if (dbgElapsed >= 1.0) {
    curFps = Math.round(dbgFrames / dbgElapsed);
    snapHz = Math.round(snapCount / dbgElapsed);
    dbgFrames = 0; dbgElapsed = 0; snapCount = 0;
    if (debugOn) {
      $('debugOverlay').textContent =
        `FPS: ${curFps} | Quality: ${effectiveQuality} | DrawCalls: ${renderer.info.render.calls}\n` +
        `Ping: ${pingMs} ms | Snap: ${snapHz} Hz | Size: ${lastSnapBytes} B | Tick: ${serverTickMs.toFixed(2)} ms`;
    }
  }

  // Auto quality scaler: measures average FPS over 3 seconds and steps down if < 45 FPS
  if (settings.quality === 'auto' && effectiveQuality !== 'low') {
    fpsFrames++;
    fpsElapsed += dt;
    if (fpsElapsed >= 3.0) {
      const avgFps = fpsFrames / fpsElapsed;
      fpsFrames = 0;
      fpsElapsed = 0;
      if (avgFps < 45) {
        effectiveQuality = effectiveQuality === 'high' ? 'medium' : 'low';
        applySettings();
      }
    }
  } else {
    fpsFrames = 0;
    fpsElapsed = 0;
  }

  let focus;
  if (race?.mine) {
    const input = predict(dt);
    drawCars(dt, input);
    followCamera(dt);
    drawLabels();
    drawSpeedLines(race.mine.v);
    const p = race.track.pts[race.mine.idx];
    const lat = p ? Math.abs((race.mine.x - p.x) * p.nx + (race.mine.z - p.z) * p.nz) : 0;
    engineSound(race.mine.v, {
      throttle: race.time >= 0 && !race.finished ? input.t : 0,
      offRoad: lat > race.track.halfWidth,
      onIce: race.onIce,
      dt
    });
    if (now - hudAt > 100) { hudAt = now; drawHud(); }
    focus = race.mine;
  } else if (podium) {
    podium.update(dt);
    focus = pointAt(currentTrack, 45, 0);
  } else {
    if (Math.abs(camera.fov - 62) > 0.1) { camera.fov = 62; camera.updateProjectionMatrix(); }
    orbit += dt * 0.15;
    const garage = screen === 'garage';
    if (garage && showcase) showcase.rotation.y += dt * 0.35;
    const r = garage ? 9 : 17;
    camera.position.set(showSpot.x + Math.sin(orbit) * r, garage ? 4 : 6.5, showSpot.z + Math.cos(orbit) * r);
    camera.lookAt(showSpot.x, garage ? -1.2 : 1.5, showSpot.z);
    focus = showSpot;
  }
  world.update(dt, focus);
  if (usePostFX()) composer.render();
  else renderer.render(scene, camera);
});

show('menu');
