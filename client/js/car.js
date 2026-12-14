// Original low-poly race car models, one body style per car type.
import * as THREE from 'three';

const SHAPES = {
  sleigh:   { w: 2.3, len: 4.2, body: 0.7,  cabin: 0.65, cabinLen: 1.9, wing: true,  wheel: 0.55 },
  comet:    { w: 2.2, len: 4.8, body: 0.55, cabin: 0.5,  cabinLen: 1.6, wing: true,  wheel: 0.52 },
  elf:      { w: 2.1, len: 3.5, body: 0.75, cabin: 0.8,  cabinLen: 1.6, wing: false, wheel: 0.5 },
  blizzard: { w: 2.4, len: 4.1, body: 0.9,  cabin: 0.85, cabinLen: 2.2, wing: false, wheel: 0.7 }
};

/** Extruded side profile, so bodies have sloped noses instead of being plain boxes. */
function profile(points, width, material) {
  const shape = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: width - 0.3, bevelThickness: 0.15, bevelSize: 0.12, bevelSegments: 2 });
  geo.translate(0, 0, -(width - 0.3) / 2);
  geo.rotateY(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  return mesh;
}

export function createCar(type, color) {
  const s = SHAPES[type] || SHAPES.sleigh;
  const car = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.28, metalness: 0.45 });
  const dark = new THREE.MeshStandardMaterial({ color: '#14161d', roughness: 0.7 });
  const glass = new THREE.MeshStandardMaterial({ color: '#8fc4e8', roughness: 0.08, metalness: 0.8 });
  const half = s.len / 2, base = s.wheel * 0.75, top = base + s.body;

  car.add(profile([[-half, base], [half, base], [half, base + s.body * 0.45], [half * 0.45, top], [-half, top]], s.w, paint));
  const c = s.cabinLen / 2, off = -0.3;
  car.add(profile([[off - c, top], [off + c, top], [off + c * 0.4, top + s.cabin], [off - c * 0.7, top + s.cabin]], s.w * 0.72, glass));
  const roof = new THREE.Mesh(new THREE.BoxGeometry(s.w * 0.7, 0.12, c * 1.1), paint);
  roof.position.set(0, top + s.cabin + 0.13, off - c * 0.15);
  car.add(roof);

  const part = (w, h, d, x, y, z, material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    m.position.set(x, y, z);
    car.add(m);
  };
  if (s.wing) {
    part(s.w * 0.95, 0.1, 0.55, 0, top + 0.55, -half + 0.2, paint);
    for (const x of [-0.7, 0.7]) part(0.1, 0.55, 0.2, x, top + 0.28, -half + 0.2, dark);
  }
  const head = new THREE.MeshBasicMaterial({ color: '#fff5c9' });
  const tail = new THREE.MeshBasicMaterial({ color: '#ff2338' });
  for (const x of [-1, 1]) {
    part(0.45, 0.18, 0.08, x * s.w * 0.3, base + s.body * 0.3, half + 0.14, head);
    part(0.45, 0.18, 0.08, x * s.w * 0.3, base + s.body * 0.65, -half - 0.14, tail);
  }

  const tyre = new THREE.CylinderGeometry(s.wheel, s.wheel, 0.45, 18);
  tyre.rotateZ(Math.PI / 2);
  const hubGeo = new THREE.CylinderGeometry(s.wheel * 0.5, s.wheel * 0.5, 0.48, 6);
  hubGeo.rotateZ(Math.PI / 2);
  const hubMat = new THREE.MeshStandardMaterial({ color: '#c9d2de', metalness: 0.8, roughness: 0.3 });
  const wheels = [], fronts = [];
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    const pivot = new THREE.Group(), spin = new THREE.Group();
    const t = new THREE.Mesh(tyre, dark);
    t.castShadow = true;
    spin.add(t, new THREE.Mesh(hubGeo, hubMat));
    pivot.add(spin);
    pivot.position.set(x * s.w * 0.52, s.wheel, z * half * 0.64);
    car.add(pivot);
    wheels.push(spin);
    if (z > 0) fronts.push(pivot);
  }
  car.userData = {
    animate(speed, steer, dt) {
      wheels.forEach(w => { w.rotation.x += (speed * dt) / s.wheel; });
      fronts.forEach(f => { f.rotation.y = steer * 0.4; });
    }
  };
  return car;
}
