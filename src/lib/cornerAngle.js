// Angles between walls: reading the angle at a room's corner, and setting it.
// Points are { col, row } on the drawing grid (row grows downward). Angles
// are in degrees.

const DEG = 180 / Math.PI;

// Twice the signed area (positive or negative by winding).
const area2 = (pts) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.col * q.row - q.col * p.row;
  }
  return a;
};

/** The angle inside the room at corner v (90 at a square corner, 270 at an
 * inside corner). */
export function interiorAngle(pts, v) {
  const n = pts.length;
  const V = pts[v], P = pts[(v - 1 + n) % n], N = pts[(v + 1) % n];
  const a = Math.atan2(P.row - V.row, P.col - V.col);
  const b = Math.atan2(N.row - V.row, N.col - V.col);
  // Sweep from the next wall round to the previous one, the way the room winds.
  let d = (area2(pts) > 0 ? a - b : b - a) * DEG;
  d = ((d % 360) + 360) % 360;
  return d;
}

/** The angle a wall heads at (0 = right, 90 = up on the screen). */
export function heading(a, b) {
  const d = Math.atan2(-(b.row - a.row), b.col - a.col) * DEG;
  return ((d % 360) + 360) % 360;
}

// Turn the wall that starts at corner w (w -> w+1) to point along `rad`
// (screen radians: atan2(row, col)), keeping its length. The walls after it
// that run straight across or straight up and down stay that way, moving
// with it; the first angled wall takes up the change.
function turnWallForward(pts, w, rad) {
  const n = pts.length;
  const orig = pts;
  const out = pts.map((p) => ({ col: p.col, row: p.row }));
  const A = out[w], bI = (w + 1) % n;
  const len = Math.hypot(out[bI].col - A.col, out[bI].row - A.row);
  out[bI] = { col: A.col + len * Math.cos(rad), row: A.row + len * Math.sin(rad) };
  for (let step = 1; step < n; step++) {
    const j = (w + step) % n;
    const far = (j + 1) % n;
    if (far === w) break;
    const oA = orig[j], oB = orig[far];
    const horiz = Math.abs(oA.row - oB.row) < 1e-3 && Math.abs(oA.col - oB.col) > 1e-3;
    const vert = Math.abs(oA.col - oB.col) < 1e-3 && Math.abs(oA.row - oB.row) > 1e-3;
    if (horiz) out[far] = { col: out[far].col, row: out[j].row };
    else if (vert) out[far] = { col: out[j].col, row: out[far].row };
    else break;
  }
  return out;
}

/**
 * Set the angle inside the room at corner v to `deg`, by turning one of the
 * two walls that meet there about that corner (forward: the wall v -> v+1;
 * else the wall v-1 -> v). The other wall stays put. Returns the new points.
 */
export function setCornerAngle(pts, v, forward, deg) {
  const n = pts.length;
  if (!forward) {
    // Walk the outline the other way round: the wall v-1 -> v becomes the
    // wall that starts at the corner.
    const rev = [...pts].reverse();
    const out = setCornerAngle(rev, n - 1 - v, true, deg);
    return out.reverse();
  }
  const V = pts[v], M = pts[(v + 1) % n];
  const base = Math.atan2(M.row - V.row, M.col - V.col);
  const now = interiorAngle(pts, v);
  // Which way of turning opens the corner up.
  const probe = interiorAngle(turnWallForward(pts, v, base + 0.01), v);
  let opens = probe - now;
  if (opens > 180) opens -= 360;
  if (opens < -180) opens += 360;
  const sign = opens >= 0 ? 1 : -1;
  return turnWallForward(pts, v, base + sign * (deg - now) / DEG);
}
