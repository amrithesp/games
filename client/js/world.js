// The 3D snowy circuit and Christmas scenery. Everything is generated in code: no downloaded assets.
import * as THREE from 'three';
import { TRACK, HALF_WIDTH, WALL, pointAt } from '/shared/track.js';

let seed = 2026;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...opts });
const glow = color => new THREE.MeshBasicMaterial({ color });

function noiseTexture(base, spread, repeat) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 5000; i++) {
    g.fillStyle = `rgba(${rand() > 0.5 ? '255,255,255' : '40,60,100'},${rand() * spread})`;
    g.fillRect(rand() * 256, rand() * 256, 2, 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A flat strip that follows the circuit between two sideways offsets. */
function ribbon(from, to, y, material, vScale = 8) {
  const pos = [], uv = [], index = [];
  for (let i = 0; i <= TRACK.count; i++) {
    const p = TRACK.pts[i % TRACK.count];
    pos.push(p.x + p.nx * from, y, p.z + p.nz * from, p.x + p.nx * to, y, p.z + p.nz * to);
    const v = (i * TRACK.step) / vScale;
    uv.push(0, v, 1, v);
    if (i < TRACK.count) { const a = i * 2; index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, material);
  material.side = THREE.DoubleSide;
  mesh.receiveShadow = true;
  return mesh;
}

function instanced(geometry, material, transforms, castShadow = false) {
  const mesh = new THREE.InstancedMesh(geometry, material, transforms.length);
  const o = new THREE.Object3D();
  transforms.forEach((t, i) => {
    o.position.set(t.x, t.y, t.z);
    o.rotation.set(0, t.r || 0, 0);
    o.scale.setScalar(t.s || 1);
    o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
    if (t.color) mesh.setColorAt(i, new THREE.Color(t.color));
  });
  mesh.castShadow = castShadow;
  return mesh;
}

const clearOfRoad = (x, z, margin) => TRACK.pts.every(p => (p.x - x) ** 2 + (p.z - z) ** 2 > margin * margin);

export function buildWorld(scene) {
  scene.background = new THREE.Color('#14234a');
  scene.fog = new THREE.Fog('#14234a', 130, 520);

  scene.add(new THREE.HemisphereLight('#b9d0ff', '#4a5578', 1.35));
  const moon = new THREE.DirectionalLight('#dfe8ff', 1.7);
  moon.position.set(60, 90, 30);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  Object.assign(moon.shadow.camera, { left: -70, right: 70, top: 70, bottom: -70, far: 260 });
  scene.add(moon, moon.target);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), mat('#e6eefc', { map: noiseTexture('#e8effa', 0.22, 120) }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  scene.add(ribbon(-HALF_WIDTH, HALF_WIDTH, 0.06, mat('#77756f', { map: noiseTexture('#908d88', 0.35, 2), roughness: 0.9 })));
  for (const side of [-1, 1]) {
    scene.add(ribbon(side * HALF_WIDTH, side * (HALF_WIDTH + 0.5), 0.09, mat('#ffffff')));
  }

  // red and white kerb markers, and the snowbank barrier
  const kerbs = [], banks = [], poles = [], bulbs = [];
  for (let d = 0, i = 0; d < TRACK.length; d += 3, i++) {
    for (const side of [-1, 1]) {
      const p = pointAt(d, side * (HALF_WIDTH + 0.9));
      kerbs.push({ x: p.x, y: 0.2, z: p.z, r: p.heading, color: i % 2 ? '#c81d35' : '#f5f7ff' });
      const q = pointAt(d, side * (WALL + 3.2));
      if (clearOfRoad(q.x, q.z, WALL)) banks.push({ x: q.x, y: 0.1, z: q.z, s: 0.8 + rand() * 0.6, r: rand() * 6 });
    }
  }
  scene.add(instanced(new THREE.BoxGeometry(0.7, 0.35, 2.6), mat('#ffffff'), kerbs));
  scene.add(instanced(new THREE.IcosahedronGeometry(1.2, 0), mat('#dbe6fb', { flatShading: true }), banks));

  // strings of coloured lights along both sides
  const lamp = ['#ff4d5e', '#ffd166', '#4ade80', '#60a5fa'];
  for (let d = 0, i = 0; d < TRACK.length; d += 16) {
    for (const side of [-1, 1]) {
      const p = pointAt(d, side * (WALL + 2.2));
      poles.push({ x: p.x, y: 1.8, z: p.z });
      for (let k = 0; k < 6; k++, i++) {
        const q = pointAt(d + (k * 16) / 6, side * (WALL + 2.2));
        bulbs.push({ x: q.x, y: 3.5 - Math.sin((k / 6) * Math.PI) * 0.7, z: q.z, color: lamp[i % 4] });
      }
    }
  }
  scene.add(instanced(new THREE.CylinderGeometry(0.12, 0.12, 3.6, 6), mat('#8b1e2d'), poles));
  scene.add(instanced(new THREE.SphereGeometry(0.22, 8, 6), glow('#ffffff'), bulbs));

  // pine forest
  const trees = [];
  while (trees.length < 520) {
    const x = rand() * 560 - 280, z = rand() * 520 - 245;
    if (clearOfRoad(x, z, WALL + 7)) trees.push({ x, z, s: 0.8 + rand() * 0.9 });
  }
  const layer = (geo, material, y) => instanced(geo, material, trees.map(t => ({ ...t, y: y * t.s })), true);
  scene.add(layer(new THREE.CylinderGeometry(0.5, 0.7, 2, 6), mat('#4a3323'), 1));
  const green = mat('#1c5c43', { flatShading: true }), snow = mat('#eaf2ff', { flatShading: true });
  scene.add(layer(new THREE.ConeGeometry(3.4, 4.5, 8), green, 3.6));
  scene.add(layer(new THREE.ConeGeometry(2.6, 3.8, 8), green, 5.8));
  scene.add(layer(new THREE.ConeGeometry(1.7, 3, 8), snow, 7.8));

  // village houses with warm windows
  const spots = [];
  while (spots.length < 26) {
    const p = pointAt(rand() * TRACK.length, (rand() > 0.5 ? 1 : -1) * (WALL + 9 + rand() * 6));
    if (clearOfRoad(p.x, p.z, WALL + 7) && spots.every(s => Math.hypot(s.x - p.x, s.z - p.z) > 14)) spots.push(p);
  }
  const walls = ['#a8432f', '#8a6a4f', '#3f6e8c', '#b98a46'];
  spots.forEach((p, i) => {
    const house = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(7, 4.5, 6), mat(walls[i % 4]));
    body.position.y = 2.25;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(5.8, 3.2, 4), snow);
    roof.position.y = 6.1;
    roof.rotation.y = Math.PI / 4;
    house.add(body, roof);
    for (const x of [-2, 2]) for (const z of [-3.02, 3.02]) {
      const w = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 0.05), glow('#ffca6b'));
      w.position.set(x, 2.4, z);
      house.add(w);
    }
    house.position.set(p.x, 0, p.z);
    house.rotation.y = p.heading + Math.PI / 2;
    scene.add(house);
  });

  // snowmen and presents
  for (let i = 0; i < 22; i++) {
    const p = pointAt(rand() * TRACK.length, (i % 2 ? 1 : -1) * (WALL + 3.5));
    if (!clearOfRoad(p.x, p.z, WALL + 2)) continue;
    const g = new THREE.Group();
    if (i % 3) {
      [[1.1, 0.9], [0.8, 2.4], [0.55, 3.5]].forEach(([r, y]) => {
        const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 14, 10), mat('#f7faff'));
        ball.position.y = y;
        ball.castShadow = true;
        g.add(ball);
      });
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.8, 8), mat('#ff8c1a'));
      nose.position.set(0, 3.5, 0.8);
      nose.rotation.x = Math.PI / 2;
      const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.7, 10), mat('#1b1b22'));
      hat.position.y = 4.25;
      g.add(nose, hat);
    } else {
      const box = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat(lamp[i % 4]));
      box.position.y = 1;
      box.castShadow = true;
      const band = new THREE.Mesh(new THREE.BoxGeometry(2.05, 2.05, 0.4), mat('#fff3c4'));
      band.position.y = 1;
      g.add(box, band);
    }
    g.position.set(p.x, 0, p.z);
    // face the road
    const c = pointAt(0);
    g.rotation.y = Math.atan2(c.x - p.x, c.z - p.z);
    scene.add(g);
  }

  // the great tree in the infield
  const tree = new THREE.Group();
  const baubles = [];
  for (let i = 0; i < 4; i++) {
    const r = 15 - i * 3, y = 7 + i * 7;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, 11, 14), green);
    cone.position.y = y;
    tree.add(cone);
    for (let k = 0; k < r * 2; k++) {
      const a = (k / (r * 2)) * Math.PI * 2 + i;
      baubles.push({ x: Math.cos(a) * r * 0.86, y: y - 4, z: Math.sin(a) * r * 0.86, color: lamp[k % 4] });
    }
  }
  tree.add(instanced(new THREE.SphereGeometry(0.7, 8, 6), glow('#ffffff'), baubles));
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(2.8), glow('#ffe27a'));
  star.position.y = 35;
  tree.add(star);
  let spot = { x: 0, z: -60 };
  for (let i = 0; i < 400 && !clearOfRoad(spot.x, spot.z, 32); i++) spot = { x: rand() * 240 - 120, z: rand() * 200 - 100 };
  tree.position.set(spot.x, 0, spot.z);
  scene.add(tree);

  // start / finish line and arch
  for (let col = 0; col < 12; col++) for (let row = 0; row < 2; row++) {
    const p = pointAt(row * 1.5, -HALF_WIDTH + 0.75 + col * 1.5);
    const tile = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.04, 1.5), mat((col + row) % 2 ? '#111111' : '#ffffff'));
    tile.position.set(p.x, 0.09, p.z);
    tile.rotation.y = p.heading;
    scene.add(tile);
  }
  const arch = new THREE.Group();
  for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
    const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 1, 10), mat(i % 2 ? '#c81d35' : '#ffffff'));
    seg.position.set(side * (HALF_WIDTH + 2), 0.5 + i, 0);
    arch.add(seg);
  }
  const banner = document.createElement('canvas');
  banner.width = 1024; banner.height = 112;
  const g = banner.getContext('2d');
  g.fillStyle = '#9c1228'; g.fillRect(0, 0, 1024, 112);
  g.fillStyle = '#ffe9a8'; g.font = 'bold 62px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('★  CHRISTMAS GRAND PRIX  ★', 512, 58);
  const tex = new THREE.CanvasTexture(banner);
  tex.colorSpace = THREE.SRGBColorSpace;
  for (const dir of [0, Math.PI]) {
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(HALF_WIDTH * 2 + 5, 2.6), new THREE.MeshBasicMaterial({ map: tex }));
    sign.position.set(0, 9.6, dir ? 0.05 : -0.05);
    sign.rotation.y = dir ? 0 : Math.PI;
    arch.add(sign);
  }
  const s = pointAt(0);
  arch.position.set(s.x, 0, s.z);
  arch.rotation.y = s.heading;
  scene.add(arch);

  // falling snow, kept around the camera
  const flakes = new Float32Array(2400 * 3);
  for (let i = 0; i < flakes.length; i += 3) {
    flakes[i] = rand() * 160 - 80; flakes[i + 1] = rand() * 50; flakes[i + 2] = rand() * 160 - 80;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(flakes, 3));
  const dot = document.createElement('canvas');
  dot.width = dot.height = 32;
  const d2 = dot.getContext('2d');
  d2.fillStyle = '#fff';
  d2.arc(16, 16, 14, 0, Math.PI * 2);
  d2.fill();
  const snowfall = new THREE.Points(geo, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(dot), size: 0.22, transparent: true, opacity: 0.8, depthWrite: false }));
  snowfall.frustumCulled = false;
  scene.add(snowfall);

  return {
    moon,
    snowfall,
    update(dt, focus) {
      snowfall.position.set(focus.x, 0, focus.z);
      for (let i = 0; i < flakes.length; i += 3) {
        flakes[i + 1] -= dt * (4 + (i % 7) * 0.4);
        flakes[i] += Math.sin(flakes[i + 1] * 0.3 + i) * dt;
        if (flakes[i + 1] < 0) flakes[i + 1] += 50;
      }
      geo.attributes.position.needsUpdate = true;
      moon.position.set(focus.x + 40, 80, focus.z + 25);
      moon.target.position.set(focus.x, 0, focus.z);
    }
  };
}
