// Procedural 3D worlds for all 3 Christmas Grand Prix maps.
// Everything is generated in code using Three.js r170 features (InstancedMesh, CanvasTexture, GPU Points, Shader sky).
import * as THREE from 'three';
import { DEFAULT_MAP, getTrack, pointAt } from '/shared/track.js';

function makeRng(initial = 2026) {
  let seed = initial;
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

const mat = (color, opts = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...opts });
const glowMat = (color, intensity = 1.6) => new THREE.MeshStandardMaterial({
  color,
  emissive: color,
  emissiveIntensity: intensity,
  roughness: 0.35
});

function noiseTexture(base, spread, repeat, rand) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 4500; i++) {
    g.fillStyle = `rgba(${rand() > 0.5 ? '255,255,255' : '35,55,95'},${(rand() * spread).toFixed(3)})`;
    g.fillRect(rand() * 256, rand() * 256, 2, 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(repeat, repeat);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function roadTexture(baseColor, rand) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = baseColor;
  g.fillRect(0, 0, 256, 256);
  // Subtle surface grain
  for (let i = 0; i < 3500; i++) {
    g.fillStyle = `rgba(${rand() > 0.45 ? '235,242,255' : '25,30,42'},${(rand() * 0.14).toFixed(3)})`;
    g.fillRect(rand() * 256, rand() * 256, 2, 3);
  }
  // Frosty shoulders near road edges
  const gradL = g.createLinearGradient(0, 0, 36, 0);
  gradL.addColorStop(0, 'rgba(235,244,255,0.42)');
  gradL.addColorStop(1, 'rgba(235,244,255,0)');
  g.fillStyle = gradL;
  g.fillRect(0, 0, 36, 256);
  const gradR = g.createLinearGradient(256, 0, 220, 0);
  gradR.addColorStop(0, 'rgba(235,244,255,0.42)');
  gradR.addColorStop(1, 'rgba(235,244,255,0)');
  g.fillStyle = gradR;
  g.fillRect(220, 0, 36, 256);
  // Dashed centre lane marking
  g.fillStyle = 'rgba(255,245,214,0.85)';
  g.fillRect(124, 18, 8, 92);
  g.fillRect(124, 146, 8, 92);

  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function candyStripeTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 64, 128);
  g.fillStyle = '#d7263d';
  for (let y = -64; y < 192; y += 32) {
    g.beginPath();
    g.moveTo(0, y); g.lineTo(64, y + 32);
    g.lineTo(64, y + 48); g.lineTo(0, y + 16);
    g.closePath();
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function ribbon(track, from, to, y, material, vScale = 8, startIdx = 0, endIdx = track.count) {
  const pos = [], uv = [], index = [];
  const total = Math.max(1, endIdx - startIdx);
  for (let k = 0; k <= total; k++) {
    const i = (startIdx + k) % track.count;
    const p = track.pts[i];
    pos.push(p.x + p.nx * from, y, p.z + p.nz * from, p.x + p.nx * to, y, p.z + p.nz * to);
    const v = (k * track.step) / vScale;
    uv.push(0, v, 1, v);
    if (k < total) {
      const a = k * 2;
      index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  material.side = THREE.DoubleSide;
  const mesh = new THREE.Mesh(g, material);
  mesh.receiveShadow = true;
  return mesh;
}

function instanced(geometry, material, transforms, castShadow = false, receiveShadow = false) {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, transforms.length));
  mesh.count = transforms.length;
  const o = new THREE.Object3D();
  transforms.forEach((t, i) => {
    o.position.set(t.x, t.y, t.z);
    o.rotation.set(t.rx || 0, t.r || 0, t.rz || 0);
    o.scale.set(t.sx || t.s || 1, t.sy || t.s || 1, t.sz || t.s || 1);
    o.updateMatrix();
    mesh.setMatrixAt(i, o.matrix);
    if (t.color) mesh.setColorAt(i, new THREE.Color(t.color));
  });
  mesh.castShadow = castShadow;
  mesh.receiveShadow = receiveShadow;
  return mesh;
}

const clearOfRoad = (track, x, z, margin) => {
  const m2 = margin * margin;
  for (let i = 0; i < track.pts.length; i += 2) {
    const p = track.pts[i];
    if ((p.x - x) ** 2 + (p.z - z) ** 2 <= m2) return false;
  }
  return true;
};

function createSkyDome(theme) {
  const geo = new THREE.SphereGeometry(760, 28, 16);
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color(theme.skyTop) },
      horizonColor: { value: new THREE.Color(theme.skyHorizon) },
      sunsetGlow: { value: theme.sunset ? 1.0 : 0.0 },
      sunDir: { value: new THREE.Vector3(...theme.sunPos).normalize() }
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 horizonColor;
      uniform float sunsetGlow;
      uniform vec3 sunDir;
      varying vec3 vDir;
      void main() {
        float h = clamp(vDir.y * 1.4 + 0.08, 0.0, 1.0);
        vec3 col = mix(horizonColor, topColor, pow(h, 0.68));
        if (sunsetGlow > 0.5) {
          float sunDot = max(dot(normalize(vDir), sunDir), 0.0);
          col += vec3(1.0, 0.45, 0.18) * pow(sunDot, 7.0) * 0.65;
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  const mesh = new THREE.Mesh(geo, m);
  mesh.frustumCulled = false;
  return mesh;
}

export function buildWorld(scene, track = getTrack(DEFAULT_MAP)) {
  const rand = makeRng(track.id === 'alpine' ? 4099 : track.id === 'northpole' ? 7717 : 2026);
  const theme = track.theme;
  const HALF_WIDTH = track.halfWidth;
  const WALL = track.wall;
  const root = new THREE.Group();
  scene.add(root);
  const add = (...objs) => root.add(...objs);

  scene.background = new THREE.Color(theme.fogColor);
  scene.fog = new THREE.Fog(theme.fogColor, theme.fogNear, theme.fogFar);

  // Sky dome, stars, moon/sun, clouds, optional aurora
  add(createSkyDome(theme));

  if (theme.stars) {
    const starPos = new Float32Array(700 * 3);
    for (let i = 0; i < starPos.length; i += 3) {
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(0.12 + rand() * 0.88);
      const r = 680;
      starPos[i] = Math.sin(phi) * Math.cos(theta) * r;
      starPos[i + 1] = Math.cos(phi) * r;
      starPos[i + 2] = Math.sin(phi) * Math.sin(theta) * r;
    }
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    add(new THREE.Points(sGeo, new THREE.PointsMaterial({
      color: '#ffffff',
      size: 2.2,
      sizeAttenuation: false,
      transparent: true,
      opacity: theme.sunset ? 0.45 : 0.88,
      fog: false
    })));
  }

  // Moon or low sunset sun
  const celDir = new THREE.Vector3(...theme.sunPos).normalize();
  const celOrb = new THREE.Mesh(
    new THREE.SphereGeometry(theme.sunset ? 28 : 20, 18, 14),
    new THREE.MeshBasicMaterial({ color: theme.sunset ? '#ffbb77' : '#f4f7ff', fog: false })
  );
  celOrb.position.copy(celDir).multiplyScalar(580);
  add(celOrb);

  // Soft drifting clouds
  const cloudTransforms = Array.from({ length: 24 }, () => ({
    x: rand() * 840 - 420,
    y: 120 + rand() * 45,
    z: rand() * 840 - 420,
    sx: 24 + rand() * 28,
    sy: 3.5 + rand() * 3,
    sz: 14 + rand() * 16,
    r: rand() * Math.PI
  }));
  const clouds = instanced(
    new THREE.IcosahedronGeometry(1, 2),
    new THREE.MeshBasicMaterial({
      color: theme.sunset ? '#f7a08a' : '#7b99cc',
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      fog: false
    }),
    cloudTransforms
  );
  add(clouds);

  let auroraMesh = null;
  if (theme.aurora) {
    const aGeo = new THREE.PlaneGeometry(520, 95, 36, 4);
    const pos = aGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      pos.setZ(i, Math.sin(x * 0.018) * 45 + Math.cos(x * 0.04) * 18);
    }
    aGeo.computeVertexNormals();
    const aMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
      uniforms: { time: { value: 0 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float time;
        varying vec2 vUv;
        void main() {
          float wave = sin(vUv.x * 16.0 + time * 0.9) * 0.5 + 0.5;
          float band = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));
          float edge = smoothstep(0.0, 0.15, vUv.x) * (1.0 - smoothstep(0.85, 1.0, vUv.x));
          vec3 c1 = vec3(0.15, 0.95, 0.62);
          vec3 c2 = vec3(0.35, 0.55, 1.0);
          vec3 col = mix(c1, c2, wave);
          gl_FragColor = vec4(col, band * edge * (0.28 + 0.22 * wave));
        }
      `
    });
    auroraMesh = new THREE.Mesh(aGeo, aMat);
    auroraMesh.position.set(0, 175, -260);
    add(auroraMesh);
  }

  // Lighting
  add(new THREE.HemisphereLight(theme.ambientColor, theme.groundAmbient, 1.25));
  const moon = new THREE.DirectionalLight(theme.sunColor, theme.sunIntensity);
  moon.position.set(...theme.sunPos);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  moon.shadow.bias = -0.0005;
  Object.assign(moon.shadow.camera, { left: -65, right: 65, top: 65, bottom: -65, near: 10, far: 260 });
  add(moon, moon.target);

  // Ground
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1600, 1600),
    mat(theme.groundColor, { map: noiseTexture(theme.groundColor, 0.18, 120, rand), roughness: 0.92 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  add(ground);

  // Textured road + edge lines + ice patches
  add(ribbon(track, -HALF_WIDTH, HALF_WIDTH, 0.06, mat(theme.roadColor, {
    map: roadTexture(theme.roadColor, rand),
    roughness: 0.85
  }), 14));
  for (const side of [-1, 1]) {
    add(ribbon(track, side * (HALF_WIDTH - 0.35), side * (HALF_WIDTH + 0.15), 0.08, mat('#f8fafc', { roughness: 0.6 })));
  }
  if (track.iceZones?.length) {
    const iceMat = new THREE.MeshPhysicalMaterial({
      color: '#93e5ff',
      roughness: 0.08,
      metalness: 0.15,
      clearcoat: 1.0,
      transparent: true,
      opacity: 0.58
    });
    for (const [startM, endM] of track.iceZones) {
      const sIdx = Math.max(0, Math.floor(startM / track.step));
      const eIdx = Math.min(track.count, Math.ceil(endM / track.step));
      if (eIdx > sIdx) add(ribbon(track, -HALF_WIDTH + 0.6, HALF_WIDTH - 0.6, 0.085, iceMat, 12, sIdx, eIdx));
    }
  }

  // Banked-looking kerbs + snowbanks
  const kerbs = [], banks = [], poles = [], bulbs = [], lampPosts = [], lampHeads = [];
  for (let d = 0, i = 0; d < track.length; d += 3, i++) {
    for (const side of [-1, 1]) {
      const p = pointAt(track, d, side * (HALF_WIDTH + 0.95));
      kerbs.push({
        x: p.x, y: 0.22, z: p.z, r: p.heading, rz: side * -0.18,
        color: i % 2 ? theme.kerbA : theme.kerbB
      });
      const q = pointAt(track, d, side * (WALL + 3.1));
      if (clearOfRoad(track, q.x, q.z, WALL)) {
        banks.push({ x: q.x, y: 0.15, z: q.z, s: 0.85 + rand() * 0.65, r: rand() * 6 });
      }
    }
  }
  add(instanced(new THREE.BoxGeometry(0.95, 0.36, 2.7), mat('#ffffff', { roughness: 0.5 }), kerbs, false, true));
  add(instanced(new THREE.IcosahedronGeometry(1.25, 0), mat('#dbe6fb', { flatShading: true }), banks));

  // Fairy-light garlands and street lamps along barriers
  const lampColors = ['#ff4d5e', '#ffd166', '#4ade80', '#60a5fa'];
  for (let d = 0, i = 0; d < track.length; d += 18) {
    for (const side of [-1, 1]) {
      const p = pointAt(track, d, side * (WALL + 2.2));
      poles.push({ x: p.x, y: 1.8, z: p.z });
      for (let k = 0; k < 5; k++, i++) {
        const q = pointAt(track, d + (k * 18) / 5, side * (WALL + 2.2));
        bulbs.push({ x: q.x, y: 3.4 - Math.sin((k / 5) * Math.PI) * 0.65, z: q.z, color: lampColors[i % 4] });
      }
      if (d % 54 === 0 && side === 1) {
        const lp = pointAt(track, d, side * (WALL + 4.0));
        lampPosts.push({ x: lp.x, y: 3.5, z: lp.z });
        lampHeads.push({ x: lp.x, y: 7.1, z: lp.z });
      }
    }
  }
  add(instanced(new THREE.CylinderGeometry(0.12, 0.12, 3.6, 6), mat('#8b1e2d'), poles));
  add(instanced(new THREE.SphereGeometry(0.22, 8, 6), glowMat('#ffffff', 2.2), bulbs));
  add(instanced(new THREE.CylinderGeometry(0.14, 0.18, 7.0, 6), mat('#1f2937', { metalness: 0.6 }), lampPosts));
  add(instanced(new THREE.SphereGeometry(0.45, 10, 8), glowMat('#ffe599', 2.6), lampHeads));

  // Pine forest (lit with snow caps, instanced)
  const trees = [];
  const treeTarget = theme.scenery === 'alpine' ? 620 : 480;
  let tries = 0;
  while (trees.length < treeTarget && tries < 6000) {
    tries++;
    const x = rand() * 640 - 320, z = rand() * 600 - 290;
    if (clearOfRoad(track, x, z, WALL + 8)) trees.push({ x, z, s: 0.8 + rand() * 0.95 });
  }
  const green = mat('#1c5c43', { flatShading: true });
  const snowMat = mat('#eaf2ff', { flatShading: true });
  const treeLayer = (geo, material, y) => instanced(geo, material, trees.map(t => ({ ...t, y: y * t.s })), true);
  add(treeLayer(new THREE.CylinderGeometry(0.5, 0.7, 2, 6), mat('#4a3323'), 1));
  add(treeLayer(new THREE.ConeGeometry(3.4, 4.5, 8), green, 3.6));
  add(treeLayer(new THREE.ConeGeometry(2.6, 3.8, 8), green, 5.8));
  add(treeLayer(new THREE.ConeGeometry(1.7, 3, 8), snowMat, 7.8));

  // Candy-cane poles (instanced)
  const candyGeo = new THREE.CylinderGeometry(0.25, 0.25, 4.4, 10);
  const candyMat = mat('#ffffff', { map: candyStripeTexture(), roughness: 0.4 });
  const candies = [];
  for (let d = 24; d < track.length; d += theme.scenery === 'northpole' ? 42 : 90) {
    for (const side of [-1, 1]) {
      const p = pointAt(track, d, side * (WALL + 2.8));
      if (clearOfRoad(track, p.x, p.z, WALL + 1)) candies.push({ x: p.x, y: 2.2, z: p.z, r: p.heading });
    }
  }
  if (candies.length) add(instanced(candyGeo, candyMat, candies, true));

  // Gift boxes (instanced)
  const gifts = [];
  const giftCount = theme.scenery === 'northpole' ? 46 : 24;
  for (let i = 0; i < giftCount; i++) {
    const p = pointAt(track, rand() * track.length, (i % 2 ? 1 : -1) * (WALL + 4.5 + rand() * 3));
    if (!clearOfRoad(track, p.x, p.z, WALL + 2)) continue;
    const sc = theme.scenery === 'northpole' && i % 3 === 0 ? 2.4 : 1.0 + rand() * 0.6;
    gifts.push({ x: p.x, y: sc, z: p.z, s: sc, r: rand() * Math.PI, color: lampColors[i % 4] });
  }
  if (gifts.length) {
    add(instanced(new THREE.BoxGeometry(2, 2, 2), mat('#ffffff', { roughness: 0.45 }), gifts, true));
    add(instanced(new THREE.BoxGeometry(2.08, 2.08, 0.35), mat('#fde047', { roughness: 0.3 }), gifts.map(g => ({ ...g, color: undefined }))));
  }

  // Snowmen & Reindeer along the track
  for (let i = 0; i < 16; i++) {
    const p = pointAt(track, (i / 16) * track.length + 14, (i % 2 ? 1 : -1) * (WALL + 4.2));
    if (!clearOfRoad(track, p.x, p.z, WALL + 2)) continue;
    const g = new THREE.Group();
    if (i % 2 === 0) {
      // Snowman
      [[1.05, 0.9], [0.75, 2.3], [0.52, 3.35]].forEach(([r, y]) => {
        const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 9), snowMat);
        ball.position.y = y;
        ball.castShadow = true;
        g.add(ball);
      });
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.75, 8), mat('#ff8c1a'));
      nose.position.set(0, 3.35, 0.72);
      nose.rotation.x = Math.PI / 2;
      const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.65, 10), mat('#1b1b22'));
      hat.position.y = 4.05;
      g.add(nose, hat);
    } else {
      // Stylised Reindeer
      const fur = mat('#7c4d2b');
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.85, 1.7), fur);
      body.position.y = 1.25;
      body.castShadow = true;
      const neck = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.85, 0.45), fur);
      neck.position.set(0, 1.85, 0.65);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.48, 0.75), fur);
      head.position.set(0, 2.25, 0.88);
      const redNose = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 6), glowMat('#ff2b3d', 2.4));
      redNose.position.set(0, 2.25, 1.3);
      g.add(body, neck, head, redNose);
      for (const lx of [-0.28, 0.28]) {
        for (const lz of [-0.55, 0.55]) {
          const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.08, 0.9, 6), fur);
          leg.position.set(lx, 0.45, lz);
          g.add(leg);
        }
        const antler = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.65, 5), mat('#d6b98c'));
        antler.position.set(lx * 0.9, 2.7, 0.72);
        antler.rotation.z = lx > 0 ? -0.4 : 0.4;
        g.add(antler);
      }
    }
    g.position.set(p.x, 0, p.z);
    g.rotation.y = p.heading + (i % 2 ? -Math.PI / 2 : Math.PI / 2);
    add(g);
  }

  // Grandstands near the start straight
  for (const side of [-1, 1]) {
    const gp = pointAt(track, -16, side * (WALL + 11));
    const stand = new THREE.Group();
    for (let tier = 0; tier < 4; tier++) {
      const bench = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.9, 34), mat(tier % 2 ? '#8b1e2d' : '#1e3a5f'));
      bench.position.set(side * tier * 2.4, 0.45 + tier * 0.9, 0);
      bench.castShadow = true;
      stand.add(bench);
    }
    const roof = new THREE.Mesh(new THREE.BoxGeometry(11, 0.4, 35), mat('#f1f5f9'));
    roof.position.set(side * 4.5, 6.4, 0);
    stand.add(roof);
    stand.position.set(gp.x, 0, gp.z);
    stand.rotation.y = gp.heading;
    add(stand);
  }

  // Per-map hero landmarks
  if (theme.scenery === 'village') {
    const spots = [];
    while (spots.length < 24) {
      const p = pointAt(track, rand() * track.length, (rand() > 0.5 ? 1 : -1) * (WALL + 10 + rand() * 7));
      if (clearOfRoad(track, p.x, p.z, WALL + 8) && spots.every(s => Math.hypot(s.x - p.x, s.z - p.z) > 15)) spots.push(p);
    }
    const walls = ['#a8432f', '#8a6a4f', '#3f6e8c', '#b98a46'];
    spots.forEach((p, i) => {
      const house = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(7, 4.5, 6), mat(walls[i % 4]));
      body.position.y = 2.25;
      body.castShadow = true;
      const roof = new THREE.Mesh(new THREE.ConeGeometry(5.8, 3.2, 4), snowMat);
      roof.position.y = 6.1;
      roof.rotation.y = Math.PI / 4;
      house.add(body, roof);
      const winMat = glowMat('#ffca6b', 2.0);
      for (const x of [-2, 2]) for (const z of [-3.02, 3.02]) {
        const w = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 0.05), winMat);
        w.position.set(x, 2.4, z);
        house.add(w);
      }
      house.position.set(p.x, 0, p.z);
      house.rotation.y = p.heading + Math.PI / 2;
      add(house);
    });
  } else if (theme.scenery === 'alpine') {
    // Frozen lake in the eastern valley + rocky mountain cliffs
    const lake = new THREE.Mesh(
      new THREE.CircleGeometry(68, 32),
      new THREE.MeshPhysicalMaterial({ color: '#7dd3fc', roughness: 0.06, metalness: 0.2, clearcoat: 1 })
    );
    lake.rotation.x = -Math.PI / 2;
    lake.position.set(165, 0.04, 15);
    if (clearOfRoad(track, 165, 15, 22)) add(lake);

    const rocks = [];
    for (let i = 0; i < 48; i++) {
      const ang = (i / 48) * Math.PI * 2;
      const rad = 265 + rand() * 80;
      const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
      if (clearOfRoad(track, x, z, WALL + 18)) {
        const h = 18 + rand() * 34;
        rocks.push({ x, y: h * 0.4, z, sx: 14 + rand() * 14, sy: h, sz: 14 + rand() * 14, r: rand() * 6 });
      }
    }
    if (rocks.length) add(instanced(new THREE.DodecahedronGeometry(1, 0), mat('#5b6b82', { flatShading: true }), rocks));
  } else if (theme.scenery === 'northpole') {
    // Glowing elf factory buildings & candy-cane arches
    const factorySpots = [[0, 20], [-75, 45], [75, -40], [-105, -75]];
    factorySpots.forEach(([fx, fz], i) => {
      if (!clearOfRoad(track, fx, fz, WALL + 14)) return;
      const fac = new THREE.Group();
      const hall = new THREE.Mesh(new THREE.BoxGeometry(26, 12, 18), mat(i % 2 ? '#9f1d35' : '#196348'));
      hall.position.y = 6;
      hall.castShadow = true;
      const roof = new THREE.Mesh(new THREE.BoxGeometry(27.5, 1.8, 19.5), snowMat);
      roof.position.y = 12.6;
      const chimney = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 2.0, 9, 8), candyMat);
      chimney.position.set(7, 17, 4);
      fac.add(hall, roof, chimney);
      const winMat = glowMat('#ffb703', 2.4);
      for (let wx = -9; wx <= 9; wx += 4.5) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(2.4, 3.2, 0.2), winMat);
        win.position.set(wx, 5.5, 9.05);
        const winB = win.clone();
        winB.position.z = -9.05;
        fac.add(win, winB);
      }
      fac.position.set(fx, 0, fz);
      add(fac);
    });

    // Candy-cane arches along key sections
    for (const dist of [280, 740, 1140]) {
      const p = pointAt(track, dist, 0);
      const arch = new THREE.Group();
      for (const side of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 9.5, 10), candyMat);
        post.position.set(side * (HALF_WIDTH + 2.5), 4.75, 0);
        arch.add(post);
      }
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, (HALF_WIDTH + 3) * 2, 10), candyMat);
      beam.rotation.z = Math.PI / 2;
      beam.position.y = 9.5;
      arch.add(beam);
      arch.position.set(p.x, 0, p.z);
      arch.rotation.y = p.heading;
      add(arch);
    }
  }

  // Glowing giant Christmas tree landmark
  const landmarkTree = new THREE.Group();
  const baubles = [];
  for (let i = 0; i < 4; i++) {
    const r = 14 - i * 2.8, y = 7 + i * 7;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(r, 11, 14), green);
    cone.position.y = y;
    landmarkTree.add(cone);
    for (let k = 0; k < r * 2; k++) {
      const a = (k / (r * 2)) * Math.PI * 2 + i;
      baubles.push({ x: Math.cos(a) * r * 0.86, y: y - 4, z: Math.sin(a) * r * 0.86, color: lampColors[k % 4] });
    }
  }
  landmarkTree.add(instanced(new THREE.SphereGeometry(0.7, 8, 6), glowMat('#ffffff', 2.4), baubles));
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(2.8), glowMat('#ffe27a', 3.0));
  star.position.y = 35;
  landmarkTree.add(star);
  let treeSpot = { x: 0, z: -60 };
  for (let i = 0; i < 400 && !clearOfRoad(track, treeSpot.x, treeSpot.z, 30); i++) {
    treeSpot = { x: rand() * 240 - 120, z: rand() * 200 - 100 };
  }
  landmarkTree.position.set(treeSpot.x, 0, treeSpot.z);
  add(landmarkTree);

  // Start / finish line, checkered banner arch & start lights
  const tiles = [];
  for (let col = 0; col < 14; col++) {
    for (let row = 0; row < 2; row++) {
      const lat = -HALF_WIDTH + 0.75 + col * ((HALF_WIDTH * 2) / 14);
      const p = pointAt(track, row * 1.5, lat);
      tiles.push({ x: p.x, y: 0.09, z: p.z, r: p.heading, color: (col + row) % 2 ? '#111111' : '#ffffff' });
    }
  }
  add(instanced(new THREE.BoxGeometry((HALF_WIDTH * 2) / 14, 0.04, 1.5), mat('#ffffff'), tiles));

  const arch = new THREE.Group();
  for (const side of [-1, 1]) {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 10, 10), candyMat);
    col.position.set(side * (HALF_WIDTH + 2.2), 5, 0);
    arch.add(col);
  }
  const banner = document.createElement('canvas');
  banner.width = 1024; banner.height = 128;
  const bg = banner.getContext('2d');
  // Checkered trim + title
  for (let x = 0; x < 1024; x += 32) {
    bg.fillStyle = (x / 32) % 2 ? '#111827' : '#ffffff';
    bg.fillRect(x, 0, 32, 18);
    bg.fillRect(x, 110, 32, 18);
  }
  bg.fillStyle = '#9c1228';
  bg.fillRect(0, 18, 1024, 92);
  bg.fillStyle = '#ffe9a8';
  bg.font = 'bold 54px Georgia, serif';
  bg.textAlign = 'center';
  bg.textBaseline = 'middle';
  bg.fillText(`★  ${track.name.toUpperCase()}  ★`, 512, 65);
  const bannerTex = new THREE.CanvasTexture(banner);
  bannerTex.colorSpace = THREE.SRGBColorSpace;
  for (const dir of [0, Math.PI]) {
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(HALF_WIDTH * 2 + 5.5, 2.7),
      new THREE.MeshBasicMaterial({ map: bannerTex })
    );
    sign.position.set(0, 9.6, dir ? 0.12 : -0.12);
    sign.rotation.y = dir ? 0 : Math.PI;
    arch.add(sign);
  }

  // Start gantry lights (3 red bulbs that turn bright green on GO)
  const lightBox = new THREE.Mesh(new THREE.BoxGeometry(5.2, 1.2, 0.5), mat('#111827'));
  lightBox.position.set(0, 7.6, 0);
  arch.add(lightBox);
  const startBulbs = [-1.5, 0, 1.5].map(lx => {
    const bMat = glowMat('#331015', 0.4);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.36, 10, 8), bMat);
    bulb.position.set(lx, 7.6, -0.32);
    arch.add(bulb);
    return bMat;
  });

  const startPose = pointAt(track, 0);
  arch.position.set(startPose.x, 0, startPose.z);
  arch.rotation.y = startPose.heading;
  add(arch);

  // Falling snow particles around the camera (recycled GPU Points, zero allocations per frame)
  const MAX_FLAKES = 2400;
  const flakes = new Float32Array(MAX_FLAKES * 3);
  for (let i = 0; i < flakes.length; i += 3) {
    flakes[i] = rand() * 160 - 80;
    flakes[i + 1] = rand() * 50;
    flakes[i + 2] = rand() * 160 - 80;
  }
  const snowGeo = new THREE.BufferGeometry();
  snowGeo.setAttribute('position', new THREE.BufferAttribute(flakes, 3));
  const dot = document.createElement('canvas');
  dot.width = dot.height = 32;
  const d2 = dot.getContext('2d');
  const radGrad = d2.createRadialGradient(16, 16, 2, 16, 16, 14);
  radGrad.addColorStop(0, 'rgba(255,255,255,1)');
  radGrad.addColorStop(1, 'rgba(255,255,255,0)');
  d2.fillStyle = radGrad;
  d2.fillRect(0, 0, 32, 32);
  const dotTex = new THREE.CanvasTexture(dot);
  const snowfall = new THREE.Points(snowGeo, new THREE.PointsMaterial({
    map: dotTex,
    size: 0.28,
    transparent: true,
    opacity: 0.85,
    depthWrite: false
  }));
  snowfall.frustumCulled = false;
  add(snowfall);

  // Pooled wheel snow-spray & collision puff + spark particles (recycled ring buffers)
  const POOL = 320;
  const sprayPos = new Float32Array(POOL * 3);
  const sprayVel = new Float32Array(POOL * 3);
  const sprayLife = new Float32Array(POOL);
  const sprayGeo = new THREE.BufferGeometry();
  sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3));
  const sprayMesh = new THREE.Points(sprayGeo, new THREE.PointsMaterial({
    map: dotTex,
    size: 0.55,
    color: '#eef6ff',
    transparent: true,
    opacity: 0.65,
    depthWrite: false
  }));
  sprayMesh.frustumCulled = false;
  add(sprayMesh);
  let sprayHead = 0;

  const SPARK_POOL = 160;
  const sparkPos = new Float32Array(SPARK_POOL * 3);
  const sparkVel = new Float32Array(SPARK_POOL * 3);
  const sparkLife = new Float32Array(SPARK_POOL);
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  const sparkMesh = new THREE.Points(sparkGeo, new THREE.PointsMaterial({
    map: dotTex,
    size: 0.42,
    color: '#ffb703',
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false
  }));
  sparkMesh.frustumCulled = false;
  add(sparkMesh);
  let sparkHead = 0;

  function emitSpray(x, y, z, vx, vy, vz, life = 0.45) {
    const i = sprayHead;
    sprayHead = (sprayHead + 1) % POOL;
    sprayPos[i * 3] = x;
    sprayPos[i * 3 + 1] = y;
    sprayPos[i * 3 + 2] = z;
    sprayVel[i * 3] = vx;
    sprayVel[i * 3 + 1] = vy;
    sprayVel[i * 3 + 2] = vz;
    sprayLife[i] = life;
  }

  function emitSpark(x, y, z, vx, vy, vz, life = 0.32) {
    const i = sparkHead;
    sparkHead = (sparkHead + 1) % SPARK_POOL;
    sparkPos[i * 3] = x;
    sparkPos[i * 3 + 1] = y;
    sparkPos[i * 3 + 2] = z;
    sparkVel[i * 3] = vx;
    sparkVel[i * 3 + 1] = vy;
    sparkVel[i * 3 + 2] = vz;
    sparkLife[i] = life;
  }

  // Ring-buffer skid marks / snow tracks on the road
  const MAX_SKIDS = 240;
  const skidGeo = new THREE.PlaneGeometry(0.42, 1.5);
  skidGeo.rotateX(-Math.PI / 2);
  const skidMesh = new THREE.InstancedMesh(skidGeo, new THREE.MeshBasicMaterial({
    color: '#1e293b',
    transparent: true,
    opacity: 0.34,
    depthWrite: false
  }), MAX_SKIDS);
  skidMesh.frustumCulled = false;
  const zeroM = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < MAX_SKIDS; i++) skidMesh.setMatrixAt(i, zeroM);
  add(skidMesh);
  let skidHead = 0;
  const skidObj = new THREE.Object3D();

  // --- Road Obstacles (InstancedMesh per type + pooled confetti burst) ---
  const obsGroup = new THREE.Group();
  add(obsGroup);
  const obsData = (track.obstacles || []).map(o => ({
    ...o,
    hitAt: -Infinity,
    respawnUntil: 0,
    wobble: 0,
    scattered: 0
  }));
  const byType = { snowpile: [], gift: [], ice: [], snowman: [], cones: [] };
  obsData.forEach((o, idx) => { o.slot = byType[o.type].length; byType[o.type].push(o); void idx; });

  const obsMatSnow = mat('#eef5ff', { flatShading: true });
  const obsSnowM = instanced(new THREE.DodecahedronGeometry(1.45, 0), obsMatSnow,
    byType.snowpile.map(o => ({ x: o.x, y: 0.35, z: o.z, sx: 1.35, sy: 0.55, sz: 1.2, r: o.heading })), true);

  const obsGiftM = instanced(new THREE.BoxGeometry(1.75, 1.75, 1.75), mat('#ffffff', { roughness: 0.4 }),
    byType.gift.map((o, i) => ({ x: o.x, y: 0.92, z: o.z, r: o.heading, color: lampColors[i % 4] })), true);
  const obsGiftBandM = instanced(new THREE.BoxGeometry(1.82, 1.82, 0.32), mat('#fde047', { roughness: 0.3 }),
    byType.gift.map(o => ({ x: o.x, y: 0.92, z: o.z, r: o.heading })));

  const obsIceM = instanced(new THREE.CircleGeometry(2.3, 18), new THREE.MeshPhysicalMaterial({
    color: '#7dd3fc', roughness: 0.06, metalness: 0.2, clearcoat: 1, transparent: true, opacity: 0.72
  }), byType.ice.map(o => ({ x: o.x, y: 0.088, z: o.z, rx: -Math.PI / 2 })));

  const obsManBodyM = instanced(new THREE.SphereGeometry(0.85, 10, 8), snowMat,
    byType.snowman.map(o => ({ x: o.x, y: 0.8, z: o.z })), true);
  const obsManHeadM = instanced(new THREE.SphereGeometry(0.54, 10, 8), snowMat,
    byType.snowman.map(o => ({ x: o.x, y: 2.0, z: o.z })), true);
  const obsManHatM = instanced(new THREE.CylinderGeometry(0.34, 0.34, 0.6, 8), mat('#111827'),
    byType.snowman.map(o => ({ x: o.x, y: 2.75, z: o.z })));

  const obsConeM = instanced(new THREE.ConeGeometry(0.45, 1.35, 8), mat('#ffffff', { map: candyStripeTexture() }),
    byType.cones.flatMap(o => [-0.85, 0.85].map(off => ({
      x: o.x + Math.cos(o.heading) * off, y: 0.68, z: o.z - Math.sin(o.heading) * off
    }))), true);

  obsGroup.add(obsSnowM, obsGiftM, obsGiftBandM, obsIceM, obsManBodyM, obsManHeadM, obsManHatM, obsConeM);

  // Confetti particle pool for gift bursts
  const CONF_POOL = 180;
  const confPos = new Float32Array(CONF_POOL * 3);
  const confVel = new Float32Array(CONF_POOL * 3);
  const confLife = new Float32Array(CONF_POOL);
  const confCol = new Float32Array(CONF_POOL * 3);
  const confGeo = new THREE.BufferGeometry();
  confGeo.setAttribute('position', new THREE.BufferAttribute(confPos, 3));
  confGeo.setAttribute('color', new THREE.BufferAttribute(confCol, 3));
  const confMesh = new THREE.Points(confGeo, new THREE.PointsMaterial({
    size: 0.36, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false
  }));
  confMesh.frustumCulled = false;
  add(confMesh);
  let confHead = 0;

  function spawnConfetti(x, z, count = 28) {
    for (let i = 0; i < count; i++) {
      const k = confHead;
      confHead = (confHead + 1) % CONF_POOL;
      const a = Math.random() * Math.PI * 2;
      const sp = 3 + Math.random() * 8;
      confPos[k * 3] = x; confPos[k * 3 + 1] = 1.0; confPos[k * 3 + 2] = z;
      confVel[k * 3] = Math.cos(a) * sp;
      confVel[k * 3 + 1] = 4 + Math.random() * 7;
      confVel[k * 3 + 2] = Math.sin(a) * sp;
      confLife[k] = 0.8 + Math.random() * 0.5;
      const c = new THREE.Color(lampColors[i % 4]);
      confCol[k * 3] = c.r; confCol[k * 3 + 1] = c.g; confCol[k * 3 + 2] = c.b;
    }
    confGeo.attributes.color.needsUpdate = true;
  }

  let obsMode = 'few';
  const obsObj = new THREE.Object3D();
  function refreshObstacles(nowMs = performance.now()) {
    obsGroup.visible = obsMode !== 'off';
    if (!obsGroup.visible) return;
    const showAll = obsMode === 'many';
    for (const o of obsData) {
      const active = (showAll || o.tier === 'few') && !(o.respawnUntil && nowMs < o.respawnUntil);
      const s = active ? 1 : 0;
      if (o.type === 'snowpile') {
        obsObj.position.set(o.x, 0.35, o.z);
        obsObj.rotation.set(0, o.heading, 0);
        obsObj.scale.set(1.35 * s, 0.55 * s, 1.2 * s);
        obsObj.updateMatrix();
        obsSnowM.setMatrixAt(o.slot, obsObj.matrix);
      } else if (o.type === 'gift') {
        obsObj.position.set(o.x, 0.92, o.z);
        obsObj.rotation.set(0, o.heading + nowMs * 0.0008, 0);
        obsObj.scale.setScalar(s);
        obsObj.updateMatrix();
        obsGiftM.setMatrixAt(o.slot, obsObj.matrix);
        obsGiftBandM.setMatrixAt(o.slot, obsObj.matrix);
      } else if (o.type === 'ice') {
        obsObj.position.set(o.x, 0.088, o.z);
        obsObj.rotation.set(-Math.PI / 2, 0, 0);
        obsObj.scale.setScalar(s);
        obsObj.updateMatrix();
        obsIceM.setMatrixAt(o.slot, obsObj.matrix);
      } else if (o.type === 'snowman') {
        const wob = o.wobble > 0.01 ? Math.sin(nowMs * 0.028) * o.wobble * 0.45 : 0;
        obsObj.position.set(o.x, 0.8, o.z);
        obsObj.rotation.set(0, 0, wob);
        obsObj.scale.setScalar(s);
        obsObj.updateMatrix();
        obsManBodyM.setMatrixAt(o.slot, obsObj.matrix);
        obsObj.position.set(o.x + wob * 0.6, 2.0, o.z);
        obsObj.updateMatrix();
        obsManHeadM.setMatrixAt(o.slot, obsObj.matrix);
        obsObj.position.set(o.x + wob * 1.1, 2.75, o.z);
        obsObj.updateMatrix();
        obsManHatM.setMatrixAt(o.slot, obsObj.matrix);
      } else if (o.type === 'cones') {
        const kick = o.scattered;
        [-0.85, 0.85].forEach((off, ci) => {
          const sign = off >= 0 ? 1 : -1;
          obsObj.position.set(
            o.x + Math.cos(o.heading) * (off + sign * kick * 1.8),
            0.68 - kick * 0.25,
            o.z - Math.sin(o.heading) * (off + sign * kick * 1.8)
          );
          obsObj.rotation.set(kick * 1.1, 0, sign * kick * 1.2);
          obsObj.scale.setScalar(s);
          obsObj.updateMatrix();
          obsConeM.setMatrixAt(o.slot * 2 + ci, obsObj.matrix);
        });
      }
    }
    obsSnowM.instanceMatrix.needsUpdate = true;
    obsGiftM.instanceMatrix.needsUpdate = true;
    obsGiftBandM.instanceMatrix.needsUpdate = true;
    obsIceM.instanceMatrix.needsUpdate = true;
    obsManBodyM.instanceMatrix.needsUpdate = true;
    obsManHeadM.instanceMatrix.needsUpdate = true;
    obsManHatM.instanceMatrix.needsUpdate = true;
    obsConeM.instanceMatrix.needsUpdate = true;
  }
  refreshObstacles();

  // --- Boost Pads & Item Boxes (InstancedMesh) ---
  const pads = track.boostPads || [];
  const padMesh = instanced(
    new THREE.BoxGeometry(3.4, 0.06, 5.2),
    glowMat('#22d3ee', 2.4),
    pads.map(p => ({ x: p.x, y: 0.085, z: p.z, r: p.heading }))
  );
  add(padMesh);

  // --- Power-Up Gift Boxes (box + bow InstancedMesh), Candy Coins, Projectiles & Hazards ---
  const boxData = (track.powerBoxes || []).map((b, slot) => ({
    ...b, slot, respawnUntil: 0, popUntil: 0
  }));
  const boxMesh = instanced(
    new THREE.BoxGeometry(1.6, 1.6, 1.6),
    glowMat('#ffd166', 2.0),
    boxData.map((b, i) => ({ x: b.x, y: 1.3, z: b.z, r: b.heading, color: ['#ef4444', '#22c55e', '#f59e0b'][i % 3] }))
  );
  const bowMesh = instanced(
    new THREE.TorusKnotGeometry(0.45, 0.14, 24, 6),
    glowMat('#fff7d6', 2.2),
    boxData.map(b => ({ x: b.x, y: 2.35, z: b.z, r: b.heading }))
  );
  add(boxMesh, bowMesh);

  const coinData = (track.coins || []).map((c, slot) => ({ ...c, slot, respawnUntil: 0 }));
  const coinGeo = new THREE.CylinderGeometry(0.62, 0.62, 0.2, 14);
  coinGeo.rotateX(Math.PI / 2);
  const coinMesh = instanced(
    coinGeo,
    glowMat('#fbbf24', 2.3),
    coinData.map(c => ({ x: c.x, y: 1.15, z: c.z }))
  );
  add(coinMesh);

  let powerMode = 'normal';
  const boxObj = new THREE.Object3D();
  const bowObj = new THREE.Object3D();
  function refreshBoxes(nowMs = performance.now()) {
    const enabled = powerMode !== 'off';
    boxMesh.visible = enabled;
    coinMesh.visible = enabled;
    if (!enabled) return;

    const showChaos = powerMode === 'chaos';
    for (const b of boxData) {
      const allowed = showChaos || b.tier !== 'chaos';
      const hidden = !allowed || (b.respawnUntil && nowMs < b.respawnUntil);
      let s = hidden ? 0 : 1;
      if (!hidden && b.popUntil && nowMs < b.popUntil) {
        const p = 1 - (b.popUntil - nowMs) / 360;
        s = Math.min(1.15, p * 1.15);
      }
      const bobY = 1.3 + Math.sin(nowMs * 0.003 + b.id) * 0.2;
      const rotY = b.heading + nowMs * 0.0018;
      boxObj.position.set(b.x, bobY, b.z);
      boxObj.rotation.set(0.32, rotY, 0.32);
      boxObj.scale.setScalar(s);
      boxObj.updateMatrix();
      boxMesh.setMatrixAt(b.slot, boxObj.matrix);

      bowObj.position.set(b.x, bobY + 0.92 * s, b.z);
      bowObj.rotation.set(0, rotY * 1.3, 0);
      bowObj.scale.setScalar(s);
      bowObj.updateMatrix();
      bowMesh.setMatrixAt(b.slot, bowObj.matrix);
    }
    boxMesh.instanceMatrix.needsUpdate = true;
    bowMesh.instanceMatrix.needsUpdate = true;

    for (const c of coinData) {
      const hidden = c.respawnUntil && nowMs < c.respawnUntil;
      boxObj.position.set(c.x, 1.15 + Math.sin(nowMs * 0.004 + c.id) * 0.16, c.z);
      boxObj.rotation.set(0, nowMs * 0.0035 + c.id, 0);
      boxObj.scale.setScalar(hidden ? 0 : 1);
      boxObj.updateMatrix();
      coinMesh.setMatrixAt(c.slot, boxObj.matrix);
    }
    coinMesh.instanceMatrix.needsUpdate = true;
  }

  // Dynamic Projectiles, Hazards, and Shockwave Rings container
  const fxGroup = new THREE.Group();
  add(fxGroup);
  const sharedProjMats = {
    rocket: new THREE.MeshStandardMaterial({ map: candyStripeTexture(), roughness: 0.25, emissive: '#ff3b30', emissiveIntensity: 0.65 }),
    rocketTip: new THREE.MeshStandardMaterial({ color: '#dc2626', emissive: '#ef4444', emissiveIntensity: 1.5 }),
    snowflake: new THREE.MeshStandardMaterial({ color: '#bae6fd', emissive: '#38bdf8', emissiveIntensity: 2.6, flatShading: true }),
    snowball: new THREE.MeshStandardMaterial({ color: '#f8fafc', emissive: '#93c5fd', emissiveIntensity: 0.7 }),
    cocoa: new THREE.MeshPhysicalMaterial({ color: '#451a03', roughness: 0.08, metalness: 0.1, clearcoat: 1, transparent: true, opacity: 0.88 }),
    bomb: new THREE.MeshStandardMaterial({ color: '#1f2937', metalness: 0.75, roughness: 0.28 }),
    bombLed: new THREE.MeshStandardMaterial({ color: '#ff2438', emissive: '#ff1730', emissiveIntensity: 3.0 })
  };
  const sharedProjGeos = {
    rocketBody: new THREE.CylinderGeometry(0.45, 0.5, 2.2, 10),
    rocketTip: new THREE.ConeGeometry(0.5, 0.9, 10),
    snowflake: new THREE.OctahedronGeometry(1.05, 0),
    snowball: new THREE.SphereGeometry(0.7, 10, 8),
    cocoa: new THREE.CircleGeometry(2.5, 18),
    bombBody: new THREE.SphereGeometry(0.85, 12, 10),
    bombCap: new THREE.SphereGeometry(0.24, 8, 6),
    ring: new THREE.RingGeometry(1.8, 3.0, 28)
  };
  sharedProjGeos.rocketBody.rotateX(Math.PI / 2);
  sharedProjGeos.rocketTip.rotateX(Math.PI / 2);
  sharedProjGeos.cocoa.rotateX(-Math.PI / 2);
  sharedProjGeos.ring.rotateX(-Math.PI / 2);

  const activeProj = new Map();
  const activeHazards = new Map();
  const activeWaves = [];

  function makeProjectileMesh(typeIdx) {
    const g = new THREE.Group();
    if (typeIdx === 1) {
      const body = new THREE.Mesh(sharedProjGeos.rocketBody, sharedProjMats.rocket);
      const tip = new THREE.Mesh(sharedProjGeos.rocketTip, sharedProjMats.rocketTip);
      tip.position.z = 1.45;
      g.add(body, tip);
    } else if (typeIdx === 2) {
      g.add(new THREE.Mesh(sharedProjGeos.snowflake, sharedProjMats.snowflake));
    } else {
      g.add(new THREE.Mesh(sharedProjGeos.snowball, sharedProjMats.snowball));
    }
    return g;
  }

  function spawnProjectile(id, typeIdx, x, z, h, speed) {
    if (activeProj.has(id)) return;
    const mesh = makeProjectileMesh(typeIdx);
    mesh.position.set(x, 1.05, z);
    mesh.rotation.y = h;
    fxGroup.add(mesh);
    activeProj.set(id, { id, typeIdx, mesh, x, z, targetX: x, targetZ: z, h, speed, born: performance.now() });
  }

  function syncProjectiles(list) {
    const seen = new Set();
    for (const [id, typeIdx, x, z, h, speed] of list) {
      seen.add(id);
      const item = activeProj.get(id);
      if (!item) {
        spawnProjectile(id, typeIdx, x, z, h, speed);
      } else {
        item.targetX = x;
        item.targetZ = z;
        item.h = h;
        item.speed = speed;
      }
    }
    for (const [id, item] of activeProj) {
      if (!seen.has(id)) {
        fxGroup.remove(item.mesh);
        activeProj.delete(id);
      }
    }
  }

  function removeProjectile(id, x, z, reason) {
    const item = activeProj.get(id);
    if (item) {
      fxGroup.remove(item.mesh);
      activeProj.delete(id);
    }
    if (reason === 'hit' || reason === 'wall') {
      spawnImpact(x ?? 0, z ?? 0, 14, true);
    }
  }

  function spawnHazard(id, kind, x, z) {
    if (activeHazards.has(id)) return;
    const g = new THREE.Group();
    if (kind === 'cocoa') {
      const p = new THREE.Mesh(sharedProjGeos.cocoa, sharedProjMats.cocoa);
      p.position.y = 0.095;
      g.add(p);
    } else {
      const b = new THREE.Mesh(sharedProjGeos.bombBody, sharedProjMats.bomb);
      b.position.y = 0.85;
      const led = new THREE.Mesh(sharedProjGeos.bombCap, sharedProjMats.bombLed);
      led.position.y = 1.75;
      g.add(b, led);
    }
    g.position.set(x, 0, z);
    fxGroup.add(g);
    activeHazards.set(id, { id, kind, mesh: g, x, z, born: performance.now(), steamAcc: 0 });
  }

  function removeHazard(id, kind, x, z) {
    const hz = activeHazards.get(id);
    if (hz) {
      fxGroup.remove(hz.mesh);
      activeHazards.delete(id);
    }
    if (kind === 'bomb') {
      spawnImpact(x ?? 0, z ?? 0, 24, true);
    }
  }

  function spawnWave(x, z, color = '#38bdf8', maxScale = 22) {
    const m = new THREE.Mesh(
      sharedProjGeos.ring,
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false })
    );
    m.position.set(x, 0.35, z);
    fxGroup.add(m);
    activeWaves.push({ mesh: m, life: 0.55, maxLife: 0.55, maxScale });
  }

  function clearPowerEntities() {
    for (const item of activeProj.values()) fxGroup.remove(item.mesh);
    activeProj.clear();
    for (const hz of activeHazards.values()) fxGroup.remove(hz.mesh);
    activeHazards.clear();
    for (const w of activeWaves) { fxGroup.remove(w.mesh); w.mesh.material.dispose(); }
    activeWaves.length = 0;
  }

  function spawnImpact(x, z, count = 16, withSparks = false) {
    if (!sprayMesh.visible) return;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 3 + Math.random() * 7;
      emitSpray(x, 0.7, z, Math.cos(a) * sp, 2 + Math.random() * 5, Math.sin(a) * sp, 0.5);
      if (withSparks && i % 2 === 0) {
        const sa = Math.random() * Math.PI * 2;
        const ssp = 5 + Math.random() * 11;
        emitSpark(x, 0.85, z, Math.cos(sa) * ssp, 3 + Math.random() * 6, Math.sin(sa) * ssp, 0.34);
      }
    }
  }

  let weatherMode = 'auto';
  let snowRateMul = 1;
  let windBias = theme.scenery === 'alpine' ? 4.5 : 1.6;
  const baseFogNear = theme.fogNear;
  const baseFogFar = theme.fogFar;

  let activeFlakes = MAX_FLAKES;
  let snowEnabled = true;

  return {
    moon,
    snowfall,
    setQuality(tier) {
      if (tier === 'low') {
        activeFlakes = 650;
        moon.shadow.mapSize.set(1024, 1024);
        clouds.visible = false;
        sprayMesh.visible = false;
        sparkMesh.visible = false;
      } else if (tier === 'medium') {
        activeFlakes = 1400;
        moon.shadow.mapSize.set(1024, 1024);
        clouds.visible = true;
        sprayMesh.visible = true;
        sparkMesh.visible = true;
      } else {
        activeFlakes = MAX_FLAKES;
        moon.shadow.mapSize.set(2048, 2048);
        clouds.visible = true;
        sprayMesh.visible = true;
        sparkMesh.visible = true;
      }
      if (moon.shadow.map) { moon.shadow.map.dispose(); moon.shadow.map = null; }
      snowGeo.setDrawRange(0, activeFlakes);
      snowfall.visible = snowEnabled;
    },
    setSnowVisible(on) {
      snowEnabled = on;
      snowfall.visible = on;
    },
    setObstacleMode(mode) {
      obsMode = mode || 'few';
      obsData.forEach(o => { o.respawnUntil = 0; o.wobble = 0; o.scattered = 0; });
      refreshObstacles();
    },
    setPowerMode(mode = 'normal') {
      powerMode = mode || 'normal';
      clearPowerEntities();
      boxData.forEach(b => { b.respawnUntil = 0; b.popUntil = 0; });
      coinData.forEach(c => { c.respawnUntil = 0; });
      refreshBoxes();
    },
    setItemsEnabled(on) {
      this.setPowerMode(on === false ? 'off' : (on === 'chaos' ? 'chaos' : 'normal'));
    },
    onBoxHit(id, respawnMs = 5000) {
      const b = boxData.find(x => x.id === id);
      if (b) {
        const now = performance.now();
        b.respawnUntil = now + respawnMs;
        b.popUntil = now + respawnMs + 360;
        spawnConfetti(b.x, b.z, 16);
      }
    },
    onCoinHit(id, respawnMs = 6000) {
      const c = coinData.find(x => x.id === id);
      if (c) {
        c.respawnUntil = performance.now() + respawnMs;
        spawnConfetti(c.x, c.z, 8);
      }
    },
    spawnProjectile,
    syncProjectiles,
    removeProjectile,
    spawnHazard,
    removeHazard,
    spawnBlizzardWave(x, z) {
      spawnWave(x, z, '#7dd3fc', 24);
      spawnImpact(x, z, 28, false);
    },
    spawnTeleportBurst(x, z) {
      spawnWave(x, z, '#f472b6', 8);
      spawnConfetti(x, z, 24);
    },
    getProjectiles() { return activeProj.values(); },
    clearPowerEntities,
    setWeather(mode = 'auto') {
      weatherMode = mode || 'auto';
      if (weatherMode === 'blizzard') {
        snowRateMul = 2.1; windBias = 7.0;
        scene.fog.near = baseFogNear * 0.55; scene.fog.far = baseFogFar * 0.62;
        if (auroraMesh) auroraMesh.visible = false;
      } else if (weatherMode === 'light') {
        snowRateMul = 0.6; windBias = 0.8;
        scene.fog.near = baseFogNear * 1.2; scene.fog.far = baseFogFar * 1.15;
        if (auroraMesh) auroraMesh.visible = Boolean(theme.aurora);
      } else if (weatherMode === 'aurora') {
        snowRateMul = 0.9; windBias = 1.4;
        scene.fog.near = baseFogNear; scene.fog.far = baseFogFar;
        if (auroraMesh) auroraMesh.visible = true;
      } else {
        snowRateMul = 1; windBias = theme.scenery === 'alpine' ? 4.5 : 1.6;
        scene.fog.near = baseFogNear; scene.fog.far = baseFogFar;
        if (auroraMesh) auroraMesh.visible = Boolean(theme.aurora);
      }
    },
    spawnGlitter(x, z) {
      if (!sprayMesh.visible) return;
      emitSpark(x + (Math.random() - 0.5) * 1.4, 0.3, z + (Math.random() - 0.5) * 1.4, (Math.random() - 0.5) * 2, 1.5 + Math.random() * 2, (Math.random() - 0.5) * 2, 0.25);
    },
    onObstacleHit(id, type, x, z, respawnMs = 0) {
      const o = obsData.find(item => item.id === id);
      if (o) {
        if (type === 'snowman') o.wobble = 1.0;
        if (type === 'cones') o.scattered = 1.0;
        if (type === 'gift' && respawnMs > 0) o.respawnUntil = performance.now() + respawnMs;
      }
      if (type === 'gift') spawnConfetti(x, z, 32);
      else if (type === 'snowpile' || type === 'snowman') this.spawnImpact(x, z, 18, false);
    },
    spawnConfetti,
    setStartLight(countDownValue) {
      if (countDownValue === null) {
        startBulbs.forEach(b => { b.color.set('#331015'); b.emissive.set('#331015'); b.emissiveIntensity = 0.4; });
      } else if (countDownValue > 0) {
        const lit = 4 - countDownValue;
        startBulbs.forEach((b, idx) => {
          const on = idx < lit;
          b.color.set(on ? '#ff2438' : '#331015');
          b.emissive.set(on ? '#ff2438' : '#331015');
          b.emissiveIntensity = on ? 3.2 : 0.4;
        });
      } else {
        startBulbs.forEach(b => {
          b.color.set('#22c55e');
          b.emissive.set('#4ade80');
          b.emissiveIntensity = 3.5;
        });
      }
    },
    spawnWheelSpray(x, z, heading, speed, offRoad) {
      if (!sprayMesh.visible || Math.abs(speed) < 6) return;
      const count = offRoad ? 3 : Math.abs(speed) > 25 ? 1 : 0;
      const fx = Math.sin(heading), fz = Math.cos(heading);
      const rx = fz, rz = -fx;
      for (let i = 0; i < count; i++) {
        const side = Math.random() > 0.5 ? 0.95 : -0.95;
        emitSpray(
          x - fx * 1.6 + rx * side + (Math.random() - 0.5) * 0.4,
          0.25,
          z - fz * 1.6 + rz * side + (Math.random() - 0.5) * 0.4,
          -fx * speed * 0.2 + (Math.random() - 0.5) * 3,
          1.4 + Math.random() * (offRoad ? 3.2 : 1.5),
          -fz * speed * 0.2 + (Math.random() - 0.5) * 3,
          offRoad ? 0.55 : 0.32
        );
      }
    },
    addSkidMark(x, z, heading) {
      const fx = Math.sin(heading), fz = Math.cos(heading);
      const rx = fz, rz = -fx;
      for (const side of [-0.95, 0.95]) {
        skidObj.position.set(x - fx * 1.2 + rx * side, 0.082, z - fz * 1.2 + rz * side);
        skidObj.rotation.set(0, heading, 0);
        skidObj.scale.set(1, 1, 1);
        skidObj.updateMatrix();
        skidMesh.setMatrixAt(skidHead, skidObj.matrix);
        skidHead = (skidHead + 1) % MAX_SKIDS;
      }
      skidMesh.instanceMatrix.needsUpdate = true;
    },
    spawnImpact,
    update(dt, focus) {
      // Falling snow around camera/car with wind drift
      if (snowfall.visible) {
        snowfall.position.set(focus.x, 0, focus.z);
        const rate = (theme.snowRate || 1) * snowRateMul;
        const wind = windBias;
        for (let i = 0; i < activeFlakes * 3; i += 3) {
          flakes[i + 1] -= dt * (4.2 + (i % 7) * 0.45) * rate;
          flakes[i] += (Math.sin(flakes[i + 1] * 0.3 + i) + wind) * dt;
          if (flakes[i + 1] < 0) flakes[i + 1] += 50;
          if (flakes[i] > 80) flakes[i] -= 160;
        }
        snowGeo.attributes.position.needsUpdate = true;
      }

      // Update pooled spray / impact particles & sparks
      if (sprayMesh.visible) {
        for (let i = 0; i < POOL; i++) {
          if (sprayLife[i] > 0) {
            sprayLife[i] -= dt;
            sprayPos[i * 3] += sprayVel[i * 3] * dt;
            sprayPos[i * 3 + 1] += sprayVel[i * 3 + 1] * dt;
            sprayPos[i * 3 + 2] += sprayVel[i * 3 + 2] * dt;
            sprayVel[i * 3 + 1] -= 9.5 * dt;
            if (sprayLife[i] <= 0 || sprayPos[i * 3 + 1] < 0) {
              sprayLife[i] = 0;
              sprayPos[i * 3 + 1] = -999;
            }
          }
        }
        sprayGeo.attributes.position.needsUpdate = true;

        for (let i = 0; i < SPARK_POOL; i++) {
          if (sparkLife[i] > 0) {
            sparkLife[i] -= dt;
            sparkPos[i * 3] += sparkVel[i * 3] * dt;
            sparkPos[i * 3 + 1] += sparkVel[i * 3 + 1] * dt;
            sparkPos[i * 3 + 2] += sparkVel[i * 3 + 2] * dt;
            sparkVel[i * 3 + 1] -= 16 * dt;
            if (sparkLife[i] <= 0 || sparkPos[i * 3 + 1] < 0) {
              sparkLife[i] = 0;
              sparkPos[i * 3 + 1] = -999;
            }
          }
        }
        sparkGeo.attributes.position.needsUpdate = true;
      }

      if (auroraMesh) auroraMesh.material.uniforms.time.value += dt;
      if (clouds.visible) clouds.rotation.y += dt * 0.004;

      // Update confetti pool & obstacle hit animations
      for (let i = 0; i < CONF_POOL; i++) {
        if (confLife[i] > 0) {
          confLife[i] -= dt;
          confPos[i * 3] += confVel[i * 3] * dt;
          confPos[i * 3 + 1] += confVel[i * 3 + 1] * dt;
          confPos[i * 3 + 2] += confVel[i * 3 + 2] * dt;
          confVel[i * 3 + 1] -= 11 * dt;
          if (confLife[i] <= 0 || confPos[i * 3 + 1] < 0) {
            confLife[i] = 0;
            confPos[i * 3 + 1] = -999;
          }
        }
      }
      confGeo.attributes.position.needsUpdate = true;

      if (obsGroup.visible) {
        const nowMs = performance.now();
        for (const o of obsData) {
          if (o.wobble > 0) o.wobble = Math.max(0, o.wobble - dt * 0.9);
          if (o.scattered > 0) o.scattered = Math.max(0, o.scattered - dt * 0.25);
        }
        refreshObstacles(nowMs);
      }
      refreshBoxes(performance.now());

      // Animate projectiles, hazards, shockwaves and particles
      for (const p of activeProj.values()) {
        p.x += Math.sin(p.h) * p.speed * dt;
        p.z += Math.cos(p.h) * p.speed * dt;
        p.x += (p.targetX - p.x) * Math.min(1, dt * 12);
        p.z += (p.targetZ - p.z) * Math.min(1, dt * 12);
        p.targetX += Math.sin(p.h) * p.speed * dt;
        p.targetZ += Math.cos(p.h) * p.speed * dt;
        p.mesh.position.set(p.x, 1.05, p.z);
        p.mesh.rotation.y = p.h;
        if (p.typeIdx === 2) p.mesh.rotation.z += dt * 5;
        if (sprayMesh.visible && Math.random() < 0.65) {
          emitSpray(p.x, 0.95, p.z, (Math.random() - 0.5) * 2, 0.8 + Math.random(), (Math.random() - 0.5) * 2, 0.25);
        }
      }
      const hzNow = performance.now();
      for (const hz of activeHazards.values()) {
        if (hz.kind === 'cocoa') {
          hz.steamAcc += dt;
          if (sprayMesh.visible && hz.steamAcc > 0.22) {
            hz.steamAcc = 0;
            emitSpray(hz.x + (Math.random() - 0.5) * 2, 0.25, hz.z + (Math.random() - 0.5) * 2, 0, 1.8, 0, 0.45);
          }
        } else if (hz.kind === 'bomb') {
          const armed = hzNow - hz.born > 1000;
          const blink = Math.sin(hzNow * (armed ? 0.025 : 0.008)) > 0;
          hz.mesh.children[1].visible = blink;
          hz.mesh.rotation.y += dt * 1.4;
        }
      }
      for (let i = activeWaves.length - 1; i >= 0; i--) {
        const w = activeWaves[i];
        w.life -= dt;
        if (w.life <= 0) {
          fxGroup.remove(w.mesh);
          w.mesh.material.dispose();
          activeWaves.splice(i, 1);
          continue;
        }
        const f = 1 - w.life / w.maxLife;
        w.mesh.scale.setScalar(1 + f * w.maxScale);
        w.mesh.material.opacity = (1 - f) * 0.8;
      }

      // Re-centre directional shadow camera smoothly on the player's car
      const sx = Math.round(focus.x * 2) / 2;
      const sz = Math.round(focus.z * 2) / 2;
      moon.position.set(sx + theme.sunPos[0] * 0.65, theme.sunPos[1], sz + theme.sunPos[2] * 0.65);
      moon.target.position.set(sx, 0, sz);
      moon.target.updateMatrixWorld();
    },
    dispose() {
      scene.remove(root);
      if (moon.shadow?.map) { moon.shadow.map.dispose(); moon.shadow.map = null; }
      root.traverse(obj => {
        if (obj.isInstancedMesh) obj.dispose();
        if (obj.geometry) obj.geometry.dispose();
        const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
        for (const m of mats) {
          for (const v of Object.values(m)) {
            if (v && v.isTexture) v.dispose();
          }
          m.dispose();
        }
      });
    }
  };
}
