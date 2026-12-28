// Pure geometry / grid-pref helpers extracted from CcDraw so the page file
// stays under the edit-size limit. None of these hold state; they operate on
// the room/dimension/polygon shapes used across the drawing canvas.

// Collect a room's horizontal-edge rows and vertical-edge cols (handles both
// plain and combined/parts rooms) so dimensions anchored to those edges can
// follow the room when it moves.
export const roomEdges = (room) => {
  const rects = room.parts && room.parts.length
    ? room.parts
    : [{ col: room.col, row: room.row, w: room.w, h: room.h }];
  const hRows = new Set();
  const vCols = new Set();
  rects.forEach((rc) => {
    hRows.add(rc.row);
    hRows.add(rc.row + rc.h);
    vCols.add(rc.col);
    vCols.add(rc.col + rc.w);
  });
  return { hRows: [...hRows], vCols: [...vCols] };
};

// Translate a dimension to follow a room move. Only endpoints that sit on the
// room's edges move; a dimension measuring across two rooms only shifts the
// end(s) belonging to the moved room. A dimension fully inside one room (both
// ends on it) also slides its placement axis so it stays beside the room.
export const moveDimWithRoom = (d, room, dCol, dRow) => {
  // Boundary dimensions are pinned to grid points, not room edges, so they
  // stay put when a room moves.
  if (d.boundary) return d;
  const { hRows, vCols } = roomEdges(room);
  const isVert = Math.abs(d.x2 - d.x1) < 0.001 && Math.abs(d.y2 - d.y1) > 0.001;
  const isHorz = Math.abs(d.y2 - d.y1) < 0.001 && Math.abs(d.x2 - d.x1) > 0.001;
  if (isVert) {
    const e1 = hRows.includes(d.y1);
    const e2 = hRows.includes(d.y2);
    const y1 = e1 ? d.y1 + dRow : d.y1;
    const y2 = e2 ? d.y2 + dRow : d.y2;
    const x = (e1 && e2) ? d.x1 + dCol : d.x1;
    return { ...d, x1: x, x2: x, y1, y2 };
  }
  if (isHorz) {
    const e1 = vCols.includes(d.x1);
    const e2 = vCols.includes(d.x2);
    const x1 = e1 ? d.x1 + dCol : d.x1;
    const x2 = e2 ? d.x2 + dCol : d.x2;
    const y = (e1 && e2) ? d.y1 + dRow : d.y1;
    return { ...d, x1, x2, y1: y, y2: y };
  }
  return d;
};

// Remap a dimension whose endpoints sit on a room's edges to follow that room
// across a resize. Only dimensions whose measured endpoints both lie on the
// room (its own width/height dims) are updated, so cross-room dimensions stay
// put. The placement axis offsets to stay the same distance outside the room.
export const moveDimWithResize = (d, oldBox, newBox) => {
  if (d.boundary) return d;
  const eps = 0.001;
  // A coordinate on the old edge moves to the new edge.
  const mapEdge = (v, oldA, oldB, newA, newB) => {
    if (Math.abs(v - oldA) < eps) return newA;
    if (Math.abs(v - oldB) < eps) return newB;
    return v;
  };
  // A coordinate outside the old box keeps its offset from the nearest edge.
  const mapSide = (v, oldA, oldB, newA, newB) => {
    if (v <= oldA + eps) return newA + (v - oldA);
    if (v >= oldB - eps) return newB + (v - oldB);
    return v;
  };
  const isVert = Math.abs(d.x2 - d.x1) < eps && Math.abs(d.y2 - d.y1) > eps;
  const isHorz = Math.abs(d.y2 - d.y1) < eps && Math.abs(d.x2 - d.x1) > eps;
  if (isVert) {
    const y1On = Math.abs(d.y1 - oldBox.top) < eps || Math.abs(d.y1 - oldBox.bottom) < eps;
    const y2On = Math.abs(d.y2 - oldBox.top) < eps || Math.abs(d.y2 - oldBox.bottom) < eps;
    if (!y1On || !y2On) return d;
    const y1 = mapEdge(d.y1, oldBox.top, oldBox.bottom, newBox.top, newBox.bottom);
    const y2 = mapEdge(d.y2, oldBox.top, oldBox.bottom, newBox.top, newBox.bottom);
    const x = mapSide(d.x1, oldBox.left, oldBox.right, newBox.left, newBox.right);
    return { ...d, x1: x, x2: x, y1, y2 };
  }
  if (isHorz) {
    const x1On = Math.abs(d.x1 - oldBox.left) < eps || Math.abs(d.x1 - oldBox.right) < eps;
    const x2On = Math.abs(d.x2 - oldBox.left) < eps || Math.abs(d.x2 - oldBox.right) < eps;
    if (!x1On || !x2On) return d;
    const x1 = mapEdge(d.x1, oldBox.left, oldBox.right, newBox.left, newBox.right);
    const x2 = mapEdge(d.x2, oldBox.left, oldBox.right, newBox.left, newBox.right);
    const y = mapSide(d.y1, oldBox.top, oldBox.bottom, newBox.top, newBox.bottom);
    return { ...d, x1, x2, y1: y, y2: y };
  }
  return d;
};

// Re-derive a dimension's measured endpoints from its vertex anchors after a
// polygon vertex/wall edit, so the dimension follows the moved wall endpoint.
// Only the measured axis updates; the placement offset stays where it was put.
export const reanchorDimensions = (dims, roomId, newPolyPts) => dims.map((d) => {
  if (!d.anchors) return d;
  const eps = 0.001;
  // The moved vertex a dimension end is anchored to, if any.
  const getPt = (a) => (a && a.roomId === roomId && newPolyPts[a.vertexIdx]) ? newPolyPts[a.vertexIdx] : null;
  const p0 = getPt(d.anchors[0]);
  const p1 = getPt(d.anchors[1]);
  const isVert = Math.abs(d.x2 - d.x1) < eps && Math.abs(d.y2 - d.y1) > eps;
  const isHorz = Math.abs(d.y2 - d.y1) < eps && Math.abs(d.x2 - d.x1) > eps;
  if (isVert) {
    return { ...d, y1: p0 ? p0.row : d.y1, y2: p1 ? p1.row : d.y2 };
  }
  if (isHorz) {
    return { ...d, x1: p0 ? p0.col : d.x1, x2: p1 ? p1.col : d.x2 };
  }
  return d;
});

// Axis-aligned rectangles for a room: parts-based rooms use their parts;
// plain and polygon rooms use their bounding box.
const roomRects = (r) => {
  if (Array.isArray(r.parts) && r.parts.length) return r.parts.map((p) => ({ col: p.col, row: p.row, w: p.w, h: p.h }));
  return [{ col: r.col, row: r.row, w: r.w, h: r.h }];
};

// Two axis-aligned rects share a wall when an edge of one coincides with an
// edge of the other over a non-zero span (vertical or horizontal).
export const rectsShareWall = (a, b) => {
  const vTouch = Math.abs((a.col + a.w) - b.col) < 0.001 || Math.abs((b.col + b.w) - a.col) < 0.001;
  const hTouch = Math.abs((a.row + a.h) - b.row) < 0.001 || Math.abs((b.row + b.h) - a.row) < 0.001;
  if (vTouch) {
    const top = Math.max(a.row, b.row);
    const bot = Math.min(a.row + a.h, b.row + b.h);
    if (bot - top > 0.001) return true;
  }
  if (hTouch) {
    const left = Math.max(a.col, b.col);
    const right = Math.min(a.col + a.w, b.col + b.w);
    if (right - left > 0.001) return true;
  }
  return false;
};

// Two rooms share a wall if any of their rectangles share a wall.
export const roomsShareWall = (a, b) => {
  const ra = roomRects(a), rb = roomRects(b);
  return ra.some((x) => rb.some((y) => rectsShareWall(x, y)));
};

// The selected rooms may be combined only if they form one connected group
// joined by shared walls (BFS over the adjacency graph).
export const selectedRoomsConnected = (selected) => {
  if (selected.length < 2) return false;
  const seen = new Set([0]);
  const queue = [0];
  while (queue.length) {
    const cur = queue.shift();
    for (let j = 0; j < selected.length; j++) {
      if (seen.has(j)) continue;
      if (roomsShareWall(selected[cur], selected[j])) { seen.add(j); queue.push(j); }
    }
  }
  return seen.size === selected.length;
};

// Remove vertices that sit on a straight line between their neighbors so a
// polygon traced from boundary dimensions keeps only its true corners.
export const simplifyCollinearPts = (pts) => {
  if (!pts || pts.length < 3) return pts || [];
  const n = pts.length;
  const keep = [];
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const cross = (b.col - a.col) * (c.row - b.row) - (b.row - a.row) * (c.col - b.col);
    if (Math.abs(cross) > 1e-9) keep.push(b);
  }
  return keep.length >= 3 ? keep : pts;
};

// Grid settings are a per-user preference. Each user's snap resolution, grid
// size, and scale are stored in localStorage under their own key so the
// settings stick across sessions and are never changed by opening a project.
export const gridSettingsKey = (uid) => `cc-draw-grid:${uid || 'guest'}`;
// The grid and snap settings saved in this browser, or null.
export const loadGridSettings = (uid) => {
  try {
    const raw = localStorage.getItem(gridSettingsKey(uid));
    if (raw) return JSON.parse(raw);
  } catch { /* ignore malformed entry */ }
  return null;
};
// Auto Stairs: a stairway is one straight run. When the fill from a click
// spills through the doorway at the top or bottom of the stairs into the hall
// beyond, keep just the rectangle the click is in. The outline (square
// corners only) is cut into strips across its rows and, separately, its
// columns; the strip under the click is stretched along while the next strip
// has the same two sides, and the smaller of the two rectangles is kept (the
// spill never shares both sides with the run). A rectangle, or an outline
// with angled walls, comes back as it is.
export const stairRun = (pts, point) => {
  if (!Array.isArray(pts) || pts.length <= 4 || !point) return pts;
  const E = 1e-6;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    if (Math.abs(a.col - b.col) > E && Math.abs(a.row - b.row) > E) return pts;
  }
  // Inside spans of the outline across the line u = c (u = row or col).
  const spans = (c, u, v) => {
    const xs = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      if (Math.abs(a[v] - b[v]) > E) continue; // runs along u: crosses the line?
      const lo = Math.min(a[u], b[u]), hi = Math.max(a[u], b[u]);
      if (c > lo && c < hi) xs.push(a[v]);
    }
    xs.sort((p, q) => p - q);
    const out = [];
    for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
    return out;
  };
  // The rectangle along u (strips across u) holding the click, or null.
  const rectAlong = (u, v) => {
    const cuts = [...new Set(pts.map((p) => p[u]))].sort((p, q) => p - q);
    const k = cuts.findIndex((c, i) => i + 1 < cuts.length && point[u] >= c && point[u] <= cuts[i + 1]);
    if (k < 0) return null;
    const spanAt = (i) => spans((cuts[i] + cuts[i + 1]) / 2, u, v).find(([lo, hi]) => point[v] >= lo - E && point[v] <= hi + E) || null;
    const s = spanAt(k);
    if (!s) return null;
    const same = (t) => t && Math.abs(t[0] - s[0]) < E && Math.abs(t[1] - s[1]) < E;
    let lo = k, hi = k;
    while (lo > 0 && same(spans((cuts[lo - 1] + cuts[lo]) / 2, u, v).find(([a, b]) => a < s[1] - E && b > s[0] + E))) lo--;
    while (hi + 2 < cuts.length && same(spans((cuts[hi + 1] + cuts[hi + 2]) / 2, u, v).find(([a, b]) => a < s[1] - E && b > s[0] + E))) hi++;
    return { [u]: [cuts[lo], cuts[hi + 1]], [v]: s };
  };
  const byRows = rectAlong('row', 'col'), byCols = rectAlong('col', 'row');
  const area = (r) => (r ? (r.row[1] - r.row[0]) * (r.col[1] - r.col[0]) : Infinity);
  const r = area(byRows) <= area(byCols) ? byRows : byCols;
  if (!r || !Number.isFinite(area(r)) || area(r) <= 0) return pts;
  return [
    { col: r.col[0], row: r.row[0] }, { col: r.col[1], row: r.row[0] },
    { col: r.col[1], row: r.row[1] }, { col: r.col[0], row: r.row[1] },
  ];
};
