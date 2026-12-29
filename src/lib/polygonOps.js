// Polygon subtraction for the floor boundary: leftover = outline − rooms.
//
// Rooms are drawn snapped to the boundary, so shared and overlapping edges are
// the normal case, not the exception. This works as an overlay: every edge of
// both polygons is split wherever it meets the other polygon, each piece is
// kept or dropped by where its midpoint falls, and the kept pieces are linked
// back into loops. Points are { col, row } in grid cells. Results never have
// holes: a room fully inside the outline splits the leftover into two pieces
// along a vertical cut through the room instead.

const EPS = 1e-7;

// Twice the signed area of a polygon (positive = clockwise on screen).
const area2 = (pts) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a.col * b.row - b.col * a.row;
  }
  return s;
};

// Area of a polygon in grid cells.
export const polygonArea = (pts) => Math.abs(area2(pts || [])) / 2;

// Two points are the same within EPS.
const same = (a, b) => Math.abs(a.col - b.col) < EPS && Math.abs(a.row - b.row) < EPS;

// Drop repeated and collinear points; keep at least a triangle or nothing.
export function cleanPolygon(pts) {
  let out = [];
  for (const p of pts || []) {
    if (!out.length || !same(out[out.length - 1], p)) out.push({ col: p.col, row: p.row });
  }
  if (out.length > 1 && same(out[0], out[out.length - 1])) out.pop();
  let changed = true;
  while (changed && out.length >= 3) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i - 1 + out.length) % out.length], b = out[i], c = out[(i + 1) % out.length];
      const cross = (b.col - a.col) * (c.row - b.row) - (b.row - a.row) * (c.col - b.col);
      if (Math.abs(cross) < 1e-9 || same(a, b) || same(b, c)) { out.splice(i, 1); changed = true; break; }
    }
  }
  return out.length >= 3 ? out : [];
}

// The polygon wound the requested way.
const orient = (pts, positive) => {
  const a = area2(pts);
  return (a > 0) === positive ? pts : [...pts].reverse();
};

// Distance from a point to a segment.
const distToSeg = (p, a, b) => {
  const dx = b.col - a.col, dy = b.row - a.row;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p.col - a.col) * dx + (p.row - a.row) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.col - (a.col + t * dx), p.row - (a.row + t * dy));
};

// 1 inside, 0 on the edge, -1 outside.
const classify = (p, poly) => {
  for (let i = 0; i < poly.length; i++) {
    if (distToSeg(p, poly[i], poly[(i + 1) % poly.length]) < 1e-6) return 0;
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.row > p.row) !== (b.row > p.row)
      && p.col < ((b.col - a.col) * (p.row - a.row)) / (b.row - a.row) + a.col) inside = !inside;
  }
  return inside ? 1 : -1;
};

// Split points along each edge, found once per pair so both polygons get the
// exact same coordinates for a shared point.
const splitEdges = (A, B) => {
  const ta = A.map(() => [0, 1]);
  const tb = B.map(() => [0, 1]);
  // Position of p along a->b (0 at a, 1 at b).
  const paramOn = (p, a, b) => {
    const dx = b.col - a.col, dy = b.row - a.row;
    const len2 = dx * dx + dy * dy;
    return len2 ? ((p.col - a.col) * dx + (p.row - a.row) * dy) / len2 : 0;
  };
  for (let i = 0; i < A.length; i++) {
    const a1 = A[i], a2 = A[(i + 1) % A.length];
    for (let j = 0; j < B.length; j++) {
      const b1 = B[j], b2 = B[(j + 1) % B.length];
      const rx = a2.col - a1.col, ry = a2.row - a1.row;
      const sx = b2.col - b1.col, sy = b2.row - b1.row;
      const den = rx * sy - ry * sx;
      const lenA = Math.hypot(rx, ry), lenB = Math.hypot(sx, sy);
      if (Math.abs(den) < 1e-9 * lenA * lenB) {
        // Parallel: only collinear overlap matters — split each at the
        // other's endpoints that lie on it.
        if (distToSeg(b1, a1, a2) < 1e-6 || distToSeg(b2, a1, a2) < 1e-6
          || distToSeg(a1, b1, b2) < 1e-6 || distToSeg(a2, b1, b2) < 1e-6) {
          for (const q of [b1, b2]) if (distToSeg(q, a1, a2) < 1e-6) ta[i].push(paramOn(q, a1, a2));
          for (const q of [a1, a2]) if (distToSeg(q, b1, b2) < 1e-6) tb[j].push(paramOn(q, b1, b2));
        }
        continue;
      }
      const qx = b1.col - a1.col, qy = b1.row - a1.row;
      const t = (qx * sy - qy * sx) / den;
      const u = (qx * ry - qy * rx) / den;
      const tolA = 1e-7 / lenA, tolB = 1e-7 / lenB;
      if (t < -tolA || t > 1 + tolA || u < -tolB || u > 1 + tolB) continue;
      ta[i].push(Math.max(0, Math.min(1, t)));
      tb[j].push(Math.max(0, Math.min(1, u)));
    }
  }
  // Cut a polygon's edges at the split positions into directed segments.
  const build = (P, ts) => {
    const segs = [];
    P.forEach((a, i) => {
      const b = P[(i + 1) % P.length];
      const len = Math.hypot(b.col - a.col, b.row - a.row);
      const sorted = [...new Set(ts[i])].sort((x, y) => x - y);
      const pts = [];
      sorted.forEach((t) => {
        const p = t <= 0 ? a : t >= 1 ? b : { col: a.col + t * (b.col - a.col), row: a.row + t * (b.row - a.row) };
        if (!pts.length || Math.hypot(p.col - pts[pts.length - 1].col, p.row - pts[pts.length - 1].row) > 1e-6 * Math.max(1, len)) pts.push(p);
        else if (t >= 1) pts[pts.length - 1] = b;
      });
      for (let k = 0; k + 1 < pts.length; k++) segs.push([pts[k], pts[k + 1]]);
    });
    return segs;
  };
  return { segA: build(A, ta), segB: build(B, tb) };
};

// Map key for a point, rounded so equal points share a key.
const keyOf = (p) => `${Math.round(p.col * 1e5)},${Math.round(p.row * 1e5)}`;

// Link directed segments into closed loops. At a vertex with several ways
// out, take the sharpest turn toward the kept region so pieces that touch at
// a corner come out as separate polygons.
const linkLoops = (segs) => {
  const out = new Map();
  segs.forEach((s, idx) => {
    const k = keyOf(s[0]);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(idx);
  });
  const used = new Array(segs.length).fill(false);
  const loops = [];
  for (let start = 0; start < segs.length; start++) {
    if (used[start]) continue;
    const loop = [];
    let cur = start;
    let guard = 0;
    while (cur != null && !used[cur] && guard++ < 100000) {
      used[cur] = true;
      const [p, q] = segs[cur];
      loop.push(p);
      if (keyOf(q) === keyOf(segs[start][0])) { cur = null; break; }
      const cands = (out.get(keyOf(q)) || []).filter((i) => !used[i]);
      if (!cands.length) { cur = null; break; }
      if (cands.length === 1) { cur = cands[0]; continue; }
      // Region is on the left (positive orientation). Sharpest left turn.
      const inAng = Math.atan2(q.row - p.row, q.col - p.col);
      let best = null, bestTurn = -Infinity;
      cands.forEach((i) => {
        const [c, d] = segs[i];
        let turn = Math.atan2(d.row - c.row, d.col - c.col) - inAng;
        while (turn <= -Math.PI) turn += 2 * Math.PI;
        while (turn > Math.PI) turn -= 2 * Math.PI;
        if (turn > bestTurn) { bestTurn = turn; best = i; }
      });
      cur = best;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
};

// One overlay pass: A − B as loops, outers and holes mixed.
const differenceLoops = (A, B) => {
  const { segA, segB } = splitEdges(A, B);
  const kept = [];
  // Midpoint of a segment.
  const midOf = (s) => ({ col: (s[0].col + s[1].col) / 2, row: (s[0].row + s[1].row) / 2 });
  const bDirs = segB.map((s) => ({ s, m: midOf(s) }));
  segA.forEach((s) => {
    const m = midOf(s);
    const c = classify(m, B);
    if (c < 0) { kept.push(s); return; }
    if (c > 0) return;
    // On B's edge: both regions on the same side → covered, drop it.
    const dx = s[1].col - s[0].col, dy = s[1].row - s[0].row;
    const twin = bDirs.find(({ s: t, m: tm }) => same(tm, m) || distToSeg(m, t[0], t[1]) < 1e-6);
    if (!twin) { kept.push(s); return; }
    const tdx = twin.s[1].col - twin.s[0].col, tdy = twin.s[1].row - twin.s[0].row;
    if (dx * tdx + dy * tdy < 0) kept.push(s);
  });
  segB.forEach((s) => {
    if (classify(midOf(s), A) > 0) kept.push([s[1], s[0]]);
  });
  return linkLoops(kept).map(cleanPolygon).filter((l) => l.length >= 3 && Math.abs(area2(l)) > 1e-6);
};

// A rectangle as corner points.
const bigRect = (c1, r1, c2, r2) => [
  { col: c1, row: r1 }, { col: c2, row: r1 }, { col: c2, row: r2 }, { col: c1, row: r2 },
];

// A − B as a list of hole-free polygons (positive orientation).
export function subtractPolygon(Ain, Bin, depth = 0) {
  const A = orient(cleanPolygon(Ain), true);
  const B = orient(cleanPolygon(Bin), true);
  if (A.length < 3) return [];
  if (B.length < 3) return [A];
  // Quick reject on bounding boxes.
  const bb = (P) => P.reduce((m, p) => ({
    c1: Math.min(m.c1, p.col), r1: Math.min(m.r1, p.row), c2: Math.max(m.c2, p.col), r2: Math.max(m.r2, p.row),
  }), { c1: Infinity, r1: Infinity, c2: -Infinity, r2: -Infinity });
  const ba = bb(A), bbB = bb(B);
  if (bbB.c1 >= ba.c2 - EPS || bbB.c2 <= ba.c1 + EPS || bbB.r1 >= ba.r2 - EPS || bbB.r2 <= ba.r1 + EPS) return [A];

  const loops = differenceLoops(A, B);
  const outers = loops.filter((l) => area2(l) > 0);
  const holes = loops.filter((l) => area2(l) < 0);
  if (!holes.length || depth > 4) return outers;
  // A hole: cut the outline in two through the middle of the room and
  // subtract from each half, so neither half has a hole.
  const h = bb(holes[0]);
  const cx = (h.c1 + h.c2) / 2;
  const pad = 10;
  const left = subtractPolygon(A, bigRect(cx, ba.r1 - pad, ba.c2 + pad, ba.r2 + pad), depth + 1);
  const right = subtractPolygon(A, bigRect(ba.c1 - pad, ba.r1 - pad, cx, ba.r2 + pad), depth + 1);
  return [...left, ...right].flatMap((piece) => subtractPolygon(piece, B, depth + 1));
}

// Subtract several polygons from several pieces.
export function subtractAll(pieces, cutters, deadline = Infinity) {
  let cur = (pieces || []).filter((p) => Array.isArray(p) && p.length <= 2000)
    .map((p) => cleanPolygon(p)).filter((p) => p.length >= 3);
  for (const c of cutters || []) {
    if (!c || c.length < 3 || c.length > 2000) continue;
    if (typeof performance !== 'undefined' && performance.now() > deadline) break;
    if (cur.length > 200) break;
    cur = cur.flatMap((p) => subtractPolygon(p, c));
    if (!cur.length) break;
  }
  return cur.filter((p) => polygonArea(p) > 1e-4);
}

// Area-weighted centre of a polygon (the average of its points if it has no area).
export function polygonCentroid(pts) {
  const a = area2(pts);
  if (Math.abs(a) < 1e-9) {
    const n = pts.length || 1;
    return { col: pts.reduce((s, p) => s + p.col, 0) / n, row: pts.reduce((s, p) => s + p.row, 0) / n };
  }
  let cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    const f = p.col * q.row - q.col * p.row;
    cx += (p.col + q.col) * f;
    cy += (p.row + q.row) * f;
  }
  return { col: cx / (3 * a), row: cy / (3 * a) };
}

// A point well inside the polygon for a label (centroid if it's inside,
// otherwise the middle of the widest horizontal run through the middle).
export function labelPoint(pts) {
  const c = polygonCentroid(pts);
  if (classify(c, pts) > 0) return c;
  const rows = pts.map((p) => p.row);
  const y = (Math.min(...rows) + Math.max(...rows)) / 2 + 1e-4;
  const xs = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a.row > y) !== (b.row > y)) xs.push(a.col + ((y - a.row) * (b.col - a.col)) / (b.row - a.row));
  }
  xs.sort((m, n) => m - n);
  let best = c, bestW = -1;
  for (let i = 0; i + 1 < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > bestW) { bestW = xs[i + 1] - xs[i]; best = { col: (xs[i] + xs[i + 1]) / 2, row: y }; }
  }
  return best;
}

// Room outline as points (rect rooms, parts rooms, polygon rooms).
export function roomPolygons(room, getOutlinePoints) {
  if (Array.isArray(room.polyPts) && room.polyPts.length >= 3) return [room.polyPts];
  if (Array.isArray(room.parts) && room.parts.length) {
    return room.parts.map((p) => bigRect(p.col, p.row, p.col + p.w, p.row + p.h));
  }
  if (getOutlinePoints) {
    const pts = getOutlinePoints(room);
    if (pts && pts.length >= 3) return [pts];
  }
  return [bigRect(room.col, room.row, room.col + room.w, room.row + room.h)];
}

/**
 * Pull a room's straight edges onto nearby parallel walls: any horizontal or
 * vertical edge within maxD (cells) of a parallel edge of a target (the
 * boundary, the rooms beside it) that runs alongside it moves onto that line,
 * so a room drawn close to the boundary or to a finished room shares its wall
 * instead of leaving a sliver. Returns the new points (or the old ones if the
 * snap would collapse the room).
 */
export function snapEdgesToWalls(pts, targets, maxD) {
  if (!Array.isArray(pts) || pts.length < 3) return pts;
  const stepped = snapEdgesStepped(pts, targets, maxD);
  if (stepped) return stepped;
  return snapEdgesWhole(pts, targets, maxD);
}

// A wall that carries on in line past either end of the span [lo, hi] (end to
// end, within a foot) and sits within half of maxD of it, or null.
function inlineWall(edges, lo, hi, at, maxD) {
  let best = null, bestD = Math.min(0.5, maxD / 2) + 1e-9;
  for (const t of edges) {
    const tv = t.x != null ? t.x : t.y;
    const gap = Math.max(t.lo - hi, lo - t.hi);
    if (gap < -1e-6 || gap > 1) continue; // overlapping ones are handled as alongside
    const d = Math.abs(tv - at);
    if (d > 1e-6 && d < bestD) { bestD = d; best = tv; }
  }
  return best;
}

// Target edges, split by direction.
function targetEdges(targets) {
  const vEdges = [], hEdges = [];
  for (const poly of targets || []) {
    if (!Array.isArray(poly) || poly.length < 3) continue;
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length];
      if (Math.abs(a.col - b.col) < 1e-6 && Math.abs(a.row - b.row) > 1e-6) vEdges.push({ x: a.col, lo: Math.min(a.row, b.row), hi: Math.max(a.row, b.row) });
      else if (Math.abs(a.row - b.row) < 1e-6 && Math.abs(a.col - b.col) > 1e-6) hEdges.push({ y: a.row, lo: Math.min(a.col, b.col), hi: Math.max(a.col, b.col) });
    });
  }
  return { vEdges, hEdges };
}

/**
 * Each part of an edge goes onto the wall it runs alongside: where an edge
 * passes two neighbours whose walls sit a few inches apart, it steps to follow
 * both instead of matching one and leaving a sliver along the other. Only for
 * outlines made of horizontal and vertical edges taking turns; returns null
 * otherwise (the whole-edge snap below handles those).
 */
function snapEdgesStepped(pts, targets, maxD) {
  const n = pts.length;
  if (n < 4 || n % 2) return null;
  const dirs = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    if (Math.abs(a.row - b.row) < 1e-6 && Math.abs(a.col - b.col) > 1e-6) return 'h';
    if (Math.abs(a.col - b.col) < 1e-6 && Math.abs(a.row - b.row) > 1e-6) return 'v';
    return null;
  });
  if (dirs.some((d, i) => !d || d === dirs[(i + 1) % n])) return null;
  const { vEdges, hEdges } = targetEdges(targets);
  const MIN_PIECE = 0.5; // shorter steps than this aren't worth a jog
  // For each edge: pieces [{ s0, s1, off }] in travel order.
  const edges = pts.map((a, i) => {
    const b = pts[(i + 1) % n];
    const horiz = dirs[i] === 'h';
    const sa = horiz ? a.col : a.row, sb = horiz ? b.col : b.row;
    const at = horiz ? a.row : a.col;
    const lo = Math.min(sa, sb), hi = Math.max(sa, sb);
    const cands = (horiz ? hEdges : vEdges)
      .map((t) => ({ off: horiz ? t.y : t.x, lo: Math.max(lo, t.lo), hi: Math.min(hi, t.hi) }))
      .filter((t) => t.hi - t.lo > 1e-6 && Math.abs(t.off - at) <= maxD + 1e-9);
    const cuts = [...new Set([lo, hi, ...cands.flatMap((t) => [t.lo, t.hi])])].sort((x, y) => x - y);
    let pieces = [];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const p = cuts[k], q = cuts[k + 1];
      if (q - p < 1e-6) continue;
      const m = (p + q) / 2;
      let off = at, d = Infinity, wall = false;
      for (const t of cands) if (t.lo <= m && m <= t.hi && Math.abs(t.off - at) < d) { d = Math.abs(t.off - at); off = t.off; wall = true; }
      if (pieces.length && Math.abs(pieces[pieces.length - 1].off - off) < 1e-6) pieces[pieces.length - 1].s1 = q;
      else pieces.push({ s0: p, s1: q, off, wall });
    }
    // Fold pieces too short to matter into a neighbour.
    let merged = true;
    while (merged && pieces.length > 1) {
      merged = false;
      for (let k = 0; k < pieces.length; k++) {
        // Short steps, and short stretches with no wall beside them (a gap
        // between two neighbours), follow the wall next to them.
        const len = pieces[k].s1 - pieces[k].s0;
        if (len >= MIN_PIECE && (pieces[k].wall || len >= 2 || pieces.every((pc) => !pc.wall))) continue;
        const into = k === 0 ? 1 : k === pieces.length - 1 ? k - 1
          : (pieces[k - 1].s1 - pieces[k - 1].s0 >= pieces[k + 1].s1 - pieces[k + 1].s0 ? k - 1 : k + 1);
        pieces[into] = { s0: Math.min(pieces[into].s0, pieces[k].s0), s1: Math.max(pieces[into].s1, pieces[k].s1), off: pieces[into].off, wall: pieces[into].wall };
        pieces.splice(k, 1);
        merged = true;
        break;
      }
      for (let k = 0; k + 1 < pieces.length; k++) {
        if (Math.abs(pieces[k].off - pieces[k + 1].off) < 1e-6) { pieces[k].s1 = pieces[k + 1].s1; pieces.splice(k + 1, 1); k--; }
      }
    }
    // Nothing alongside: line up with a wall that carries on in line past an
    // end of this edge (side-by-side rooms share their front and back walls).
    if (pieces.length === 1 && !pieces[0].wall) {
      const inl = inlineWall(horiz ? hEdges : vEdges, lo, hi, at, maxD);
      if (inl != null) pieces[0].off = inl;
    }
    if (sa > sb) pieces = pieces.reverse().map((pc) => ({ s0: pc.s1, s1: pc.s0, off: pc.off }));
    return { horiz, pieces };
  });
  if (edges.every((e, i) => e.pieces.length === 1 && Math.abs(e.pieces[0].off - (e.horiz ? pts[i].row : pts[i].col)) < 1e-9)) return pts;
  const out = [];
  for (let i = 0; i < n; i++) {
    const prev = edges[(i - 1 + n) % n], cur = edges[i];
    const lastOff = prev.pieces[prev.pieces.length - 1].off, firstOff = cur.pieces[0].off;
    // The corner where the previous edge meets this one.
    out.push(cur.horiz ? { col: lastOff, row: firstOff } : { col: firstOff, row: lastOff });
    // Steps along this edge.
    for (let k = 0; k + 1 < cur.pieces.length; k++) {
      const sb = cur.pieces[k].s1, o1 = cur.pieces[k].off, o2 = cur.pieces[k + 1].off;
      out.push(cur.horiz ? { col: sb, row: o1 } : { col: o1, row: sb });
      out.push(cur.horiz ? { col: sb, row: o2 } : { col: o2, row: sb });
    }
  }
  const clean = cleanPolygon(out);
  if (clean.length < 3 || polygonArea(clean) < polygonArea(pts) * 0.5) return pts;
  return clean;
}

// Whole edges onto the nearest wall (any outline).
function snapEdgesWhole(pts, targets, maxD) {
  const { vEdges, hEdges } = targetEdges(targets);
  const out = pts.map((p) => ({ col: p.col, row: p.row }));
  const n = pts.length;
  const moves = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const vertical = Math.abs(a.col - b.col) < 1e-6, horizontal = Math.abs(a.row - b.row) < 1e-6;
    if (vertical === horizontal) continue;
    const lo = vertical ? Math.min(a.row, b.row) : Math.min(a.col, b.col);
    const hi = vertical ? Math.max(a.row, b.row) : Math.max(a.col, b.col);
    const at = vertical ? a.col : a.row;
    let best = null, bestD = maxD + 1e-9;
    for (const t of vertical ? vEdges : hEdges) {
      const overlap = Math.min(hi, t.hi) - Math.max(lo, t.lo);
      if (overlap < Math.min(0.5, (hi - lo) / 2)) continue; // must run alongside
      const tv = vertical ? t.x : t.y;
      const d = Math.abs(tv - at);
      if (d < bestD) { bestD = d; best = tv; }
    }
    if (best == null) best = inlineWall(vertical ? vEdges : hEdges, lo, hi, at, maxD);
    if (best != null && Math.abs(best - at) > 1e-6) moves.push({ i, vertical, to: best });
  }
  if (!moves.length) return pts;
  for (const { i, vertical, to } of moves) {
    const j = (i + 1) % n;
    if (vertical) { out[i].col = to; out[j].col = to; } else { out[i].row = to; out[j].row = to; }
  }
  const clean = cleanPolygon(out);
  if (clean.length < 3 || polygonArea(clean) < polygonArea(pts) * 0.5) return pts;
  return clean;
}

// ── Combine: joining rooms that share walls ─────────────────────────────────

// Points closer than this (in grid cells) are the same point when rooms are
// joined; rooms drawn against each other line up to well within it.
const JOIN_TOL = 1e-3;
// A point as a map key, to JOIN_TOL.
const joinKey = (p) => `${Math.round(p.col / JOIN_TOL)},${Math.round(p.row / JOIN_TOL)}`;

/**
 * Whether two outlines share a stretch of wall (some edge of one lies along
 * an edge of the other for more than minLen cells), as two rooms side by side
 * do. Corners merely touching don't count.
 */
export function wallsTouch(A, B, minLen = 0.01) {
  for (let i = 0; i < A.length; i++) {
    const a = A[i], b = A[(i + 1) % A.length];
    const dx = b.col - a.col, dy = b.row - a.row, L = Math.hypot(dx, dy);
    if (L < JOIN_TOL) continue;
    const ux = dx / L, uy = dy / L;
    for (let j = 0; j < B.length; j++) {
      const c = B[j], d = B[(j + 1) % B.length];
      // Both ends of c–d on the line through a–b?
      const offC = Math.abs((c.col - a.col) * uy - (c.row - a.row) * ux);
      const offD = Math.abs((d.col - a.col) * uy - (d.row - a.row) * ux);
      if (offC > JOIN_TOL || offD > JOIN_TOL) continue;
      const tc = (c.col - a.col) * ux + (c.row - a.row) * uy, td = (d.col - a.col) * ux + (d.row - a.row) * uy;
      const overlap = Math.min(L, Math.max(tc, td)) - Math.max(0, Math.min(tc, td));
      if (overlap > minLen) return true;
    }
  }
  return false;
}

/**
 * Join outlines that sit side by side (sharing walls, not overlapping) into
 * one outline: the walls they share disappear and the rest are linked into a
 * single loop. Returns the joined points, or null when the outlines overlap,
 * don't all connect, or would leave a hole or a pinch (two rooms meeting at
 * just a corner).
 */
export function joinTouching(polys) {
  const shapes = (polys || []).filter((p) => Array.isArray(p) && p.length >= 3).map((p) => orient(p, true));
  if (shapes.length < 2) return shapes[0] ? cleanPolygon(shapes[0]) : null;
  const allPts = shapes.flat();
  // Every edge, cut wherever another outline's corner lies on it, so shared
  // stretches become matching pieces.
  const pieces = [];
  shapes.forEach((pts, si) => {
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const dx = b.col - a.col, dy = b.row - a.row, L2 = dx * dx + dy * dy;
      if (L2 < JOIN_TOL * JOIN_TOL) continue;
      const ts = [0, 1];
      for (const p of allPts) {
        const t = ((p.col - a.col) * dx + (p.row - a.row) * dy) / L2;
        if (t > 1e-6 && t < 1 - 1e-6 && distToSeg(p, a, b) < JOIN_TOL) ts.push(t);
      }
      ts.sort((m, n) => m - n);
      for (let k = 0; k + 1 < ts.length; k++) {
        const p = { col: a.col + dx * ts[k], row: a.row + dy * ts[k] };
        const q = { col: a.col + dx * ts[k + 1], row: a.row + dy * ts[k + 1] };
        if (joinKey(p) !== joinKey(q)) pieces.push({ a: p, b: q, ka: joinKey(p), kb: joinKey(q), si });
      }
    }
  });
  // A piece run the other way by another outline is a shared wall: both go.
  // The same piece run the same way by two outlines means they overlap.
  const byKey = new Map();
  for (const pc of pieces) {
    const k = `${pc.ka}>${pc.kb}`;
    if (byKey.has(k) && byKey.get(k).si !== pc.si) return null;
    byKey.set(k, pc);
  }
  const kept = pieces.filter((pc) => !byKey.has(`${pc.kb}>${pc.ka}`));
  if (kept.length === pieces.length) return null; // nothing shared: not touching
  // Link what's left into loops; exactly one loop, using every piece, is a
  // single room with no hole.
  const next = new Map();
  for (const pc of kept) {
    if (next.has(pc.ka)) return null; // two walls leave one corner: a pinch
    next.set(pc.ka, pc);
  }
  const out = [];
  let pc = kept[0];
  for (let n = 0; n < kept.length; n++) {
    out.push(pc.a);
    pc = next.get(pc.kb);
    if (!pc) return null;
    if (pc === kept[0]) return n === kept.length - 1 ? cleanPolygon(out) : null;
  }
  return null;
}

/**
 * Split a room outline into rectangles, biggest first, that together cover it:
 * an L-shaped room becomes two rectangles, a T three. Each comes back as four
 * corners [{ col, row }] going round. Pieces under minArea (grid cells²) are
 * left out. A slanted wall is followed in steps of the outline's own corners,
 * so only square-cornered outlines split exactly.
 */
export function rectanglePieces(pts, minArea = 0) {
  if (!pts || pts.length < 3) return [];
  // The outline's corner positions cut the plane into a grid of cells.
  const uniq = (vals) => [...new Set(vals.map((v) => Math.round(v * 1e6) / 1e6))].sort((a, b) => a - b);
  const xs = uniq(pts.map((p) => p.col)), ys = uniq(pts.map((p) => p.row));
  const nx = xs.length - 1, ny = ys.length - 1;
  if (nx < 1 || ny < 1) return [];
  // Is point (x, y) inside the outline? (even-odd)
  const inside = (x, y) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a.row > y) !== (b.row > y) && x < ((b.col - a.col) * (y - a.row)) / (b.row - a.row) + a.col) c = !c;
    }
    return c;
  };
  const open = [];
  for (let j = 0; j < ny; j++) {
    open.push([]);
    for (let i = 0; i < nx; i++) open[j].push(inside((xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2));
  }
  const out = [];
  for (;;) {
    // The biggest rectangle of cells still open (by area, not cell count).
    let best = null;
    for (let j0 = 0; j0 < ny; j0++) {
      for (let i0 = 0; i0 < nx; i0++) {
        if (!open[j0][i0]) continue;
        let iMax = nx;
        for (let j1 = j0; j1 < ny && open[j1][i0]; j1++) {
          let i1 = i0;
          while (i1 < iMax && open[j1][i1]) i1++;
          iMax = i1;
          const area = (xs[iMax] - xs[i0]) * (ys[j1 + 1] - ys[j0]);
          if (!best || area > best.area) best = { area, i0, i1: iMax, j0, j1: j1 + 1 };
        }
      }
    }
    if (!best) break;
    for (let j = best.j0; j < best.j1; j++) for (let i = best.i0; i < best.i1; i++) open[j][i] = false;
    if (best.area < minArea) continue;
    const c0 = xs[best.i0], c1 = xs[best.i1], r0 = ys[best.j0], r1 = ys[best.j1];
    out.push([{ col: c0, row: r0 }, { col: c1, row: r0 }, { col: c1, row: r1 }, { col: c0, row: r1 }]);
  }
  return out;
}

/**
 * Fold thin rectangles into the rectangle beside them. Auto Scan can cut a
 * strip off a room (the floor along a kitchen counter, a closet the width of
 * a bedroom wall); where a piece under maxThin across (grid units, by axis:
 * { col, row }) lies against another along the whole of a side, so the two
 * make one rectangle, they become one. items: [{ pts: 4 corners, … }];
 * join(a, b) gives what the merged item carries besides its corners (name,
 * windows). Ends within tol (grid units) count as lined up; the two must
 * touch, within touch (grid units), and canJoin(a, b), given the shared
 * edge's ends, must allow it (no wall along that edge).
 */
export function mergeThinRectangles(items, maxThin, join = (a) => a, tol = { col: 0.05, row: 0.05 }, touch = tol, canJoin = null) {
  const box = (it) => {
    const cs = it.pts.map((p) => p.col), rs = it.pts.map((p) => p.row);
    return { c0: Math.min(...cs), c1: Math.max(...cs), r0: Math.min(...rs), r1: Math.max(...rs) };
  };
  const thin = (b) => b.c1 - b.c0 < maxThin.col || b.r1 - b.r0 < maxThin.row;
  const near = (a, b, t) => Math.abs(a - b) <= t;
  let list = items.slice();
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < list.length; i++) {
      for (let j = 0; j < list.length; j++) {
        if (i === j) continue;
        const A = box(list[i]), B = box(list[j]);
        if (!thin(A)) continue;
        // Side by side (same top and bottom) or stacked (same left and right).
        const sideBySide = near(A.r0, B.r0, tol.row) && near(A.r1, B.r1, tol.row) && (near(A.c1, B.c0, touch.col) || near(B.c1, A.c0, touch.col));
        const stacked = near(A.c0, B.c0, tol.col) && near(A.c1, B.c1, tol.col) && (near(A.r1, B.r0, touch.row) || near(B.r1, A.r0, touch.row));
        if (!sideBySide && !stacked) continue;
        if (canJoin) {
          const edge = sideBySide
            ? (() => { const c = near(A.c1, B.c0, touch.col) ? A.c1 : A.c0; return [{ col: c, row: Math.max(A.r0, B.r0) }, { col: c, row: Math.min(A.r1, B.r1) }]; })()
            : (() => { const r = near(A.r1, B.r0, touch.row) ? A.r1 : A.r0; return [{ col: Math.max(A.c0, B.c0), row: r }, { col: Math.min(A.c1, B.c1), row: r }]; })();
          if (!canJoin(edge[0], edge[1])) continue;
        }
        // The bigger piece's lines win.
        const big = (B.c1 - B.c0) * (B.r1 - B.r0) >= (A.c1 - A.c0) * (A.r1 - A.r0) ? B : A;
        const c0 = sideBySide ? Math.min(A.c0, B.c0) : big.c0, c1 = sideBySide ? Math.max(A.c1, B.c1) : big.c1;
        const r0 = stacked ? Math.min(A.r0, B.r0) : big.r0, r1 = stacked ? Math.max(A.r1, B.r1) : big.r1;
        const merged = {
          ...join(big === B ? list[j] : list[i], big === B ? list[i] : list[j]),
          pts: [{ col: c0, row: r0 }, { col: c1, row: r0 }, { col: c1, row: r1 }, { col: c0, row: r1 }],
        };
        list = list.filter((_, k) => k !== i && k !== j);
        list.push(merged);
        changed = true;
        break outer;
      }
    }
  }
  return list;
}
