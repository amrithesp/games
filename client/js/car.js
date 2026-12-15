// Detailed low-poly race car models with clearcoat paint, driver, number plate,
// dynamic brake lights, headlight beams/cones, wheel spin, suspension bob, roll and pitch.
import * as THREE from 'three';

const SHAPES = {
  sleigh:      { w: 2.3, len: 4.2, body: 0.72, cabin: 0.65, cabinLen: 1.9, wing: true,  wheel: 0.55 },
  comet:       { w: 2.2, len: 4.8, body: 0.58, cabin: 0.52, cabinLen: 1.6, wing: true,  wheel: 0.52 },
  elf:         { w: 2.1, len: 3.5, body: 0.76, cabin: 0.8,  cabinLen: 1.6, wing: false, wheel: 0.5 },
  blizzard:    { w: 2.4, len: 4.1, body: 0.9,  cabin: 0.85, cabinLen: 2.2, wing: false, wheel: 0.7 },
  rocket:      { w: 2.0, len: 4.9, body: 0.56, cabin: 0.5,  cabinLen: 1.4, wing: true,  wheel: 0.48, style: 'rocket' },
  gingerbread: { w: 2.2, len: 3.7, body: 0.74, cabin: 0.72, cabinLen: 1.7, wing: false, wheel: 0.54, style: 'gingerbread' },
  snowmobile:  { w: 2.0, len: 4.0, body: 0.66, cabin: 0.55, cabinLen: 1.3, wing: false, wheel: 0.44, style: 'snowmobile' },
  monster:     { w: 2.6, len: 4.5, body: 0.88, cabin: 0.78, cabinLen: 1.8, wing: false, wheel: 0.88, style: 'monster' }
};

function profile(points, width, material, castShadow = true) {
  const shape = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width - 0.3,
    bevelThickness: 0.15,
    bevelSize: 0.12,
    bevelSegments: 2
  });
  geo.translate(0, 0, -(width - 0.3) / 2);
  geo.rotateY(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  return mesh;
}

function makePlateTexture(numberStr) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#f8fafc';
  g.fillRect(0, 0, 128, 64);
  g.strokeStyle = '#d7263d';
  g.lineWidth = 6;
  g.strokeRect(3, 3, 122, 58);
  g.fillStyle = '#111827';
  g.font = 'bold 38px monospace';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(numberStr, 64, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeBeamTexture() {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 128;
  const g = c.getContext('2d');
  // Tip of ConeGeometry maps v=1 near apex, v=0 at wide base; fade out smoothly toward the base.
  const grad = g.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, 'rgba(255, 245, 200, 0.35)');
  grad.addColorStop(0.55, 'rgba(255, 245, 200, 0.12)');
  grad.addColorStop(1, 'rgba(255, 245, 200, 0.0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createCar(type, color, { isPlayer = false, number = 1 } = {}) {
  const s = SHAPES[type] || SHAPES.sleigh;
  const car = new THREE.Group();
  const chassis = new THREE.Group();
  car.add(chassis);

  const paint = new THREE.MeshPhysicalMaterial({
    color,
    roughness: 0.22,
    metalness: 0.45,
    clearcoat: 0.88,
    clearcoatRoughness: 0.14
  });
  const dark = new THREE.MeshStandardMaterial({ color: '#14161d', roughness: 0.7 });
  const glass = new THREE.MeshPhysicalMaterial({
    color: '#9ad0f5',
    roughness: 0.06,
    metalness: 0.2,
    transparent: true,
    opacity: 0.56
  });
  const helmetMat = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.25, metalness: 0.3 });
  const visorMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.1, metalness: 0.85 });

  const half = s.len / 2;
  const base = s.wheel * 0.75;
  const top = base + s.body;

  // Main body & cabin on suspended chassis group
  chassis.add(profile(
    [[-half, base], [half, base], [half, base + s.body * 0.45], [half * 0.45, top], [-half, top]],
    s.w,
    paint
  ));

  const c = s.cabinLen / 2;
  const off = -0.3;

  // Driver inside cabin (helmet + shoulders + visor)
  const driver = new THREE.Group();
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.38, 0.4), paint);
  torso.position.set(0, top + 0.18, off);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), helmetMat);
  helmet.position.set(0, top + 0.46, off + 0.04);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.11, 0.2), visorMat);
  visor.position.set(0, top + 0.47, off + 0.2);
  driver.add(torso, helmet, visor);
  chassis.add(driver);

  chassis.add(profile(
    [[off - c, top], [off + c, top], [off + c * 0.4, top + s.cabin], [off - c * 0.7, top + s.cabin]],
    s.w * 0.72,
    glass,
    false
  ));
  const roof = new THREE.Mesh(new THREE.BoxGeometry(s.w * 0.7, 0.12, c * 1.1), paint);
  roof.position.set(0, top + s.cabin + 0.13, off - c * 0.15);
  roof.castShadow = true;
  chassis.add(roof);

  const part = (w, h, d, x, y, z, material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    m.position.set(x, y, z);
    chassis.add(m);
    return m;
  };
  let wingMesh = null;
  if (s.wing) {
    wingMesh = part(s.w * 0.95, 0.1, 0.55, 0, top + 0.55, -half + 0.2, paint);
    for (const x of [-0.7, 0.7]) part(0.1, 0.55, 0.2, x, top + 0.28, -half + 0.2, dark);
  }
  const bumper = part(s.w * 0.92, 0.22, 0.16, 0, base + 0.12, half + 0.12, dark);

  // Distinct style accents for the 4 special vehicles
  if (s.style === 'rocket') {
    const jetMat = new THREE.MeshStandardMaterial({ color: '#38bdf8', emissive: '#0ea5e9', emissiveIntensity: 2.5 });
    const noseMat = new THREE.MeshStandardMaterial({ color: '#ef4444', emissive: '#ff1e38', emissiveIntensity: 2.2 });
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), noseMat);
    nose.position.set(0, base + 0.26, half + 0.22);
    chassis.add(nose);
    for (const x of [-0.45, 0.45]) {
      const thr = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 0.6, 10), dark);
      thr.rotation.x = Math.PI / 2;
      thr.position.set(x, base + 0.35, -half - 0.12);
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.7, 8), jetMat);
      flame.rotation.x = -Math.PI / 2;
      flame.position.set(x, base + 0.35, -half - 0.65);
      const antlerMat = new THREE.MeshStandardMaterial({ color: '#d6b98c', roughness: 0.7 });
      const antler = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.75, 5), antlerMat);
      antler.position.set(x * 1.1, top + s.cabin + 0.45, off);
      antler.rotation.z = x > 0 ? -0.45 : 0.45;
      chassis.add(thr, flame, antler);
    }
  } else if (s.style === 'gingerbread') {
    const icing = new THREE.MeshStandardMaterial({ color: '#fff8f0', roughness: 0.45 });
    part(s.w * 0.74, 0.14, c * 1.25, 0, top + s.cabin + 0.2, off - c * 0.15, icing);
    part(s.w * 0.96, 0.12, 0.22, 0, base + s.body * 0.5, half + 0.08, icing);
    const gumMat = new THREE.MeshStandardMaterial({ color: '#4ade80', emissive: '#22c55e', emissiveIntensity: 1.2 });
    for (const x of [-0.55, 0.55]) {
      const g = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), gumMat);
      g.position.set(x, top + 0.12, half * 0.35);
      chassis.add(g);
    }
  } else if (s.style === 'snowmobile') {
    const railMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.75, roughness: 0.25 });
    for (const x of [-0.72, 0.72]) {
      part(0.22, 0.1, 1.45, x, 0.08, half * 0.75, railMat);
    }
    part(1.15, 0.42, 1.45, 0, 0.26, -half * 0.55, dark);
  } else if (s.style === 'monster') {
    const goldMat = new THREE.MeshStandardMaterial({ color: '#ffd166', metalness: 0.7, roughness: 0.25 });
    const sackMat = new THREE.MeshStandardMaterial({ color: '#b91c1c', roughness: 0.8 });
    for (const x of [-1, 1]) {
      part(0.14, 0.18, s.len * 0.98, x * s.w * 0.46, base - 0.15, 0, goldMat);
    }
    const sack = new THREE.Mesh(new THREE.DodecahedronGeometry(0.65, 0), sackMat);
    sack.position.set(0, top + 0.35, -half + 0.65);
    chassis.add(sack);
  }

  // Number plates (front & rear)
  const plateTex = makePlateTexture(String(number).padStart(2, '0'));
  const plateMat = new THREE.MeshBasicMaterial({ map: plateTex });
  const rearPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.34), plateMat);
  rearPlate.position.set(0, base + s.body * 0.4, -half - 0.16);
  rearPlate.rotation.y = Math.PI;
  const frontPlate = new THREE.Mesh(new THREE.PlaneGeometry(0.65, 0.3), plateMat);
  frontPlate.position.set(0, base + s.body * 0.25, half + 0.16);
  chassis.add(rearPlate, frontPlate);

  // Headlights + volumetric cones + optional real SpotLight for the player car
  const headMat = new THREE.MeshStandardMaterial({ color: '#fff7d6', emissive: '#ffefc2', emissiveIntensity: 2.2 });
  const tailMat = new THREE.MeshStandardMaterial({ color: '#ff2338', emissive: '#ff1730', emissiveIntensity: 0.9 });
  const coneGeo = new THREE.ConeGeometry(1.75, 9.0, 14, 1, true);
  coneGeo.rotateX(-Math.PI / 2);
  const beamTex = makeBeamTexture();
  const coneMat = new THREE.MeshBasicMaterial({
    map: beamTex,
    transparent: true,
    opacity: isPlayer ? 0.45 : 0.55,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  for (const x of [-1, 1]) {
    part(0.45, 0.18, 0.08, x * s.w * 0.3, base + s.body * 0.3, half + 0.14, headMat);
    part(0.48, 0.2, 0.09, x * s.w * 0.3, base + s.body * 0.65, -half - 0.14, tailMat);
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.position.set(x * s.w * 0.3, base + s.body * 0.28, half + 4.4);
    chassis.add(cone);
  }

  let headlight = null;
  if (isPlayer) {
    headlight = new THREE.SpotLight('#fff1cc', 18, 52, Math.PI / 4.8, 0.55, 1.4);
    headlight.position.set(0, base + s.body * 0.55, half + 0.2);
    headlight.target.position.set(0, 0, half + 20);
    chassis.add(headlight, headlight.target);
  }

  // Wheels (Snowmobile uses front steering skis + rear wheels/track; others use 4 tyres)
  const tyre = new THREE.CylinderGeometry(s.wheel, s.wheel, s.style === 'monster' ? 0.68 : 0.45, 18);
  tyre.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(s.wheel * 0.5, s.wheel * 0.5, s.style === 'monster' ? 0.7 : 0.48, 6);
  hubGeo.rotateZ(Math.PI / 2);
  const hubMat = new THREE.MeshStandardMaterial({ color: s.style === 'gingerbread' ? '#ff4d5e' : '#c9d2de', metalness: 0.7, roughness: 0.3 });
  const wheels = [], fronts = [];
  for (const x of [-1, 1]) {
    for (const z of [-1, 1]) {
      const pivot = new THREE.Group(), spin = new THREE.Group();
      if (s.style === 'snowmobile' && z > 0) {
        const ski = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.12, 1.35), dark);
        ski.position.y = -s.wheel + 0.1;
        spin.add(ski);
      } else {
        const t = new THREE.Mesh(tyre, dark);
        t.castShadow = true;
        spin.add(t, new THREE.Mesh(hubGeo, hubMat));
        wheels.push(spin);
      }
      pivot.add(spin);
      pivot.position.set(x * s.w * 0.52, s.wheel, z * half * 0.64);
      car.add(pivot);
      if (z > 0) fronts.push(pivot);
    }
  }

  // Status FX attachments: Santa's Shield Fresnel bubble, Freeze ice cage, Stun orbiting stars
  const shieldGeo = new THREE.SphereGeometry(Math.max(s.len, s.w) * 0.62, 20, 14);
  const shieldMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color('#4ade80') }
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewPos);
        float rim = pow(1.0 - abs(dot(n, v)), 2.2);
        float pulse = 0.78 + 0.22 * sin(uTime * 5.0);
        gl_FragColor = vec4(uColor * (0.9 + rim * 0.7), clamp(rim * 0.85 * pulse + 0.08, 0.0, 0.92));
      }
    `
  });
  const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
  shieldMesh.position.set(0, 1.0, 0);
  shieldMesh.visible = false;
  car.add(shieldMesh);

  const iceMat = new THREE.MeshPhysicalMaterial({
    color: '#bae6fd',
    roughness: 0.08,
    metalness: 0.1,
    transmission: 0.25,
    transparent: true,
    opacity: 0.56
  });
  const freezeMesh = new THREE.Mesh(new THREE.BoxGeometry(s.w + 0.75, s.body + 1.15, s.len + 0.7), iceMat);
  freezeMesh.position.set(0, 1.05, 0);
  freezeMesh.visible = false;
  car.add(freezeMesh);

  const starsGroup = new THREE.Group();
  starsGroup.position.set(0, top + s.cabin + 0.75, 0);
  starsGroup.visible = false;
  const starMat = new THREE.MeshStandardMaterial({ color: '#ffd166', emissive: '#fbbf24', emissiveIntensity: 2.2 });
  const starGeo = new THREE.OctahedronGeometry(0.22, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const st = new THREE.Mesh(starGeo, starMat);
    st.position.set(Math.cos(a) * 0.95, 0, Math.sin(a) * 0.95);
    starsGroup.add(st);
  }
  car.add(starsGroup);

  let roll = 0, pitch = 0, bobPhase = Math.random() * 10, fxTime = 0;
  let hitWobble = 0, hitFlash = 0, dentLevel = 0, isGhost = false;
  car.userData = {
    headlight,
    setGhost(on) {
      if (on === isGhost) return;
      isGhost = on;
      paint.transparent = on;
      paint.opacity = on ? 0.55 : 1.0;
    },
    setStatusFx({ shielded = false, frozen = false, stunned = false } = {}) {
      shieldMesh.visible = shielded;
      freezeMesh.visible = frozen;
      starsGroup.visible = stunned;
    },
    onHit(strength = 0.5) {
      hitWobble = Math.max(hitWobble, Math.min(1, strength)) * (Math.random() > 0.5 ? 1 : -1);
      hitFlash = Math.max(hitFlash, 0.22);
      // Visual-only light dent tilt on bumper/wing after heavier hits (never affects physics)
      if (strength > 0.35 && dentLevel < 1) {
        dentLevel = Math.min(1, dentLevel + strength * 0.5);
        bumper.rotation.z = (dentLevel * 0.09) * (hitWobble >= 0 ? 1 : -1);
        bumper.rotation.y = dentLevel * 0.06;
        if (wingMesh && dentLevel > 0.85) wingMesh.rotation.z = 0.07;
      }
    },
    animate(speed, steer, dt, opts = {}) {
      const absSpeed = Math.abs(speed);
      wheels.forEach(w => { w.rotation.x += (speed * dt) / s.wheel; });
      fronts.forEach(f => { f.rotation.y = steer * 0.4; });

      // Body roll when turning + pitch under throttle/braking + suspension bounce + collision wobble
      const speedRatio = Math.min(1, absSpeed / 45);
      const targetRoll = -steer * 0.095 * speedRatio + hitWobble * 0.18;
      const throttle = opts.throttle || 0;
      const braking = opts.braking || (throttle < -0.1 && speed > 1) || hitFlash > 0;
      const targetPitch = braking ? 0.055 : throttle > 0.1 ? -0.032 : 0;

      const k = 1 - Math.exp(-10 * dt);
      roll += (targetRoll - roll) * k;
      pitch += (targetPitch - pitch) * k;
      hitWobble *= Math.exp(-9 * dt);
      if (hitFlash > 0) hitFlash = Math.max(0, hitFlash - dt);

      bobPhase += dt * (4 + absSpeed * 0.65);
      const bump = opts.offRoad ? 0.045 : 0.014;
      chassis.position.y = Math.sin(bobPhase) * bump * speedRatio;
      chassis.rotation.z = roll;
      chassis.rotation.x = pitch;

      // Animate active shield & stun stars without allocations
      fxTime += dt;
      if (shieldMesh.visible) shieldMat.uniforms.uTime.value = fxTime;
      if (starsGroup.visible) starsGroup.rotation.y += dt * 4.8;

      // Brighten brake lights when braking or briefly on impact
      tailMat.emissiveIntensity = braking ? 3.8 : 0.9;
    }
  };
  return car;
}

export function disposeCar(car) {
  if (!car) return;
  car.traverse(obj => {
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
