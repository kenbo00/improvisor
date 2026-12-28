// Area-weighted centroid (in cell coordinates) of the union of rectangles —
// used to center a single label inside a combined (L-shaped) room.
export function unionCentroid(rects) {
  let sumX = 0, sumY = 0, count = 0;
  for (const r of rects) {
    for (let row = r.row; row < r.row + r.h; row++) {
      for (let col = r.col; col < r.col + r.w; col++) {
        sumX += col + 0.5;
        sumY += row + 0.5;
        count++;
      }
    }
  }
  return count ? { x: sumX / count, y: sumY / count } : { x: 0, y: 0 };
}

// Rasterize rectangles into the set of grid cells they cover.
const coverCells = (rects) => {
  const covered = new Set();
  for (const r of rects) {
    for (let row = r.row; row < r.row + r.h; row++) {
      for (let col = r.col; col < r.col + r.w; col++) covered.add(`${col},${row}`);
    }
  }
  return covered;
};

// Trace the outside of a set of covered cells as closed loops of directed
// boundary edges. Shared by the SVG-path and vertex-list outlines so both
// derive the union the same way.
const traceLoops = (covered) => {
  // A cell is part of the shape.
  const isCov = (col, row) => covered.has(`${col},${row}`);

  // An edge belongs to the outline only where the neighbouring cell is empty.
  const edges = [];
  for (const key of covered) {
    const [col, row] = key.split(',').map((n) => Number(n));
    if (!isCov(col, row - 1)) edges.push([col, row, col + 1, row]);            // top →
    if (!isCov(col + 1, row)) edges.push([col + 1, row, col + 1, row + 1]);    // right ↓
    if (!isCov(col, row + 1)) edges.push([col + 1, row + 1, col, row + 1]);    // bottom ←
    if (!isCov(col - 1, row)) edges.push([col, row + 1, col, row]);            // left ↑
  }

  // Chain edges into closed loops by matching each edge's end to the next
  // edge's start.
  const used = new Array(edges.length).fill(false);
  const byStart = new Map();
  edges.forEach((e, i) => {
    const k = `${e[0]},${e[1]}`;
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(i);
  });

  const loops = [];
  for (let i = 0; i < edges.length; i++) {
    if (used[i]) continue;
    const loop = [];
    let cur = i;
    while (cur !== -1 && !used[cur]) {
      used[cur] = true;
      loop.push(edges[cur]);
      const k = `${edges[cur][2]},${edges[cur][3]}`;
      const nexts = byStart.get(k) || [];
      cur = nexts.find((n) => !used[n]) ?? -1;
    }
    loops.push(loop);
  }
  return loops;
};

// Compute the outline of the union of grid-aligned rectangles as SVG path
// data (already scaled by `scale`). Returns one 'd' string per closed loop.
// Used to stroke/fill a combined (grouped) room as a single shape without
// drawing the internal shared edges between its member rectangles.
export function unionOutlinePaths(rects, scale = 1) {
  return traceLoops(coverCells(rects)).map((loop) => {
    const f = loop[0];
    let d = `M ${f[0] * scale} ${f[1] * scale}`;
    for (const e of loop) d += ` L ${e[2] * scale} ${e[3] * scale}`;
    d += ' Z';
    return d;
  });
}

// Drop vertices that sit on a straight line between their neighbors so the
// outline keeps only its true corners (a union of grid cells otherwise yields
// one vertex per cell along a straight wall).
const simplifyCollinear = (pts) => {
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

// Outer boundary of a union of grid-aligned rectangles as an ordered list of
// corner vertices (collinear points removed). Picks the largest traced loop
// as the outer outline. Used by the Edit Points tool for combined rooms.
export function unionOuterLoop(rects) {
  if (!rects || !rects.length) return [];
  const loops = traceLoops(coverCells(rects));
  let best = [];
  for (const l of loops) if (l.length > best.length) best = l;
  const pts = best.map((e) => ({ col: e[0], row: e[1] }));
  return simplifyCollinear(pts);
}

// Unified outline vertices for any room shape, used by the Edit Points tool.
// Polygon rooms use their stored vertices; combined (parts) rooms use the
// simplified union outline; plain rects use their four corners. The order
// matches what the page stores when a room is converted to a polygon on edit.
export function getOutlinePoints(room) {
  if (Array.isArray(room.polyPts) && room.polyPts.length >= 3) {
    return room.polyPts.map((p) => ({ col: p.col, row: p.row }));
  }
  if (Array.isArray(room.parts) && room.parts.length) {
    const loop = unionOuterLoop(room.parts);
    if (loop.length >= 3) return loop;
  }
  return [
    { col: room.col, row: room.row },
    { col: room.col + room.w, row: room.row },
    { col: room.col + room.w, row: room.row + room.h },
    { col: room.col, row: room.row + room.h },
  ];
}