// Animated Santa Claus Podium finish ceremony (100% procedural Three.js, fully disposable).
import * as THREE from 'three';
import { pointAt } from '/shared/track.js';
import { createCar, disposeCar } from './car.js';
import { trophyChime, fireworkPop, finishFanfare } from './audio.js';

const COLORS_FESTIVE = ['#ff4d5e', '#ffd166', '#4ade80', '#60a5fa', '#f472b6', '#ffffff'];

function makeBannerTexture(text, bgColor = '#9c1228', fgColor = '#ffe9a8') {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = bgColor;
  g.fillRect(0, 0, 512, 128);
  g.strokeStyle = fgColor;
  g.lineWidth = 6;
  g.strokeRect(6, 6, 500, 116);
  g.fillStyle = fgColor;
  g.font = 'bold 44px Georgia, serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function createSanta() {
  const g = new THREE.Group();
  const red = new THREE.MeshStandardMaterial({ color: '#d7263d', roughness: 0.7 });
  const white = new THREE.MeshStandardMaterial({ color: '#f8fafc', roughness: 0.6 });
  const skin = new THREE.MeshStandardMaterial({ color: '#fbd3b6', roughness: 0.65 });
  const dark = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.6 });
  const gold = new THREE.MeshStandardMaterial({ color: '#ffd166', metalness: 0.75, roughness: 0.25 });

  const legs = [];
  for (const x of [-0.22, 0.22]) {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.85, 8), dark);
    leg.position.set(x, 0.42, 0);
    leg.castShadow = true;
    g.add(leg);
    legs.push(leg);
  }
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.56, 1.15, 10), red);
  torso.position.y = 1.35;
  torso.castShadow = true;
  const trim = new THREE.Mesh(new THREE.CylinderGeometry(0.57, 0.57, 0.18, 10), white);
  trim.position.y = 0.85;
  const belt = new THREE.Mesh(new THREE.CylinderGeometry(0.51, 0.51, 0.16, 10), dark);
  belt.position.y = 1.18;
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.2, 0.1), gold);
  buckle.position.set(0, 1.18, 0.49);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 10), skin);
  head.position.y = 2.18;
  const beard = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.52, 8), white);
  beard.rotation.x = Math.PI;
  beard.position.set(0, 1.95, 0.18);
  const hat = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.65, 10), red);
  hat.position.set(0, 2.65, -0.04);
  hat.rotation.x = -0.15;
  const pom = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), white);
  pom.position.set(0, 2.95, -0.1);

  const armL = new THREE.Group();
  armL.position.set(-0.56, 1.75, 0);
  const sleeveL = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.72, 8), red);
  sleeveL.position.y = -0.3;
  armL.add(sleeveL);

  const armR = new THREE.Group();
  armR.position.set(0.56, 1.75, 0);
  const sleeveR = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.72, 8), red);
  sleeveR.position.y = -0.3;
  armR.add(sleeveR);

  // Gift sack slung over left shoulder
  const sack = new THREE.Mesh(new THREE.DodecahedronGeometry(0.45, 0), new THREE.MeshStandardMaterial({ color: '#8b1e2d', roughness: 0.85 }));
  sack.position.set(-0.48, 1.55, -0.38);

  g.add(torso, trim, belt, buckle, head, beard, hat, pom, armL, armR, sack);
  g.userData = { legs, armL, armR };
  return g;
}

function createTrophy(colorHex) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: colorHex,
    emissive: colorHex,
    emissiveIntensity: 0.35,
    metalness: 0.85,
    roughness: 0.18
  });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.34, 0.18, 10), new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.6 }));
  base.position.y = 0.09;
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 0.36, 8), mat);
  stem.position.y = 0.35;
  const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.18, 0.48, 12), mat);
  cup.position.y = 0.75;
  g.add(base, stem, cup);
  return g;
}

function createElf(coatColor) {
  const g = new THREE.Group();
  const coat = new THREE.MeshStandardMaterial({ color: coatColor, roughness: 0.75 });
  const skin = new THREE.MeshStandardMaterial({ color: '#fbd3b6', roughness: 0.65 });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 0.9, 8), coat);
  body.position.y = 0.6;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), skin);
  head.position.y = 1.25;
  const hat = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.5, 8), coat);
  hat.position.y = 1.6;
  g.add(body, head, hat);
  return g;
}

export function startPodiumCeremony({ scene, camera, track, podiumData, onAwardBanner, onComplete }) {
  const root = new THREE.Group();
  scene.add(root);

  // Place winner stage on the open start straight just past the finish line
  const anchor = pointAt(track, 45, 0);
  root.position.set(anchor.x, 0, anchor.z);
  root.rotation.y = anchor.heading;

  const floor = new THREE.Mesh(
    new THREE.CylinderGeometry(16, 17, 0.3, 28),
    new THREE.MeshStandardMaterial({ color: '#e2ecff', roughness: 0.7 })
  );
  floor.position.y = 0.15;
  floor.receiveShadow = true;
  root.add(floor);

  // Spotlights illuminating the 3 steps
  const spot1 = new THREE.SpotLight('#ffe6a8', 42, 48, Math.PI / 5, 0.5, 1.2);
  spot1.position.set(0, 18, 12);
  spot1.target.position.set(0, 2, 0);
  const spot2 = new THREE.SpotLight('#93c5fd', 26, 42, Math.PI / 4, 0.6, 1.3);
  spot2.position.set(-10, 14, 10);
  spot2.target.position.set(-5, 1.5, 0);
  const spot3 = new THREE.SpotLight('#f9a8d4', 26, 42, Math.PI / 4, 0.6, 1.3);
  spot3.position.set(10, 14, 10);
  spot3.target.position.set(5, 1.5, 0);
  root.add(spot1, spot1.target, spot2, spot2.target, spot3, spot3.target);

  // Glowing background Christmas tree + fairy lights
  const tree = new THREE.Group();
  const green = new THREE.MeshStandardMaterial({ color: '#1b5e43', flatShading: true });
  for (let i = 0; i < 4; i++) {
    const c = new THREE.Mesh(new THREE.ConeGeometry(4.2 - i * 0.85, 3.6, 10), green);
    c.position.y = 2.4 + i * 2.2;
    tree.add(c);
  }
  const star = new THREE.Mesh(new THREE.OctahedronGeometry(0.85), new THREE.MeshStandardMaterial({
    color: '#ffe27a', emissive: '#ffd166', emissiveIntensity: 3.0
  }));
  star.position.y = 11.4;
  tree.add(star);
  tree.position.set(0, 0, -9.5);
  root.add(tree);

  // 3-step podium: 1st centre & tallest, 2nd left, 3rd right
  const stepCfg = {
    1: { x: 0,    h: 2.3, w: 4.8, d: 6.2, trophy: '#ffd166', gift: '#d7263d' },
    2: { x: -5.6, h: 1.5, w: 4.4, d: 5.8, trophy: '#e2e8f0', gift: '#2667ff' },
    3: { x: 5.6,  h: 0.9, w: 4.4, d: 5.8, trophy: '#d97706', gift: '#1b8a5a' }
  };

  const trophies = {};
  const giftBoxes = {};
  const podiumCars = [];

  for (const r of podiumData.top3) {
    const cfg = stepCfg[r.place];
    if (!cfg) continue;

    const block = new THREE.Mesh(
      new THREE.BoxGeometry(cfg.w, cfg.h, cfg.d),
      new THREE.MeshStandardMaterial({ color: '#1e3a5f', roughness: 0.45 })
    );
    block.position.set(cfg.x, cfg.h / 2 + 0.25, 0);
    block.castShadow = true;
    block.receiveShadow = true;
    root.add(block);

    const signTex = makeBannerTexture(`#${r.place} ${r.name}`);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(cfg.w * 0.9, 0.85), new THREE.MeshBasicMaterial({ map: signTex }));
    sign.position.set(cfg.x, cfg.h * 0.55 + 0.25, cfg.d / 2 + 0.03);
    root.add(sign);

    const carMesh = createCar(r.car, r.color, { isPlayer: false, number: r.place });
    carMesh.position.set(cfg.x, cfg.h + 0.28, -0.35);
    carMesh.scale.setScalar(0.82);
    root.add(carMesh);
    podiumCars.push(carMesh);

    const trophy = createTrophy(cfg.trophy);
    trophy.position.set(cfg.x - 1.3, cfg.h + 0.28, 2.0);
    trophy.scale.setScalar(0.01);
    trophy.visible = false;
    root.add(trophy);
    trophies[r.place] = trophy;

    const gift = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.9), new THREE.MeshStandardMaterial({ color: cfg.gift, roughness: 0.4 }));
    const lid = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.22, 0.96), new THREE.MeshStandardMaterial({ color: '#ffd166', roughness: 0.3 }));
    lid.position.y = 0.48;
    const burst = new THREE.Mesh(new THREE.SphereGeometry(0.45, 10, 8), new THREE.MeshBasicMaterial({
      color: '#fff3b0', transparent: true, opacity: 0.0, blending: THREE.AdditiveBlending
    }));
    burst.position.y = 0.5;
    gift.add(box, lid, burst);
    gift.position.set(cfg.x + 1.3, cfg.h + 0.72, 2.0);
    gift.visible = false;
    gift.userData = { lid, burst };
    root.add(gift);
    giftBoxes[r.place] = gift;
  }

  // Animated Santa Claus + cheering elves
  const santa = createSanta();
  santa.position.set(8.5, 0.3, 4.5);
  root.add(santa);

  const elves = [-9.5, -7.8, 7.8, 9.5].map((ex, idx) => {
    const elf = createElf(idx % 2 ? '#1b8a5a' : '#d7263d');
    elf.position.set(ex, 0.3, -3.8);
    root.add(elf);
    return elf;
  });

  // Instanced falling confetti + fireworks points
  const CONF_COUNT = 220;
  const confGeo = new THREE.BoxGeometry(0.18, 0.04, 0.26);
  const confMesh = new THREE.InstancedMesh(confGeo, new THREE.MeshBasicMaterial({ color: '#ffffff' }), CONF_COUNT);
  const confState = Array.from({ length: CONF_COUNT }, (_, i) => ({
    x: (Math.random() - 0.5) * 22,
    y: 4 + Math.random() * 14,
    z: (Math.random() - 0.5) * 16,
    vy: 1.8 + Math.random() * 2.2,
    rx: Math.random() * 6,
    ry: Math.random() * 6
  }));
  confState.forEach((_, i) => confMesh.setColorAt(i, new THREE.Color(COLORS_FESTIVE[i % COLORS_FESTIVE.length])));
  confMesh.instanceColor.needsUpdate = true;
  root.add(confMesh);

  const FW_COUNT = 240;
  const fwPos = new Float32Array(FW_COUNT * 3);
  const fwVel = new Float32Array(FW_COUNT * 3);
  const fwLife = new Float32Array(FW_COUNT);
  const fwCol = new Float32Array(FW_COUNT * 3);
  const fwGeo = new THREE.BufferGeometry();
  fwGeo.setAttribute('position', new THREE.BufferAttribute(fwPos, 3));
  fwGeo.setAttribute('color', new THREE.BufferAttribute(fwCol, 3));
  const fwPoints = new THREE.Points(fwGeo, new THREE.PointsMaterial({
    size: 0.48, vertexColors: true, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false
  }));
  root.add(fwPoints);
  let fwHead = 0;

  function launchFirework(x, y, z) {
    const color = new THREE.Color(COLORS_FESTIVE[Math.floor(Math.random() * COLORS_FESTIVE.length)]);
    for (let i = 0; i < 40; i++) {
      const k = fwHead;
      fwHead = (fwHead + 1) % FW_COUNT;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      const sp = 5 + Math.random() * 8;
      fwPos[k * 3] = x; fwPos[k * 3 + 1] = y; fwPos[k * 3 + 2] = z;
      fwVel[k * 3] = Math.sin(phi) * Math.cos(theta) * sp;
      fwVel[k * 3 + 1] = Math.cos(phi) * sp + 2;
      fwVel[k * 3 + 2] = Math.sin(phi) * Math.sin(theta) * sp;
      fwLife[k] = 1.0 + Math.random() * 0.45;
      fwCol[k * 3] = color.r; fwCol[k * 3 + 1] = color.g; fwCol[k * 3 + 2] = color.b;
    }
    fwGeo.attributes.color.needsUpdate = true;
    fireworkPop();
  }

  const startCamPos = camera.position.clone();
  const stageWorldPos = new THREE.Vector3();
  const localCam = new THREE.Vector3();
  const lookTarget = new THREE.Vector3();
  const dummy = new THREE.Object3D();

  let elapsed = 0;
  let stageAward = 0;
  let nextFireworkAt = 6.6;
  let confettiActive = false;

  const awardSchedule = [
    { at: 2.2, place: 3, label: '🥉 3rd Place' },
    { at: 4.4, place: 2, label: '🥈 2nd Place' },
    { at: 6.6, place: 1, label: '🏆 1st Place — Winner!' }
  ];

  return {
    update(dt) {
      elapsed += dt;

      // Camera swoop from race finish line -> centered podium -> celebratory orbit
      const swoopT = Math.min(1, elapsed / 2.2);
      const ease = 1 - Math.pow(1 - swoopT, 3);
      const orbitA = Math.max(0, elapsed - 2.2) * 0.16;
      localCam.set(Math.sin(orbitA) * 14, 6.2 + Math.sin(elapsed * 0.8) * 0.5, 16.5 - Math.abs(Math.sin(orbitA)) * 3);
      root.localToWorld(localCam);
      camera.position.lerpVectors(startCamPos, localCam, ease);
      lookTarget.set(0, 2.6, 0);
      root.localToWorld(lookTarget);
      camera.lookAt(lookTarget);

      // Walk & wave Santa toward the current prize step (3rd -> 2nd -> 1st)
      const activePlace = elapsed < 4.3 ? 3 : elapsed < 6.5 ? 2 : 1;
      const targetStep = stepCfg[activePlace] || stepCfg[1];
      const destX = targetStep.x + 1.8;
      const destZ = 4.2;
      const dx = destX - santa.position.x, dz = destZ - santa.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.12) {
        santa.position.x += (dx / dist) * Math.min(dist, dt * 4.5);
        santa.position.z += (dz / dist) * Math.min(dist, dt * 4.5);
        santa.rotation.y = Math.atan2(dx, dz);
        const walk = Math.sin(elapsed * 12) * 0.45;
        santa.userData.legs[0].rotation.x = walk;
        santa.userData.legs[1].rotation.x = -walk;
      } else {
        santa.rotation.y = Math.PI;
        santa.userData.legs[0].rotation.x = 0;
        santa.userData.legs[1].rotation.x = 0;
      }
      santa.userData.armR.rotation.z = 1.9 + Math.sin(elapsed * 7.5) * 0.45;
      santa.userData.armL.rotation.z = -0.35;

      // Award reveal events (3rd, 2nd, 1st)
      if (stageAward < awardSchedule.length && elapsed >= awardSchedule[stageAward].at) {
        const item = awardSchedule[stageAward];
        stageAward++;
        const tr = trophies[item.place];
        const gf = giftBoxes[item.place];
        if (tr) tr.visible = true;
        if (gf) gf.visible = true;
        const winnerEntry = podiumData.top3.find(x => x.place === item.place);
        if (winnerEntry) {
          onAwardBanner?.(`${item.label}: ${winnerEntry.name}`);
          trophyChime(item.place);
          if (item.place === 1) {
            confettiActive = true;
            finishFanfare();
          }
        }
      }

      // Animate trophies, opening gift bursts, cheering elves
      for (const place of [1, 2, 3]) {
        const tr = trophies[place];
        if (tr && tr.visible) {
          tr.scale.setScalar(Math.min(1, tr.scale.x + dt * 3.5));
          tr.rotation.y += dt * 1.4;
        }
        const gf = giftBoxes[place];
        if (gf && gf.visible) {
          gf.userData.lid.position.y = Math.min(1.05, gf.userData.lid.position.y + dt * 1.2);
          gf.userData.lid.rotation.z = Math.min(0.6, gf.userData.lid.rotation.z + dt * 1.4);
          const b = gf.userData.burst;
          b.material.opacity = Math.max(0, 0.75 - (gf.userData.lid.position.y - 0.48) * 1.1);
          b.scale.setScalar(1 + (gf.userData.lid.position.y - 0.48) * 2.5);
        }
      }

      elves.forEach((elf, i) => {
        elf.position.y = 0.3 + Math.abs(Math.sin(elapsed * 5.2 + i * 1.1)) * 0.55;
      });

      // Confetti & fireworks
      confMesh.visible = confettiActive;
      if (confettiActive) {
        for (let i = 0; i < CONF_COUNT; i++) {
          const c = confState[i];
          c.y -= c.vy * dt;
          c.rx += dt * 3.2;
          c.ry += dt * 2.4;
          if (c.y < 0.3) c.y = 14 + Math.random() * 4;
          dummy.position.set(c.x, c.y, c.z);
          dummy.rotation.set(c.rx, c.ry, 0);
          dummy.updateMatrix();
          confMesh.setMatrixAt(i, dummy.matrix);
        }
        confMesh.instanceMatrix.needsUpdate = true;

        if (elapsed >= nextFireworkAt) {
          nextFireworkAt = elapsed + 0.75;
          launchFirework((Math.random() - 0.5) * 18, 9 + Math.random() * 5, -5 - Math.random() * 5);
        }
      }

      for (let i = 0; i < FW_COUNT; i++) {
        if (fwLife[i] > 0) {
          fwLife[i] -= dt;
          fwPos[i * 3] += fwVel[i * 3] * dt;
          fwPos[i * 3 + 1] += fwVel[i * 3 + 1] * dt;
          fwPos[i * 3 + 2] += fwVel[i * 3 + 2] * dt;
          fwVel[i * 3 + 1] -= 7.5 * dt;
          if (fwLife[i] <= 0) fwPos[i * 3 + 1] = -999;
        }
      }
      fwGeo.attributes.position.needsUpdate = true;

      if (elapsed >= 12.2) {
        onComplete?.();
      }
      void stageWorldPos;
    },
    dispose() {
      scene.remove(root);
      podiumCars.forEach(c => disposeCar(c));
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
