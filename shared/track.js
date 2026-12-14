// The circuit: a closed Catmull-Rom spline sampled into evenly spaced points.
export const HALF_WIDTH = 9;   // road edge
export const WALL = 13;        // snowbank barrier

const CONTROL = [
  [0, -140], [90, -140], [165, -115], [190, -50], [150, 0], [85, 10], [70, 60],
  [130, 100], [120, 160], [40, 175], [-30, 120], [-100, 150], [-175, 120],
  [-185, 40], [-120, 0], [-175, -60], [-160, -125], [-90, -140]
];

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [0, 1].map(i => 0.5 * (2 * p1[i] + (p2[i] - p0[i]) * t +
    (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 + (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t3));
}

function build() {
  const n = CONTROL.length, dense = [];
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 60; k++)
      dense.push(catmull(CONTROL[(i + n - 1) % n], CONTROL[i], CONTROL[(i + 1) % n], CONTROL[(i + 2) % n], k / 60));
  const cum = [0];
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1], b = dense[i % dense.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const length = cum[dense.length];
  const count = Math.round(length / 2), step = length / count, pts = [];
  for (let i = 0, j = 0; i < count; i++) {
    const d = i * step;
    while (cum[j + 1] < d) j++;
    const a = dense[j], b = dense[(j + 1) % dense.length], f = (d - cum[j]) / (cum[j + 1] - cum[j]);
    pts.push({ x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f });
  }
  for (let i = 0; i < count; i++) {
    const a = pts[(i + count - 1) % count], b = pts[(i + 1) % count];
    const l = Math.hypot(b.x - a.x, b.z - a.z);
    pts[i].tx = (b.x - a.x) / l; pts[i].tz = (b.z - a.z) / l;
    pts[i].nx = pts[i].tz; pts[i].nz = -pts[i].tx;          // left-hand normal
  }
  return { pts, count, step, length };
}

export const TRACK = build();

/** Point at distance d along the lap, shifted sideways by `lateral`. */
export function pointAt(d, lateral = 0) {
  const { pts, count, step, length } = TRACK;
  const m = ((d % length) + length) % length;
  const i = Math.floor(m / step) % count, f = m / step - Math.floor(m / step);
  const a = pts[i], b = pts[(i + 1) % count];
  return {
    x: a.x + (b.x - a.x) * f + a.nx * lateral,
    z: a.z + (b.z - a.z) * f + a.nz * lateral,
    heading: Math.atan2(a.tx, a.tz)
  };
}

/** Nearest centre-line sample, searched only near `hint` so a car cannot jump to another part of the lap. */
export function nearest(x, z, hint) {
  const { pts, count } = TRACK;
  let best = hint, bd = Infinity;
  for (let k = -8; k <= 8; k++) {
    const i = (hint + k + count) % count;
    const d = (pts[i].x - x) ** 2 + (pts[i].z - z) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/** Starting grid: 3 abreast, 6 rows, behind the start line. */
export function gridSlot(n) {
  const behind = 6 + Math.floor(n / 3) * 7 + (n % 3) * 1.5;
  const lateral = [0, 5.2, -5.2][n % 3];
  return { ...pointAt(-behind, lateral), progress: -behind };
}
