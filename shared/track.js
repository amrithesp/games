// Track registry: closed Catmull-Rom circuits sampled into evenly spaced centre-line points.
// Everything here is shared between the authoritative server and browser prediction.

export const DEFAULT_MAP = 'village';

export const MAPS = {
  village: {
    id: 'village',
    name: 'Snowy Village',
    blurb: 'Cosy night village with glowing cottages and a giant Christmas tree',
    difficulty: 'Easy / Balanced',
    halfWidth: 9,
    wall: 13,
    laps: 3,
    iceZones: [],
    control: [
      [0, -155], [98, -155], [180, -124], [206, -52], [160, 0], [98, 16], [88, 70],
      [150, 116], [132, 180], [44, 194], [-34, 132], [-108, 164], [-190, 130],
      [-205, 44], [-178, 0], [-200, -66], [-175, -136], [-98, -155]
    ],
    theme: {
      skyTop: '#07122b',
      skyHorizon: '#1a2f5e',
      fogColor: '#14234a',
      fogNear: 130,
      fogFar: 540,
      groundColor: '#e6eefc',
      roadColor: '#6f7175',
      kerbA: '#c81d35',
      kerbB: '#f5f7ff',
      ambientColor: '#b9d0ff',
      groundAmbient: '#4a5578',
      sunColor: '#dfe8ff',
      sunIntensity: 1.75,
      sunPos: [60, 90, 30],
      stars: true,
      moon: true,
      aurora: false,
      sunset: false,
      snowRate: 1.0,
      scenery: 'village',
      ambientKind: 'night'
    }
  },
  alpine: {
    id: 'alpine',
    name: 'Alpine Ice Pass',
    blurb: 'Sweeping mountain curves, two tight hairpins, icy patches and aurora skies',
    difficulty: 'Medium / Hard',
    halfWidth: 9,
    wall: 13,
    laps: 3,
    // Low-grip ice patches (in metres along the lap)
    iceZones: [[420, 560], [1160, 1320]],
    control: [
      [0, -195], [115, -195], [225, -145], [255, -50], [195, 25], [95, 48], [95, 122],
      [190, 138], [225, 205], [115, 245], [-5, 175], [-95, 215], [-205, 175],
      [-188, 75], [-158, 12], [-212, -42], [-220, -135], [-115, -195]
    ],
    theme: {
      skyTop: '#050d21',
      skyHorizon: '#163859',
      fogColor: '#0e2845',
      fogNear: 110,
      fogFar: 480,
      groundColor: '#dbeeff',
      roadColor: '#6a7b91',
      kerbA: '#38bdf8',
      kerbB: '#f0f9ff',
      ambientColor: '#9fd4ff',
      groundAmbient: '#3a5573',
      sunColor: '#c9e8ff',
      sunIntensity: 1.65,
      sunPos: [-70, 85, 40],
      stars: true,
      moon: true,
      aurora: true,
      sunset: false,
      snowRate: 1.65,
      scenery: 'alpine',
      ambientKind: 'windy'
    }
  },
  northpole: {
    id: 'northpole',
    name: 'North Pole Factory',
    blurb: 'Fast straight, technical S-chicane, giant gifts and glowing elf workshops at dusk',
    difficulty: 'Fast / Technical',
    halfWidth: 10,
    wall: 14,
    laps: 3,
    iceZones: [[180, 270]],
    control: [
      [0, -175], [145, -175], [245, -130], [265, -30], [205, 65], [135, 80], [120, 155],
      [35, 180], [-25, 132], [-95, 172], [-195, 140], [-235, 45], [-188, -35],
      [-215, -118], [-145, -175]
    ],
    theme: {
      skyTop: '#1f1538',
      skyHorizon: '#b84b3e',
      fogColor: '#482847',
      fogNear: 140,
      fogFar: 560,
      groundColor: '#f2e8f0',
      roadColor: '#69626d',
      kerbA: '#e11d48',
      kerbB: '#fef08a',
      ambientColor: '#ffcdb2',
      groundAmbient: '#66495c',
      sunColor: '#ffaa6e',
      sunIntensity: 1.9,
      sunPos: [-95, 42, -60],
      stars: true,
      moon: false,
      aurora: false,
      sunset: true,
      snowRate: 0.85,
      scenery: 'northpole',
      ambientKind: 'festive'
    }
  }
};

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [0, 1].map(i => 0.5 * (
    2 * p1[i] +
    (p2[i] - p0[i]) * t +
    (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 +
    (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t3
  ));
}

function buildTrack(def) {
  const control = def.control;
  const n = control.length;
  const dense = [];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 60; k++) {
      dense.push(catmull(
        control[(i + n - 1) % n],
        control[i],
        control[(i + 1) % n],
        control[(i + 2) % n],
        k / 60
      ));
    }
  }
  const cum = [0];
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1], b = dense[i % dense.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const length = cum[dense.length];
  const count = Math.round(length / 2);
  const step = length / count;
  const pts = [];
  for (let i = 0, j = 0; i < count; i++) {
    const d = i * step;
    while (cum[j + 1] < d) j++;
    const a = dense[j], b = dense[(j + 1) % dense.length];
    const denom = cum[j + 1] - cum[j];
    const f = denom > 1e-9 ? (d - cum[j]) / denom : 0;
    pts.push({ x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f });
  }
  for (let i = 0; i < count; i++) {
    const a = pts[(i + count - 1) % count];
    const b = pts[(i + 1) % count];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    pts[i].tx = (b.x - a.x) / l;
    pts[i].tz = (b.z - a.z) / l;
    pts[i].nx = pts[i].tz;
    pts[i].nz = -pts[i].tx; // left-hand normal
    pts[i].heading = Math.atan2(pts[i].tx, pts[i].tz);
  }

  // 4 ordered checkpoints per lap (20%, 40%, 60%, 80% of lap distance)
  const checkpoints = [0.2, 0.4, 0.6, 0.8].map(frac => frac * length);

  const track = {
    id: def.id,
    name: def.name,
    blurb: def.blurb,
    difficulty: def.difficulty,
    halfWidth: def.halfWidth,
    wall: def.wall,
    HALF_WIDTH: def.halfWidth,
    WALL: def.wall,
    laps: def.laps,
    iceZones: def.iceZones || [],
    obstacles: [],
    boostPads: [],
    powerBoxes: [],
    itemBoxes: [],
    coins: [],
    theme: def.theme,
    control,
    pts,
    count,
    step,
    length,
    checkpoints
  };

  // Build deterministic road obstacles along the circuit with >= 7 units clear driving line
  const hw = def.halfWidth;
  const obsTypes = ['snowpile', 'gift', 'ice', 'snowman', 'cones'];
  const countObs = 16;
  const usableStart = 110;
  const usableEnd = length - 95;
  const span = usableEnd - usableStart;
  for (let i = 0; i < countObs; i++) {
    const d = Math.round(usableStart + (i / (countObs - 1)) * span);
    const type = obsTypes[i % obsTypes.length];
    const sidePattern = [-1, 1, -0.45, 0.55, 0, -0.85, 0.85][i % 7];
    const lat = Number((sidePattern * (hw - 3.6)).toFixed(2));
    const tier = i % 2 === 0 ? 'few' : 'many';
    const wp = pointAt(track, d, lat);
    track.obstacles.push({ id: i, type, d, lat, tier, x: wp.x, z: wp.z, heading: wp.heading });
  }

  // Glowing boost pads (4 per lap, placed in clear straight/exit lanes)
  for (let i = 0; i < 4; i++) {
    const d = Math.round(length * (0.14 + i * 0.23));
    const lat = i % 2 === 0 ? 0 : (i === 1 ? 2.5 : -2.5);
    const wp = pointAt(track, d, lat);
    track.boostPads.push({ id: i, d, lat, x: wp.x, z: wp.z, heading: wp.heading });
  }

  // Glowing power-up boxes: 8 rows x 3 boxes across the road (6 rows in Normal, all 8 in Chaos)
  const boxStep = 1 / 8;
  for (let row = 0; row < 8; row++) {
    const d = Math.round(length * (0.09 + row * boxStep * 0.86));
    const tier = row % 4 === 3 ? 'chaos' : 'normal'; // 6 normal rows + 2 extra chaos rows = 8 total
    for (let k = -1; k <= 1; k++) {
      const lat = Number((k * (hw * 0.52)).toFixed(2));
      const wp = pointAt(track, d, lat);
      track.powerBoxes.push({
        id: row * 3 + (k + 1),
        row,
        tier,
        distance: d,
        d,
        lateral: lat,
        lat,
        x: wp.x,
        z: wp.z,
        heading: wp.heading
      });
    }
  }
  track.itemBoxes = track.powerBoxes;

  // Floating candy coins: 16 coins placed along racing arcs for combo speed bonus
  for (let i = 0; i < 16; i++) {
    const d = Math.round(length * (0.06 + (i / 16) * 0.88));
    const lat = Number((Math.sin(i * 1.15) * (hw * 0.45)).toFixed(2));
    const wp = pointAt(track, d, lat);
    track.coins.push({ id: i, distance: d, d, lateral: lat, lat, x: wp.x, z: wp.z });
  }

  return track;
}

const CACHE = new Map();

/** Returns the cached built track for a map id (falls back to DEFAULT_MAP if unknown). */
export function getTrack(mapId = DEFAULT_MAP) {
  const id = Object.hasOwn(MAPS, mapId) ? mapId : DEFAULT_MAP;
  let track = CACHE.get(id);
  if (!track) {
    track = buildTrack(MAPS[id]);
    CACHE.set(id, track);
  }
  return track;
}

/** Point at distance d along the lap, shifted sideways by `lateral`. */
export function pointAt(track, d, lateral = 0) {
  const { pts, count, step, length } = track;
  const m = ((d % length) + length) % length;
  const raw = m / step;
  const i = Math.floor(raw) % count;
  const f = raw - Math.floor(raw);
  const a = pts[i], b = pts[(i + 1) % count];
  return {
    x: a.x + (b.x - a.x) * f + a.nx * lateral,
    z: a.z + (b.z - a.z) * f + a.nz * lateral,
    heading: a.heading
  };
}

/**
 * Nearest centre-line sample, searched near `hint` so a car cannot jump to another part of the lap.
 * Window of +-16 samples (~32 units each way) easily covers maxSpeed * maxDt (~50 * 0.25 = 12.5 units).
 */
export function nearest(track, x, z, hint = 0) {
  const { pts, count } = track;
  const base = Number.isFinite(hint) ? ((Math.round(hint) % count) + count) % count : 0;
  let best = base, bd = Infinity;
  for (let k = -16; k <= 16; k++) {
    const i = (base + k + count) % count;
    const d = (pts[i].x - x) ** 2 + (pts[i].z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/** Full-track nearest search (used only on initial placement or large teleport/reconciliation). */
export function nearestGlobal(track, x, z) {
  const { pts, count } = track;
  let best = 0, bd = Infinity;
  for (let i = 0; i < count; i++) {
    const d = (pts[i].x - x) ** 2 + (pts[i].z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/** Starting grid: 3 abreast, 6 rows, behind the start line. */
export function gridSlot(track, n) {
  const behind = 6 + Math.floor(n / 3) * 7 + (n % 3) * 1.5;
  const lateral = [0, 5.2, -5.2][n % 3];
  return { ...pointAt(track, -behind, lateral), progress: -behind };
}

/**
 * Validates track geometry invariants so lap counting, grid slots, and barriers cannot break.
 * Returns { valid, errors, metrics }.
 */
export function validateTrack(track) {
  const errors = [];
  const { pts, count, step, length, halfWidth, wall, checkpoints } = track;

  if (length < 1400 || length > 2200) {
    errors.push(`Track length ${length.toFixed(1)} must be between 1400 and 2200`);
  }
  if (step < 1.5 || step > 2.5) {
    errors.push(`Sample step ${step.toFixed(3)} must be near 2 units`);
  }
  const closure = Math.hypot(pts[0].x - pts[count - 1].x, pts[0].z - pts[count - 1].z);
  if (closure > step * 1.6) {
    errors.push(`Loop is not closed (gap ${closure.toFixed(2)})`);
  }

  let minRadius = Infinity;
  for (let i = 0; i < count; i++) {
    const a = pts[(i - 2 + count) % count], b = pts[i], c = pts[(i + 2) % count];
    const dab = Math.hypot(b.x - a.x, b.z - a.z);
    const dbc = Math.hypot(c.x - b.x, c.z - b.z);
    const dac = Math.hypot(c.x - a.x, c.z - a.z);
    const area = Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) / 2;
    if (area > 1e-4) {
      const r = (dab * dbc * dac) / (4 * area);
      if (r < minRadius) minRadius = r;
    }
  }
  const reqRadius = halfWidth + 6;
  if (minRadius <= reqRadius) {
    errors.push(`Minimum corner radius ${minRadius.toFixed(2)} must exceed ${reqRadius}`);
  }

  let minSectionDist = Infinity;
  const reqSep = 2 * wall + 12;
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const arc = Math.min(j - i, count - (j - i)) * step;
      if (arc > Math.PI * (wall + 12)) {
        const d = Math.hypot(pts[j].x - pts[i].x, pts[j].z - pts[i].z);
        if (d < minSectionDist) minSectionDist = d;
      }
    }
  }
  if (minSectionDist < reqSep) {
    errors.push(`Track sections too close (${minSectionDist.toFixed(2)} < ${reqSep})`);
  }

  // Verify a straight start section >= 60 units covering the full 18-car grid [-50, +10]
  const h0 = pts[0].heading;
  let maxStartTurn = 0;
  for (let d = -50; d <= 10; d += 2) {
    const h = pointAt(track, d).heading;
    const diff = Math.abs(Math.atan2(Math.sin(h - h0), Math.cos(h - h0)));
    if (diff > maxStartTurn) maxStartTurn = diff;
  }
  if (maxStartTurn > 0.22) {
    errors.push(`Start straight bends too much (${(maxStartTurn * 180 / Math.PI).toFixed(1)} deg)`);
  }

  // Check all 18 grid slots fit inside the road and don't overlap
  const slots = [];
  for (let n = 0; n < 18; n++) {
    const g = gridSlot(track, n);
    const idx = nearestGlobal(track, g.x, g.z);
    const p = pts[idx];
    const lat = Math.abs((g.x - p.x) * p.nx + (g.z - p.z) * p.nz);
    if (lat + 1.7 > halfWidth) {
      errors.push(`Grid slot ${n} sits outside road edge (lat=${lat.toFixed(2)}, halfWidth=${halfWidth})`);
    }
    for (let m = 0; m < slots.length; m++) {
      const dist = Math.hypot(g.x - slots[m].x, g.z - slots[m].z);
      if (dist < 3.4) {
        errors.push(`Grid slots ${m} and ${n} overlap (${dist.toFixed(2)})`);
      }
    }
    slots.push(g);
  }

  // Checkpoints must be strictly ordered inside (0, length)
  if (!Array.isArray(checkpoints) || checkpoints.length < 3 || checkpoints.length > 5) {
    errors.push('Track must have 3 to 5 checkpoints');
  } else {
    for (let i = 0; i < checkpoints.length; i++) {
      if (!(checkpoints[i] > 0 && checkpoints[i] < length) || (i > 0 && checkpoints[i] <= checkpoints[i - 1])) {
        errors.push('Checkpoints must be strictly increasing inside (0, length)');
      }
    }
  }

  // Verify obstacles leave at least 7 units of clear driving line
  const obsList = track.obstacles || [];
  for (let i = 0; i < obsList.length; i++) {
    const o = obsList[i];
    if (Math.abs(o.lat) > halfWidth - 1.5) {
      errors.push(`Obstacle ${o.id} sits too close to road edge`);
    }
    const leftClear = (o.lat - 1.6) - (-halfWidth);
    const rightClear = halfWidth - (o.lat + 1.6);
    if (Math.max(leftClear, rightClear) < 7) {
      errors.push(`Obstacle ${o.id} does not leave 7 units clear width`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    metrics: {
      length: Math.round(length),
      step: Number(step.toFixed(3)),
      minRadius: Number(minRadius.toFixed(2)),
      minSectionDist: Number(minSectionDist.toFixed(2)),
      startBendDeg: Number((maxStartTurn * 180 / Math.PI).toFixed(2))
    }
  };
}
