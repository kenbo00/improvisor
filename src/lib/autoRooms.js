// Auto Rooms: a best-effort first pass at the rooms of a floor plan, read from
// the plan underlay inside the floor's boundary. The person cleans it up after.
//
// How it reads the plan:
//   1. Render the underlay inside the boundary to a grey raster aligned with the
//      drawing grid (a whole number of pixels per step).
//   2. Dark pixels are ink. Small ink specks (text, symbols) are ignored, so the
//      ink left is walls, fixtures and lines.
//   3. Open floor far enough from any ink is a room's "core". Doorways are too
//      narrow to hold a core, so each room gets its own.
//   4. Each core grows back out through the open floor to the walls; the
//      raster is then reduced to grid steps and every step inside the boundary
//      goes to the nearest room, so rooms meet at wall centres and fill it.
//   5. Specks of rooms too small to be rooms join their neighbours, and each
//      room's outline is traced as a grid-aligned polygon.
//
// detectRooms() is plain array work (testable in Node); autoRoomsFromUnderlay()
// does the browser parts (image, canvas, PDF text for room names).

const CORE_FT = 1.6;        // open floor this far from ink is a room core (doorways up to ~3.2 ft split)
const WALL_CORE_FT = 0.9;   // (wall mode) doors are already closed, so small rooms (baths, closets) need only ~2 ft of clear floor
const THIN_FT = 0.3;        // open strips narrower than ~0.6 ft (between a wall and the boundary line) don't carry a room along them
const BIG_CORE_FT = 3.2;    // a second, coarser look splits big rooms joined by wider openings (≤ ~6.4 ft)
const DOOR_GAP_FT = 4;     // (line mode) a gap this wide or less in a straight line is a doorway
const WALL_DOOR_GAP_FT = 6; // (wall mode) openings up to this wide in a wall are closed: doors, double doors
const OPEN_WALL_GAP_FT = 12; // (wall mode) and up to this wide between two wall stubs in line: an open wall, where two rooms meet
const OUTSIDE_GAP_FT = 9;    // (boundary) and up to this wide between two walls in line: a big window, a slider
const OPEN_ROOM_MAX_SQFT = 450; // (wall mode, click) walled-in floor up to this big is one room
const OPEN_WALL_STUB_FT = 1.5; // each side of an open wall is a wall at least this long
const WALL_MIN_IN = 3;      // a wall drawn on a print is 3"–11.5" thick (door leaves are ~1¾"): two or three parallel lines,
const WALL_MAX_IN = 11.5;   //   or one solid band. Fixtures, text, door leaves and swings aren't.
const WALL_GAP_IN = 7.5;    //   its lines are at most this far apart,
const WALL_RUN_FT = 1;      // and it runs straight for at least this long
const STRAIGHT_FT = 1.2;    // ink counts as wall only along straight runs at least this long (door swings don't)
const SPECK_FT = 1.6;       // ink blobs smaller than this both ways are text/symbols
const MIN_ROOM_SQFT = 16;   // smaller areas join a neighbour
const CLOSET_MAX_SQFT = 35; // a closet-sized space opening into a dragged box's room through a door joins it

// ── Raster helpers ──────────────────────────────────────────────────────────

/** Otsu threshold over the grey values where mask is set. */
export /**
 * A faint print (light grey lines on white, a washed-out scan or export):
 * stretch the greys so its darkest lines come out black and the paper white,
 * the way a crisp print looks. A print that already has black lines is left
 * as it is.
 */
function stretchInk(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  // The paper: the most common light shade. The ink: the darkest 0.2%.
  let paper = 255, best = 0;
  for (let v = 128; v < 256; v++) if (hist[v] > best) { best = hist[v]; paper = v; }
  let acc = 0, lo = 0;
  const cut = gray.length * 0.002;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= cut) { lo = v; break; } }
  if (lo <= 40 || paper - lo < 20) return gray;
  const span = paper - lo;
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.max(0, Math.min(255, Math.round(((v - lo) / span) * 255)));
  for (let i = 0; i < gray.length; i++) gray[i] = lut[gray[i]];
  return gray;
}

// Otsu's method: the gray level that best splits ink from paper (inside
// mask, if given), by maximising the spread between the two groups.
function otsu(gray, mask) {
  const hist = new Float64Array(256);
  let n = 0;
  for (let i = 0; i < gray.length; i++) if (!mask || mask[i]) { hist[gray[i]]++; n++; }
  if (!n) return 128;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

/** Clear ink components (8-connected) whose bounding box is under maxPx both ways. */
function dropSpecks(ink, w, h, maxPx) {
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const comp = [];
  for (let s = 0; s < w * h; s++) {
    if (!ink[s] || seen[s]) continue;
    let top = 0, minX = w, maxX = 0, minY = h, maxY = 0, big = false;
    comp.length = 0;
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const p = stack[--top]; comp.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (maxX - minX >= maxPx || maxY - minY >= maxPx) big = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (ink[q] && !seen[q]) { seen[q] = 1; stack[top++] = q; }
      }
    }
    if (!big) for (const p of comp) ink[p] = 0;
  }
}

/**
 * Keep only ink that lies on a straight run (across, down or either diagonal)
 * of at least minPx. Door swings, text and symbols are curved or short; walls,
 * door leaves and fixtures are straight.
 */
function keepStraight(ink, w, h, minPx) {
  const keep = new Uint8Array(w * h);
  const minDiag = Math.max(2, Math.round(minPx / Math.SQRT2));
  // Walk every line in direction (dx,dy) starting from the given start cells.
  const scan = (starts, dx, dy, need) => {
    for (const [sx, sy] of starts) {
      let x = sx, y = sy, runStart = -1, i = 0;
      const line = [];
      while (x >= 0 && y >= 0 && x < w && y < h) { line.push(y * w + x); x += dx; y += dy; }
      for (i = 0; i <= line.length; i++) {
        const on = i < line.length && ink[line[i]];
        if (on && runStart < 0) runStart = i;
        if (!on && runStart >= 0) {
          if (i - runStart >= need) for (let j = runStart; j < i; j++) keep[line[j]] = 1;
          runStart = -1;
        }
      }
    }
  };
  const rowsStart = [], colsStart = [], diagStart = [], antiStart = [];
  for (let y = 0; y < h; y++) rowsStart.push([0, y]);
  for (let x = 0; x < w; x++) colsStart.push([x, 0]);
  for (let x = 0; x < w; x++) { diagStart.push([x, 0]); antiStart.push([x, 0]); }
  for (let y = 1; y < h; y++) { diagStart.push([0, y]); antiStart.push([w - 1, y]); }
  scan(rowsStart, 1, 0, minPx);
  scan(colsStart, 0, 1, minPx);
  scan(diagStart, 1, 1, minDiag);
  scan(antiStart, -1, 1, minDiag);
  for (let i = 0; i < ink.length; i++) ink[i] = keep[i];
}

/**
 * Close doorways: where two runs of ink along the same row (or column), each
 * at least minPx long, are separated by a gap up to maxGap, fill the gap. A
 * doorway is a gap in a straight wall, so this puts the room split exactly on
 * the wall line, wherever the door swings.
 */
function closeDoorways(ink, w, h, minPx, maxGap, sideMin = minPx, minDoor = 0) {
  const fill = [], small = new Set();
  // One sweep along rows (or columns via `at`): mark the gap between two long
  // enough runs of ink as a doorway to fill.
  const pass = (lines, len, at) => {
    for (let a = 0; a < lines; a++) {
      let prevEnd = -1, prevLen = 0, runStart = -1;
      for (let i = 0; i <= len; i++) {
        const on = i < len && ink[at(a, i)];
        if (on && runStart < 0) runStart = i;
        if (!on && runStart >= 0) {
          const runLen = i - runStart;
          // One side runs along this line (a wall in this direction); the
          // other may be shorter: a return, or a wall crossing at a corner.
          if (prevEnd >= 0 && Math.max(runLen, prevLen) >= minPx && Math.min(runLen, prevLen) >= sideMin && runStart - prevEnd <= maxGap) {
            for (let j = prevEnd; j < runStart; j++) { fill.push(at(a, j)); if (runStart - prevEnd < minDoor) small.add(at(a, j)); }
          }
          if (runLen >= sideMin) { prevEnd = i; prevLen = runLen; }
          runStart = -1;
        }
      }
    }
  };
  pass(h, w, (y, x) => y * w + x);
  pass(w, h, (x, y) => y * w + x);
  // Breaks narrower than minDoor (a line cut by a label) are closed but
  // aren't doorways.
  const doors = fill.filter((i) => !ink[i] && !small.has(i));
  for (const i of fill) ink[i] = 1;
  return doors; // the doorway pixels it closed
}

/**
 * Walls only. A wall on a construction print is a band 3"–11.5" thick: two
 * (or three) parallel lines no more than 7.5" apart, or one solid line that thick, running straight for
 * at least WALL_RUN_FT. Scanning down each column finds horizontal walls (and
 * across each row, vertical ones); fixtures, cabinets, text, door swings and
 * door leaves don't make such bands and drop out.
 */
function wallBands(ink, w, h, pxPerFt) {
  const tMin = Math.max(2, Math.round((WALL_MIN_IN / 12) * pxPerFt));
  const tMax = Math.max(tMin + 1, Math.round((WALL_MAX_IN / 12) * pxPerFt));
  const runMin = Math.max(4, Math.round(WALL_RUN_FT * pxPerFt));
  const gapMax = Math.max(2, Math.round((WALL_GAP_IN / 12) * pxPerFt));
  const out = new Uint8Array(w * h);
  // lines: number of scan lines; len: their length; at(line, i) -> pixel index.
  // Bands are found across the scan direction, then kept where they run along
  // the other direction for runMin.
  const bands = (lines, len, at) => {
    const cand = new Uint8Array(w * h);
    for (let a = 0; a < lines; a++) {
      const runs = [];
      let st = -1;
      for (let i = 0; i <= len; i++) {
        const on = i < len && ink[at(a, i)];
        if (on && st < 0) st = i;
        if (!on && st >= 0) { runs.push([st, i]); st = -1; }
      }
      for (let r = 0; r < runs.length;) {
        // The lines of one wall: each within gapMax of the last, the whole
        // band no thicker than tMax. A vanity or tub edge ~10" off the wall
        // stays out; a cabinet edge right against it just merges in.
        let e = r;
        while (e + 1 < runs.length && runs[e + 1][0] - runs[e][1] <= gapMax && runs[e + 1][1] - runs[r][0] <= tMax) e++;
        const extent = runs[e][1] - runs[r][0];
        if (extent >= tMin && extent <= tMax && (e > r || runs[r][1] - runs[r][0] >= tMin)) {
          for (let i = runs[r][0]; i < runs[e][1]; i++) cand[at(a, i)] = 1;
        }
        r = e + 1;
      }
    }
    return cand;
  };
  // Keep only the candidate fills that form long enough runs themselves.
  const keepRuns = (cand, lines, len, at) => {
    for (let a = 0; a < lines; a++) {
      let st = -1;
      for (let i = 0; i <= len; i++) {
        const on = i < len && cand[at(a, i)];
        if (on && st < 0) st = i;
        if (!on && st >= 0) { if (i - st >= runMin) for (let j = st; j < i; j++) out[at(a, j)] = 1; st = -1; }
      }
    }
  };
  // Horizontal walls: bands down each column, kept along rows.
  keepRuns(bands(w, h, (x, y) => y * w + x), h, w, (y, x) => y * w + x);
  // Vertical walls: bands across each row, kept along columns.
  keepRuns(bands(h, w, (y, x) => y * w + x), w, h, (x, y) => y * w + x);
  return out;
}

/**
 * Watershed growth: seeds (labels) spread into open pixels, deepest first
 * (largest distance from ink), so neighbouring rooms meet at the narrow
 * places between them: doorways and openings.
 */
function watershed(labels, open, dist, w, h) {
  let maxD = 0;
  for (let i = 0; i < dist.length; i++) if (open[i] && dist[i] > maxD && dist[i] < (1 << 27)) maxD = dist[i];
  const buckets = Array.from({ length: maxD + 1 }, () => []);
  const queued = new Uint8Array(w * h);
  let cur = -1;
  // Queue a pixel in the bucket for its distance from the walls (once only).
  const push = (q) => {
    if (queued[q]) return;
    queued[q] = 1;
    const d = Math.min(maxD, dist[q]);
    buckets[d].push(q);
    if (d > cur) cur = d;
  };
  // 4-neighbours of a pixel index (-1 off the left/right edge).
  const nbs = (p) => { const x = p % w; return [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]; };
  // Pixel index inside the image.
  const ok = (q) => q >= 0 && q < w * h;
  for (let i = 0; i < labels.length; i++) if (labels[i]) for (const q of nbs(i)) if (ok(q) && open[q] && !labels[q]) push(q);
  while (cur >= 0) {
    const b = buckets[cur];
    if (!b.length) { cur--; continue; }
    const p = b.pop();
    if (labels[p]) continue;
    let L = 0;
    for (const q of nbs(p)) if (ok(q) && labels[q]) { L = labels[q]; break; }
    if (!L) continue;
    labels[p] = L;
    for (const q of nbs(p)) if (ok(q) && open[q] && !labels[q]) push(q);
  }
}

/** Chamfer (3-4) distance from every free pixel to the nearest blocked one. */
function distance(blocked, w, h) {
  const BIG = 1 << 28;
  const d = new Int32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = blocked[i] ? 0 : BIG;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; let v = d[i]; if (!v) continue;
    if (x > 0) v = Math.min(v, d[i - 1] + 3); else v = Math.min(v, 3);
    if (y > 0) {
      v = Math.min(v, d[i - w] + 3);
      v = Math.min(v, x > 0 ? d[i - w - 1] + 4 : 4, x < w - 1 ? d[i - w + 1] + 4 : 4);
    } else v = Math.min(v, 3);
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x; let v = d[i]; if (!v) continue;
    if (x < w - 1) v = Math.min(v, d[i + 1] + 3); else v = Math.min(v, 3);
    if (y < h - 1) {
      v = Math.min(v, d[i + w] + 3);
      v = Math.min(v, x < w - 1 ? d[i + w + 1] + 4 : 4, x > 0 ? d[i + w - 1] + 4 : 4);
    } else v = Math.min(v, 3);
    d[i] = v;
  }
  return d;
}

/** 4-connected labelling of cells where ok[i]; returns { labels, count }. */
function label4(ok, w, h) {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  let count = 0;
  for (let s = 0; s < w * h; s++) {
    if (!ok[s] || labels[s]) continue;
    count++; let top = 0; stack[top++] = s; labels[s] = count;
    while (top) {
      const p = stack[--top], x = p % w;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const q of nb) if (q >= 0 && q < w * h && ok[q] && !labels[q]) { labels[q] = count; stack[top++] = q; }
    }
  }
  return { labels, count };
}

/** Multi-source BFS: spread non-zero labels into cells where open[i] (4-connected), at most maxSteps out. */
function spread(labels, open, w, h, maxSteps = Infinity) {
  const q = new Int32Array(w * h);
  let head = 0, tail = 0;
  const depth = maxSteps === Infinity ? null : new Int32Array(w * h);
  for (let i = 0; i < labels.length; i++) if (labels[i]) q[tail++] = i;
  while (head < tail) {
    const p = q[head++], x = p % w, L = labels[p];
    if (depth && depth[p] >= maxSteps) continue;
    const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
    for (const n of nb) if (n >= 0 && n < w * h && open[n] && !labels[n]) { labels[n] = L; if (depth) depth[n] = depth[p] + 1; q[tail++] = n; }
  }
}

// ── Outline tracing ─────────────────────────────────────────────────────────

/** Outline of the cells where inSet(x,y), as one polygon of cell-corner points. */
export function traceCells(cells, w) {
  // Directed edges with the room on the right (screen coords, y down).
  const out = new Map();
  // Map key for a cell corner.
  const key = (x, y) => `${x},${y}`;
  // Record a directed outline edge starting at (x1, y1).
  const add = (x1, y1, x2, y2) => {
    const k = key(x1, y1);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push([x2, y2]);
  };
  for (const i of cells.set) {
    const x = i % w, y = (i / w) | 0;
    if (!cells.set.has(i - w) || y === 0) add(x, y, x + 1, y);           // top, going right
    if (!cells.set.has(i + 1) || x === w - 1) add(x + 1, y, x + 1, y + 1); // right, going down
    if (!cells.set.has(i + w)) add(x + 1, y + 1, x, y + 1);              // bottom, going left
    if (!cells.set.has(i - 1) || x === 0) add(x, y + 1, x, y);           // left, going up
  }
  const loops = [];
  for (const [startKey, list] of out) {
    while (list.length) {
      const [sx, sy] = startKey.split(',').map(Number);
      const loop = [[sx, sy]];
      let [cx, cy] = list.pop();
      let [px, py] = [sx, sy];
      let guard = 0;
      while ((cx !== sx || cy !== sy) && guard++ < 1e6) {
        loop.push([cx, cy]);
        const cand = out.get(key(cx, cy));
        if (!cand || !cand.length) break;
        // At a pinch (two ways on), take the right turn so loops stay simple.
        const dx = cx - px, dy = cy - py;
        let pick = 0;
        if (cand.length > 1) {
          const right = [-dy, dx];
          const idx = cand.findIndex(([nx, ny]) => nx - cx === right[0] && ny - cy === right[1]);
          if (idx >= 0) pick = idx;
        }
        const [nx, ny] = cand.splice(pick, 1)[0];
        px = cx; py = cy; cx = nx; cy = ny;
      }
      loops.push(loop);
    }
  }
  // Signed area of a loop (shoelace); the biggest loop is the outline.
  const area = (pts) => pts.reduce((s, [x, y], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return s + x * y2 - x2 * y; }, 0) / 2;
  loops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  const best = loops[0] || [];
  // Drop points in the middle of straight runs.
  const n = best.length;
  return best.filter((p, i) => {
    const a = best[(i - 1 + n) % n], b = best[(i + 1) % n];
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) !== 0;
  });
}

/**
 * Straighten small steps in an outline (grid points): a jog no deeper than
 * maxDepth between two parallel edges, where the shorter of them is no longer
 * than maxRun (a doorway), is taken out by moving the shorter edge onto the
 * longer one's line. At an inside door the wall line then runs straight on.
 * outside(x, y), when given, says a grid point is outside the floor's
 * boundary: a jog is kept when taking it out would push the room out there
 * (a bay window is part of the room, not a step to square off).
 */
export function straightenJogs(pts, maxDepth, maxRun, outside = null) {
  let p = pts.map(([x, y]) => [x, y]);
  // Drop repeated points and points in the middle of straight runs.
  const clean = (q) => {
    let r = q.filter((pt, i) => { const nx = q[(i + 1) % q.length]; return pt[0] !== nx[0] || pt[1] !== nx[1]; });
    let changed = true;
    while (changed && r.length > 3) {
      changed = false;
      for (let i = 0; i < r.length; i++) {
        const a = r[(i - 1 + r.length) % r.length], b = r[i], c = r[(i + 1) % r.length];
        if ((a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1]) || (a[0] === c[0] && a[1] === c[1])) {
          r.splice(i, 1); changed = true; break;
        }
      }
    }
    return r;
  };
  // Length of an axis-aligned edge.
  const len = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  for (let guard = 0; guard < 200; guard++) {
    p = clean(p);
    const n = p.length;
    if (n < 5) break;
    let done = true;
    for (let i = 0; i < n; i++) {
      const p0 = p[(i - 1 + n) % n], p1 = p[i], p2 = p[(i + 1) % n], p3 = p[(i + 2) % n];
      const jog = len(p1, p2);
      if (jog === 0 || jog > maxDepth) continue;
      const e0 = len(p0, p1), e2 = len(p2, p3);
      const parallel = (p0[0] === p1[0]) === (p2[0] === p3[0]);
      if (!parallel) continue;
      // Same direction on both sides of the jog (a step), so the edges line up.
      const d0 = [Math.sign(p1[0] - p0[0]), Math.sign(p1[1] - p0[1])], d2 = [Math.sign(p3[0] - p2[0]), Math.sign(p3[1] - p2[1])];
      if (d0[0] !== d2[0] || d0[1] !== d2[1]) continue;
      const dx = p1[0] - p2[0], dy = p1[1] - p2[1];
      // The strip a move adds or takes away lies between the edge and its new
      // line; a strip outside the boundary means the room would grow out there.
      const outward = (a, b, sx, sy) => outside && outside((a[0] + b[0]) / 2 + sx / 2, (a[1] + b[1]) / 2 + sy / 2);
      if (e2 <= e0 && e2 <= maxRun) {
        if (outward(p2, p3, dx, dy)) continue;
        // Move p2→p3 onto p0→p1's line.
        p[(i + 1) % n] = [p2[0] + dx, p2[1] + dy];
        p[(i + 2) % n] = [p3[0] + dx, p3[1] + dy];
      } else if (e0 < e2 && e0 <= maxRun) {
        if (outward(p0, p1, -dx, -dy)) continue;
        p[(i - 1 + n) % n] = [p0[0] - dx, p0[1] - dy];
        p[i] = [p1[0] - dx, p1[1] - dy];
      } else continue;
      done = false;
      break;
    }
    if (done) break;
  }
  p = clean(p);
  return p.length >= 4 ? p : pts;
}

// ── Detection ───────────────────────────────────────────────────────────────

/**
 * gray: Uint8Array w×h (0 black … 255 white); inside: Uint8Array w×h (1 in the
 * boundary); excluded: Uint8Array w×h (1 where a room already exists) or null.
 * k: pixels per grid step; stepFt: feet per grid step.
 * Returns { rooms: [{ id, cells: [[cx,cy]...] , outline: [[cx,cy]...] }], cw, ch, labelAt(px,py) }
 * with outline points in grid steps from the raster's top-left corner.
 */
export function detectRooms({ gray, inside, excluded, w, h, k, stepFt, box = null, style = null, styleOnly = false }) {
  const pxPerFt = k / stepFt;
  const N = w * h;
  const mask = new Uint8Array(N);
  for (let i = 0; i < N; i++) mask[i] = inside[i] && !(excluded && excluded[i]) ? 1 : 0;
  // The ink threshold comes from the whole area, rooms already drawn
  // included, so it's the same for every room of the plan.
  const thr = Math.min(215, Math.max(100, otsu(gray, inside)));
  const ink = new Uint8Array(N);
  for (let i = 0; i < N; i++) ink[i] = mask[i] && gray[i] < thr ? 1 : 0;
  // Walls only, where the plan draws walls as walls (construction prints).
  // A sketch drawn in single lines has none; read its straight lines instead.
  const walls = wallBands(ink, w, h, pxPerFt);
  dropSpecks(ink, w, h, Math.round(SPECK_FT * pxPerFt));
  keepStraight(ink, w, h, Math.max(4, Math.round(STRAIGHT_FT * pxPerFt)));
  let wallPx = 0, lineInk = 0;
  for (let i = 0; i < N; i++) { wallPx += walls[i]; lineInk += ink[i]; }
  let wallMode = wallPx > 0.25 * lineInk, thinWalls = false;
  // Walls drawn thick only round the outside, every inside wall a single
  // thin line (how load-calculation programs draw a plan): the inside walls
  // are the straight lines, with the outside walls kept as they are. Judged
  // on the whole area, rooms already drawn included (they'd hide the pattern).
  const styleOf = (m, wl, ln) => {
    let wp = 0, li = 0;
    for (let i = 0; i < N; i++) { wp += wl[i]; li += ln[i]; }
    if (!(wp > 0.25 * li)) return false;
    const out = new Uint8Array(N);
    for (let i = 0; i < N; i++) out[i] = m[i] ? 0 : 1;
    const dOut = distance(out, w, h), near = Math.round(1.5 * pxPerFt) * 3;
    let inner = 0;
    for (let i = 0; i < N; i++) if (wl[i] && dOut[i] > near) inner++;
    return inner < 0.03 * wp;
  };
  // The plan's style, judged on the whole boundary (passed in when a single
  // room is read from a box or a click, whose small area can't show it).
  if (style != null) thinWalls = !!style;
  else {
    // Judged a foot past the area too: a boundary drawn on the walls' inside
    // face leaves the outside walls just beyond it.
    const inv = new Uint8Array(N);
    for (let i = 0; i < N; i++) inv[i] = inside[i] ? 1 : 0;
    const dTo = distance(inv, w, h); // outside: distance to the area
    const reach = Math.round(1 * pxPerFt) * 3;
    const wide = new Uint8Array(N);
    for (let i = 0; i < N; i++) wide[i] = inside[i] || dTo[i] <= reach ? 1 : 0;
    const inkF = new Uint8Array(N);
    for (let i = 0; i < N; i++) inkF[i] = wide[i] && gray[i] < thr ? 1 : 0;
    const wallsF = wallBands(inkF, w, h, pxPerFt);
    dropSpecks(inkF, w, h, Math.round(SPECK_FT * pxPerFt));
    keepStraight(inkF, w, h, Math.max(4, Math.round(STRAIGHT_FT * pxPerFt)));
    thinWalls = styleOf(wide, wallsF, inkF);
  }
  if (styleOnly) return { thinWalls, thr };
  if (thinWalls) {
    wallMode = false;
    for (let i = 0; i < N; i++) if (walls[i]) ink[i] = 1;
  }
  let doorPx = [];
  if (wallMode) {
    ink.set(walls);
    // Only walls are left, so any wall piece counts as a door's side: a short
    // return beside a door, or the wall it meets at a corner.
    doorPx = closeDoorways(ink, w, h, Math.max(4, Math.round(WALL_RUN_FT * pxPerFt)), Math.round(WALL_DOOR_GAP_FT * pxPerFt), Math.max(2, Math.round(0.2 * pxPerFt)));
    // Open walls: two wall stubs in line across a wider opening (a kitchen
    // open to its dining room) split the rooms on that line, as load
    // programs count them; Combine joins them where they're one room.
    closeDoorways(ink, w, h, Math.round(OPEN_WALL_STUB_FT * pxPerFt), Math.round(OPEN_WALL_GAP_FT * pxPerFt));
  } else {
    doorPx = closeDoorways(ink, w, h, Math.max(4, Math.round(STRAIGHT_FT * pxPerFt)), Math.round(DOOR_GAP_FT * pxPerFt), undefined, thinWalls ? Math.round(1.5 * pxPerFt) : 0);
  }

  const blocked = new Uint8Array(N);
  for (let i = 0; i < N; i++) blocked[i] = !mask[i] || ink[i] ? 1 : 0;
  const dist = distance(blocked, w, h);
  // Room seeds. Small cores find every room with a doorway; within one small
  // core, big cores split rooms that only share a wide opening.
  const small = new Uint8Array(N), big = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    small[i] = dist[i] > 3 * (wallMode || thinWalls ? WALL_CORE_FT : CORE_FT) * pxPerFt ? 1 : 0;
    big[i] = dist[i] > 3 * BIG_CORE_FT * pxPerFt ? 1 : 0;
  }
  const S = label4(small, w, h), B = label4(big, w, h);
  const hasBig = new Uint8Array(S.count + 1);
  for (let i = 0; i < N; i++) if (B.labels[i]) hasBig[S.labels[i]] = 1;
  const labels = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const s = S.labels[i]; if (!s) continue;
    labels[i] = hasBig[s] ? (B.labels[i] ? S.count + B.labels[i] : 0) : s;
  }
  const free = new Uint8Array(N);
  for (let i = 0; i < N; i++) free[i] = !blocked[i] && dist[i] > 3 * THIN_FT * pxPerFt ? 1 : 0;
  watershed(labels, free, dist, w, h);
  spread(labels, free, w, h);
  // The floor right along a wall belongs to the room beside it (only a short
  // way, so a strip between a wall and the boundary can't carry a room off).
  const nearWall = new Uint8Array(N);
  for (let i = 0; i < N; i++) nearWall[i] = blocked[i] ? 0 : 1;
  spread(labels, nearWall, w, h, Math.ceil(3 * THIN_FT * pxPerFt / 3) + 1);
  // Open areas too small to hold a core still get a label of their own, so a
  // sliver of the next room past a wall is never handed to this one.
  {
    let next = 0;
    for (let i = 0; i < N; i++) if (labels[i] > next) next = labels[i];
    const stack = [];
    for (let s0 = 0; s0 < N; s0++) {
      if (!free[s0] || labels[s0]) continue;
      next++; labels[s0] = next; stack.length = 0; stack.push(s0);
      while (stack.length) {
        const p = stack.pop(), x = p % w;
        for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
          if (q >= 0 && q < N && free[q] && !labels[q]) { labels[q] = next; stack.push(q); }
        }
      }
    }
  }

  // Which spaces open into each other through a doorway (a closet into its
  // bedroom): look out from each closed doorway to the spaces on either side.
  const doorPairs = new Set();
  {
    const reach = Math.max(3, Math.round(0.9 * pxPerFt));
    for (let n = 0; n < doorPx.length; n += 3) {
      const p = doorPx[n], x0 = p % w, y0 = (p / w) | 0;
      const found = [];
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (let r = 1; r <= reach; r++) {
          const x = x0 + dx * r, y = y0 + dy * r;
          if (x < 0 || y < 0 || x >= w || y >= h) break;
          const lab = labels[y * w + x];
          if (lab) { found.push(lab); break; }
        }
      }
      for (let i = 0; i < found.length; i++) for (let j = i + 1; j < found.length; j++) {
        if (found[i] !== found[j]) { doorPairs.add(`${found[i]}|${found[j]}`); doorPairs.add(`${found[j]}|${found[i]}`); }
      }
    }
  }

  // Reduce to grid steps: majority label of each step's pixels.
  const cw = Math.floor(w / k), ch = Math.floor(h / k);
  const cl = new Int32Array(cw * ch);
  const cellOpen = new Uint8Array(cw * ch);
  // Steps that are mostly wall (or a line read as one).
  const cellWall = new Uint8Array(cw * ch);
  const tally = new Map();
  for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
    const ci = cy * cw + cx;
    const centre = (cy * k + (k >> 1)) * w + cx * k + (k >> 1);
    cellOpen[ci] = mask[centre];
    if (!cellOpen[ci]) continue;
    tally.clear();
    let inkN = 0;
    for (let y = cy * k; y < cy * k + k; y++) for (let x = cx * k; x < cx * k + k; x++) {
      const L = labels[y * w + x]; if (L) tally.set(L, (tally.get(L) || 0) + 1);
      inkN += ink[y * w + x];
    }
    // (A 4" wall can straddle two steps: a third of a step is enough.)
    cellWall[ci] = inkN * 3 >= k * k ? 1 : 0;
    let best = 0, bestN = 0;
    for (const [L, c] of tally) if (c > bestN) { best = L; bestN = c; }
    cl[ci] = best;
  }
  // Floor first, then walls: an empty step by a wall takes the room on
  // its own side, not whichever room spread round through the wall.
  const cellFloor = new Uint8Array(cw * ch);
  for (let i = 0; i < cellFloor.length; i++) cellFloor[i] = cellOpen[i] && !cellWall[i] ? 1 : 0;
  spread(cl, cellFloor, cw, ch);
  spread(cl, cellOpen, cw, ch);

  // Wall mode: doors and open walls are closed, so the floor reached from a
  // point without crossing a wall is one room, whatever an island or a table
  // does to the split. (Not when it runs on into a big open plan.)
  // Returns { labels, cells } or null.
  const walledFloor = (px0, py0) => {
    if (!wallMode) return null;
    const sx = Math.round(px0), sy = Math.round(py0);
    if (!(sx >= 0 && sy >= 0 && sx < w && sy < h)) return null;
    const R = Math.round(1.25 * pxPerFt);
    let s0 = -1, best = Infinity;
    for (let y = Math.max(0, sy - R); y <= Math.min(h - 1, sy + R); y++) for (let x = Math.max(0, sx - R); x <= Math.min(w - 1, sx + R); x++) {
      const d = (x - sx) ** 2 + (y - sy) ** 2;
      if (free[y * w + x] && d < best) { best = d; s0 = y * w + x; }
    }
    if (s0 < 0) return null;
    const seen = new Uint8Array(N), st = [s0];
    seen[s0] = 1;
    let n = 0;
    const limit = Math.round(OPEN_ROOM_MAX_SQFT * pxPerFt * pxPerFt);
    while (st.length && n <= limit) {
      const p = st.pop(); n++;
      const x = p % w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) {
        if (q >= 0 && q < N && free[q] && !seen[q]) { seen[q] = 1; st.push(q); }
      }
    }
    if (n > limit) return null;
    // Steps with any of that floor in them; the room keeps to these, so a
    // sliver beyond a counter line that took a piece's label stays out.
    const cells = new Uint8Array(cw * ch);
    for (let y = 0; y < ch * k; y++) for (let x = 0; x < cw * k; x++) if (seen[y * w + x]) cells[((y / k) | 0) * cw + ((x / k) | 0)] = 1;
    const labels = new Set();
    for (let ci = 0; ci < cells.length; ci++) if (cells[ci] && cl[ci]) labels.add(cl[ci]);
    return { labels, cells };
  };

  if (box?.click) {
    const cellTaken = new Uint8Array(cw * ch);
    if (excluded) for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
      cellTaken[cy * cw + cx] = excluded[(cy * k + (k >> 1)) * w + cx * k + (k >> 1)];
    }
    const join = walledFloor(box.px, box.py);
    return { ...pickClickRoom({ cl, cellOpen, cellTaken, cw, ch, k, box, stepFt, join }), thr, thinWalls };
  }
  if (box) {
    // Steps covered by rooms already drawn, so a space beside one isn't
    // mistaken for a space enclosed by this room.
    const cellTaken = new Uint8Array(cw * ch);
    if (excluded) for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
      cellTaken[cy * cw + cx] = excluded[(cy * k + (k >> 1)) * w + cx * k + (k >> 1)];
    }
    const join = box.cellIn ? null : walledFloor(box.px, box.py);
    return { ...pickBoxRoom({ cl, cellOpen, cellTaken, doorPairs, cw, ch, k, box, stepFt, thinWalls, join }), thr, thinWalls };
  }

  // Smooth ragged edges: a step takes the label most of its 3×3 neighbours have.
  for (let pass = 0; pass < 2; pass++) {
    const next = cl.slice();
    for (let cy = 1; cy < ch - 1; cy++) for (let cx = 1; cx < cw - 1; cx++) {
      const ci = cy * cw + cx; if (!cellOpen[ci] || !cl[ci]) continue;
      tally.clear();
      // Floor goes by the floor around it, not by the wall beside it (whose
      // steps carry whichever room reached them first): a narrow nook past a
      // wall isn't pulled over to the room on the far side.
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const q = ci + dy * cw + dx;
        if (!cellWall[ci] && cellWall[q]) continue;
        const L = cl[q]; if (L) tally.set(L, (tally.get(L) || 0) + 1);
      }
      for (const [L, c] of tally) if (c >= 6 && L !== cl[ci]) next[ci] = L;
    }
    cl.set(next);
  }

  // Each label keeps only its largest piece; too-small rooms and stray pieces
  // join their neighbours. Two rounds settle it.
  const minCells = Math.max(1, Math.round(MIN_ROOM_SQFT / (stepFt * stepFt)));
  for (let round = 0; round < 3; round++) {
    const pieces = new Map(); // label -> [{cells}]
    const seen = new Uint8Array(cw * ch);
    const stack = [];
    for (let s = 0; s < cw * ch; s++) {
      const L = cl[s]; if (!L || seen[s]) continue;
      const cells = []; stack.length = 0; stack.push(s); seen[s] = 1;
      while (stack.length) {
        const p = stack.pop(); cells.push(p); const x = p % cw;
        for (const q of [x > 0 ? p - 1 : -1, x < cw - 1 ? p + 1 : -1, p - cw, p + cw]) {
          if (q >= 0 && q < cw * ch && cl[q] === L && !seen[q]) { seen[q] = 1; stack.push(q); }
        }
      }
      if (!pieces.has(L)) pieces.set(L, []);
      pieces.get(L).push(cells);
    }
    // A piece walled in on every side (a vanity nook behind a wall, say) is
    // never handed to a neighbour: that would carry the room across the
    // wall. It stays a space of its own. Only pieces that open onto a
    // neighbour's floor (no wall between) join it.
    // (Open along at least a foot: one step's touch at a wall's end is a
    // corner of the wall, not floor.)
    const opensOut = (cells, L) => {
      let touch = 0;
      for (const p of cells) {
        if (cellWall[p]) continue;
        const x = p % cw;
        for (const q of [x > 0 ? p - 1 : -1, x < cw - 1 ? p + 1 : -1, p - cw, p + cw]) {
          if (q >= 0 && q < cw * ch && cl[q] && cl[q] !== L && !cellWall[q] && ++touch >= 2) return true;
        }
      }
      return false;
    };
    let maxL = 0;
    for (let i = 0; i < cl.length; i++) if (cl[i] > maxL) maxL = cl[i];
    let changed = false;
    for (const [L, list] of pieces) {
      list.sort((a, b) => b.length - a.length);
      list.forEach((cells, i) => {
        if (!(i > 0 || cells.length < minCells)) return;
        if (!opensOut(cells, L)) {
          // A stray piece walled off from the rest of its room: a space of its own.
          if (i > 0) { maxL++; cells.forEach((p) => { cl[p] = maxL; }); changed = true; }
          return;
        }
        cells.forEach((p) => { cl[p] = 0; }); changed = true;
      });
    }
    if (!changed) break;
    spread(cl, cellFloor, cw, ch);
    spread(cl, cellOpen, cw, ch);
  }

  // A room's floor is one piece: floor of its label that's cut off from the
  // rest by a wall (a nook past the wall that got the label anyway) is let go.
  {
    const seenF = new Uint8Array(cl.length);
    const best = new Map(); // label -> biggest floor piece
    const pieceOf = [];
    for (let s0 = 0; s0 < cl.length; s0++) {
      if (seenF[s0] || !cl[s0] || cellWall[s0]) continue;
      const L = cl[s0], cells = [s0], st = [s0];
      seenF[s0] = 1;
      while (st.length) {
        const p = st.pop(), x = p % cw;
        for (const q of [x > 0 ? p - 1 : -1, x < cw - 1 ? p + 1 : -1, p - cw, p + cw]) {
          if (q >= 0 && q < cl.length && !seenF[q] && cl[q] === L && !cellWall[q]) { seenF[q] = 1; cells.push(q); st.push(q); }
        }
      }
      pieceOf.push({ L, cells });
      if (!best.has(L) || best.get(L).length < cells.length) best.set(L, cells);
    }
    for (const { L, cells } of pieceOf) if (best.get(L) !== cells) for (const p of cells) cl[p] = 0;
  }
  // Wall steps belong to the room whose floor they're next to. One that's
  // only next to other wall steps (a nook too narrow for its own floor, past
  // a wall) is left out, so no room reaches across a wall to it.
  {
    const keep = cl.slice();
    for (let i = 0; i < cl.length; i++) {
      if (!cellWall[i] || !cl[i]) continue;
      const x = i % cw, L = cl[i];
      const byFloor = [x > 0 ? i - 1 : -1, x < cw - 1 ? i + 1 : -1, i - cw, i + cw]
        .some((q) => q >= 0 && q < cl.length && cl[q] === L && !cellWall[q]);
      if (!byFloor) keep[i] = 0;
    }
    cl.set(keep);
  }
  // A room entirely inside another (no edge on anything else) merges into it.
  const ids = [...new Set(cl)].filter(Boolean);
  const rooms = [];
  for (const L of ids) {
    const set = new Set();
    for (let i = 0; i < cl.length; i++) if (cl[i] === L) set.add(i);
    const outline = traceCells({ set }, cw);
    if (outline.length >= 4) rooms.push({ id: L, cells: set, outline });
  }
  return {
    rooms, cw, ch, wallMode, thinWalls, thr,
    labelAt: (px, py) => {
      const cx = Math.floor(px / k), cy = Math.floor(py / k);
      return cx >= 0 && cy >= 0 && cx < cw && cy < ch ? cl[cy * cw + cx] : 0;
    },
  };
}

/**
 * One room from a box the person dragged: the area at the box's centre, plus
 * any area that sits wholly inside the box with it (a tub, a closet boxed in
 * with the room). Areas that run out past the box are the next rooms over and
 * stay out, so the room stops at the wall between them.
 */
function pickBoxRoom({ cl, cellOpen, cellTaken, doorPairs, cw, ch, k, box, stepFt, thinWalls = false, join = null }) {
  // Things that poke only slightly past the box (a tub at the box's edge)
  // still count as inside it.
  const tol = Math.max(1, Math.round(1 / stepFt));
  // A traced outline (Auto Outline) instead of a box: the steps inside it,
  // and those within tol of it.
  let near = null;
  if (box.cellIn) {
    near = box.cellIn.slice();
    for (let t = 0; t < tol; t++) {
      const next = near.slice();
      for (let i = 0; i < near.length; i++) if (near[i]) {
        const x = i % cw;
        for (const j of [x > 0 ? i - 1 : -1, x < cw - 1 ? i + 1 : -1, i - cw, i + cw]) if (j >= 0 && j < near.length) next[j] = 1;
      }
      near = next;
    }
  }
  const inBox = near
    ? (cx, cy) => !!near[cy * cw + cx]
    : (cx, cy) => cx >= box.cx0 - tol && cy >= box.cy0 - tol && cx < box.cx1 + tol && cy < box.cy1 + tol;
  let ccx = Math.floor(box.px / k), ccy = Math.floor(box.py / k);
  let L = ccx >= 0 && ccy >= 0 && ccx < cw && ccy < ch ? cl[ccy * cw + ccx] : 0;
  if (box.cellIn) {
    // The room is the space filling most of the outline.
    const count = new Map();
    for (let i = 0; i < cl.length; i++) if (box.cellIn[i] && cl[i]) count.set(cl[i], (count.get(cl[i]) || 0) + 1);
    L = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
    for (let i = 0; i < cl.length; i++) if (box.cellIn[i] && cl[i] === L) { ccx = i % cw; ccy = (i / cw) | 0; break; }
  }
  if (!L) {
    // Centre on a wall or fixture: nearest labelled step.
    let best = Infinity;
    for (let i = 0; i < cl.length; i++) if (cl[i]) {
      const d = (i % cw - ccx) ** 2 + (((i / cw) | 0) - ccy) ** 2;
      if (d < best) { best = d; L = cl[i]; }
    }
  }
  if (!L) return { rooms: [], cw, ch, labelAt: () => 0 };
  // Which labels reach outside the box (the person's box, not the margin)?
  const outside = new Set();
  for (let i = 0; i < cl.length; i++) {
    if (!cl[i] || cl[i] === L) continue;
    if (!inBox(i % cw, (i / cw) | 0)) outside.add(cl[i]);
  }
  // A space inside the box joins the room when the room is at least half of
  // what it borders (a tub, a closet in its corner). A stairway that also
  // runs along other rooms stays out, even when a loose box covers it.
  const withL = new Map(), total = new Map();
  for (let i = 0; i < cl.length; i++) {
    const a = cl[i]; if (!a || a === L) continue;
    const x = i % cw;
    for (const j of [x > 0 ? i - 1 : -1, x < cw - 1 ? i + 1 : -1, i - cw, i + cw]) {
      if (j < 0 || j >= cl.length) continue;
      const b = cl[j];
      if (cellTaken[j]) { total.set(a, (total.get(a) || 0) + 1); continue; }
      if (!b || b === a) continue;
      total.set(a, (total.get(a) || 0) + 1);
      if (b === L) withL.set(a, (withL.get(a) || 0) + 1);
    }
  }
  // ...or when it's closet-sized and opens into the room through a doorway
  // (a reach-in closet). A stairway behind a solid wall stays out.
  const size = new Map();
  for (let i = 0; i < cl.length; i++) if (cl[i]) size.set(cl[i], (size.get(cl[i]) || 0) + 1);
  const closetCells = Math.round(CLOSET_MAX_SQFT / (stepFt * stepFt));
  const notEnclosed = new Set(outside);
  for (const [a, n] of total) {
    if ((withL.get(a) || 0) >= 0.5 * n) continue;
    if ((size.get(a) || 0) <= closetCells && doorPairs?.has(`${a}|${L}`)) continue;
    notEnclosed.add(a);
  }
  const keep = new Uint8Array(cl.length);
  for (let i = 0; i < cl.length; i++) if (cl[i] === L || (cl[i] && !notEnclosed.has(cl[i]))) keep[i] = 1;
  // The walled-in floor under the box's centre is all one room (a dining
  // area cut up by its table and chairs).
  if (join && join.labels.has(L)) for (let i = 0; i < cl.length; i++) if (join.cells[i] && cl[i] && join.labels.has(cl[i])) keep[i] = 1;
  // The connected piece holding the centre.
  const seen = new Uint8Array(cl.length);
  let start = -1;
  for (let i = 0; i < cl.length; i++) if (cl[i] === L && keep[i]) { start = i; if ((i % cw) === ccx && ((i / cw) | 0) === ccy) break; }
  const set = new Set();
  const stack = [start]; seen[start] = 1;
  while (stack.length) {
    const p = stack.pop(); set.add(p); const x = p % cw;
    for (const q of [x > 0 ? p - 1 : -1, x < cw - 1 ? p + 1 : -1, p - cw, p + cw]) {
      if (q >= 0 && q < cl.length && keep[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
  }
  // Small bites out of the room's rectangle inside the box (a vanity or
  // counter whose lines read as walls) fill in, as long as they aren't a room
  // already drawn or part of a real space.
  {
    let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
    for (const i of set) { const x = i % cw, y = (i / cw) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const maxBite = Math.round(MIN_ROOM_SQFT / (stepFt * stepFt));
    const seenB = new Uint8Array(cl.length);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const s0 = y * cw + x;
      if (set.has(s0) || seenB[s0] || !cellOpen[s0] || !inBox(x, y)) continue;
      const bite = [], st = [s0]; seenB[s0] = 1;
      let ok = true, bigCells = 0;
      while (st.length) {
        const p = st.pop(); bite.push(p);
        if (cellTaken[p]) ok = false;
        const lab = cl[p];
        if (lab && lab !== L && (size.get(lab) || 0) > maxBite) bigCells++; // a real space's wall edge, or the space itself
        const px = p % cw, py = (p / cw) | 0;
        if (!inBox(px, py)) ok = false;
        for (const [qx, qy] of [[px - 1, py], [px + 1, py], [px, py - 1], [px, py + 1]]) {
          if (qx < x0 || qx > x1 || qy < y0 || qy > y1) continue;
          const q = qy * cw + qx;
          if (!set.has(q) && !seenB[q] && cellOpen[q]) { seenB[q] = 1; st.push(q); }
        }
      }
      // A few steps of a bigger space's wall strip don't stop it; a bite
      // that's mostly another space is that space.
      if (ok && bite.length <= maxBite && bigCells < 0.4 * bite.length) for (const p of bite) set.add(p);
    }
  }
  // Where the room runs on past the box with no wall to stop it (a utility
  // room open to the hall), the box edge is the room's edge. A room that
  // runs past the box but stops at a wall within the margin (a box dragged
  // inside the room's walls) keeps its walls.
  if (box.cellIn) {
    // Outline: where the room runs on past it, cut it back to the outline
    // there (walls just outside the outline still hold the room's edge).
    const leak = [...set].filter((i) => !near[i]);
    if (leak.length) {
      const drop = new Set(leak), stack2 = [...leak];
      while (stack2.length) {
        const p = stack2.pop(), x = p % cw;
        for (const q of [x > 0 ? p - 1 : -1, x < cw - 1 ? p + 1 : -1, p - cw, p + cw]) {
          if (q >= 0 && set.has(q) && !box.cellIn[q] && !drop.has(q)) { drop.add(q); stack2.push(q); }
        }
      }
      for (const i of drop) set.delete(i);
    }
  }
  let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1;
  for (const i of set) { const x = i % cw, y = (i / cw) | 0; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  // A box dragged inside the room's walls has the room running past it on
  // three or four sides: there the room keeps its walls, and only a side
  // that runs out to the margin's edge (along a real share of it, not a
  // stray row slipping past a wall's end) is cut at the box. A box dragged
  // round the walls keeps the old rule: past it by more than tol, cut.
  const beyond = [minX < box.cx0 - tol, maxX >= box.cx1 + tol, minY < box.cy0 - tol, maxY >= box.cy1 + tol];
  // Where the room runs out to the margin's edge along a real share of that
  // side (not a stray row slipping past a wall's end): nothing stopped it.
  const run = Math.max(tol, (box.margin || 0) - 1);
  const past = [new Set(), new Set(), new Set(), new Set()];
  for (const i of set) {
    const x = i % cw, y = (i / cw) | 0;
    if (x < box.cx0 - run) past[0].add(y);
    if (x >= box.cx1 + run) past[1].add(y);
    if (y < box.cy0 - run) past[2].add(x);
    if (y >= box.cy1 + run) past[3].add(x);
  }
  const hgt = maxY - minY + 1, wid = maxX - minX + 1;
  const open = past.map((p, i) => p.size >= Math.max(2, 0.2 * (i < 2 ? hgt : wid)));
  // A box dragged inside the room's walls: the room runs past it, and a wall
  // stops it short of the margin's edge, on three or four sides (two on a
  // load program's plan, where every room is shut in by lines). There the
  // room keeps its walls and only an open side is cut at the box. A box
  // dragged round the walls keeps the old rule: past it by more than tol, cut.
  const walled = beyond.filter((v, i) => v && !open[i]).length;
  const insideDrag = !box.cellIn && !!box.margin && walled >= (thinWalls ? 2 : 3);
  const [clipL, clipR, clipT, clipB] = insideDrag ? open : beyond.map((v) => !box.cellIn && v);
  if (clipL || clipR || clipT || clipB) {
    for (const i of [...set]) {
      const x = i % cw, y = (i / cw) | 0;
      if ((clipL && x < box.cx0) || (clipR && x >= box.cx1) || (clipT && y < box.cy0) || (clipB && y >= box.cy1)) set.delete(i);
    }
  }
  if (!set.size) return { rooms: [], cw, ch, labelAt: () => 0 };
  const outline = traceCells({ set }, cw);
  const rooms = outline.length >= 4 ? [{ id: L, cells: set, outline }] : [];
  return {
    rooms, cw, ch,
    labelAt: (px, py) => {
      const cx = Math.floor(px / k), cy = Math.floor(py / k);
      return cx >= 0 && cy >= 0 && cx < cw && cy < ch && set.has(cy * cw + cx) ? L : 0;
    },
  };
}

/**
 * One room from a click: the area under the click, out to its walls, plus
 * anything that sits wholly inside it (a tub, a vanity: areas whose only
 * neighbour is this room) and specks too small to be rooms that mostly
 * border it.
 */
function pickClickRoom({ cl, cellOpen, cellTaken, cw, ch, k, box, stepFt, join = null }) {
  const ccx = Math.floor(box.px / k), ccy = Math.floor(box.py / k);
  let L = ccx >= 0 && ccy >= 0 && ccx < cw && ccy < ch ? cl[ccy * cw + ccx] : 0;
  if (!L) {
    // Clicked on a wall line or a fixture edge: the room right there (within
    // about a foot), never one across the plan.
    let best = (1.25 / stepFt) ** 2;
    for (let i = 0; i < cl.length; i++) if (cl[i]) {
      const d = (i % cw - ccx) ** 2 + (((i / cw) | 0) - ccy) ** 2;
      if (d < best) { best = d; L = cl[i]; }
    }
  }
  if (!L) return { rooms: [], cw, ch, labelAt: () => 0 };
  // Who borders whom, and how much, and each label's size.
  const border = new Map(); // label -> Map(neighbour -> shared edges)
  const size = new Map();
  for (let i = 0; i < cl.length; i++) {
    const a = cl[i]; if (!a) continue;
    size.set(a, (size.get(a) || 0) + 1);
    const x = i % cw;
    for (const j of [x < cw - 1 ? i + 1 : -1, i + cw < cl.length ? i + cw : -1]) {
      if (j < 0) continue;
      const b = cl[j];
      if (!b || b === a) continue;
      for (const [u, v] of [[a, b], [b, a]]) {
        if (!border.has(u)) border.set(u, new Map());
        border.get(u).set(v, (border.get(u).get(v) || 0) + 1);
      }
    }
  }
  // Labels next to a room already drawn (within a wall's width): such a
  // label isn't shut inside the clicked room, whatever else it borders.
  const byDrawn = new Set();
  if (cellTaken) {
    const reach = Math.max(1, Math.round(1 / stepFt));
    for (let i = 0; i < cl.length; i++) {
      const a = cl[i]; if (!a || byDrawn.has(a)) continue;
      const x = i % cw, y = (i / cw) | 0;
      for (let d = 1; d <= reach && !byDrawn.has(a); d++) {
        for (const [nx, ny] of [[x + d, y], [x - d, y], [x, y + d], [x, y - d]]) {
          if (nx >= 0 && ny >= 0 && nx < cw && ny < ch && cellTaken[ny * cw + nx]) { byDrawn.add(a); break; }
        }
      }
    }
  }
  const minCells = Math.max(1, Math.round(MIN_ROOM_SQFT / (stepFt * stepFt)));
  const take = new Set([L]);
  for (const [lab, nb] of border) {
    if (lab === L || !nb.has(L)) continue;
    // (A room-sized space next to a drawn room stays its own room; a nook
    // still joins.)
    const ownRoom = byDrawn.has(lab) && (size.get(lab) || 0) * stepFt * stepFt >= 30;
    const enclosed = nb.size === 1 && !ownRoom;
    const most = [...nb.entries()].sort((a, b) => b[1] - a[1])[0][0] === L;
    if (enclosed || ((size.get(lab) || 0) < minCells && most)) take.add(lab);
  }
  // Pieces of the same walled-in floor (split only by furniture) join it.
  const joined = join && join.labels.has(L);
  if (joined) for (const lab of join.labels) take.add(lab);
  // Joined pieces count only where that floor is (enclosed nooks still join).
  const allowed = (q) => !joined || join.cells[q] || cl[q] === L || !join.labels.has(cl[q]);
  // The connected piece holding the click.
  let start = -1;
  for (let i = 0; i < cl.length; i++) if (cl[i] === L) { start = i; if ((i % cw) === ccx && ((i / cw) | 0) === ccy) break; }
  const set = new Set();
  const seen = new Uint8Array(cl.length);
  const stack = [start]; seen[start] = 1;
  while (stack.length) {
    const p = stack.pop(); set.add(p); const x = p % cw;
    for (const q of [x > 0 ? p - 1 : -1, x < cw - 1 ? p + 1 : -1, p - cw, p + cw]) {
      if (q >= 0 && q < cl.length && take.has(cl[q]) && allowed(q) && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
  }
  // Small bites out of the room's rectangle (a vanity or counter whose lines
  // read as walls) fill in, as long as they aren't a room already drawn or a
  // real space of their own. Closets and halls are bigger, so they stay out.
  {
    let x0 = Infinity, x1 = -1, y0 = Infinity, y1 = -1;
    for (const i of set) { const x = i % cw, y = (i / cw) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const maxBite = Math.round(MIN_ROOM_SQFT / (stepFt * stepFt));
    const labelSize = new Map();
    for (let i = 0; i < cl.length; i++) if (cl[i]) labelSize.set(cl[i], (labelSize.get(cl[i]) || 0) + 1);
    const seenB = new Uint8Array(cl.length);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const s0 = y * cw + x;
      if (set.has(s0) || seenB[s0] || !cellOpen[s0]) continue;
      const bite = [], st = [s0]; seenB[s0] = 1;
      let ok = true, bigCells = 0;
      while (st.length) {
        const p = st.pop(); bite.push(p);
        if (cellTaken[p]) ok = false;
        const lab = cl[p];
        if (lab && lab !== L && (labelSize.get(lab) || 0) > maxBite && !(joined && join.labels.has(lab) && !join.cells[p])) bigCells++; // a real space's wall edge, or the space itself (a joined piece's stray cells past a counter line aren't)
        const px = p % cw, py = (p / cw) | 0;
        for (const [qx, qy] of [[px - 1, py], [px + 1, py], [px, py - 1], [px, py + 1]]) {
          if (qx < x0 || qx > x1 || qy < y0 || qy > y1) continue;
          const q = qy * cw + qx;
          if (!set.has(q) && !seenB[q] && cellOpen[q]) { seenB[q] = 1; st.push(q); }
        }
      }
      // A few steps of a bigger space's wall strip don't stop it; a bite
      // that's mostly another space is that space.
      if (ok && bite.length <= maxBite && bigCells < 0.4 * bite.length) for (const p of bite) set.add(p);
    }
  }
  // A sliver along a room already drawn (a counter strip left over beside
  // the kitchen, where the dining room carries on up past it) isn't this
  // room's: rows (or columns) of the room much narrower than its usual width
  // that run along a drawn room come off.
  if (cellTaken && joined) {
    const SLIVER = Math.round(2.5 / stepFt);
    for (const horiz of [true, false]) {
      const runs = []; // [cells, width, touchesDrawn]
      const lines = horiz ? ch : cw, len = horiz ? cw : ch;
      const at = (a, b) => (horiz ? a * cw + b : b * cw + a);
      for (let a = 0; a < lines; a++) {
        let st = -1;
        for (let b = 0; b <= len; b++) {
          const on = b < len && set.has(at(a, b));
          if (on && st < 0) st = b;
          if (!on && st >= 0) {
            const before = st > 0 && cellTaken[at(a, st - 1)], after = b < len && cellTaken[at(a, b)];
            runs.push({ a, st, en: b, touch: before || after });
            st = -1;
          }
        }
      }
      if (!runs.length) continue;
      // The room's usual width: the width most of its floor has.
      const widths = runs.map((r) => r.en - r.st).sort((x, y) => x - y);
      const total = widths.reduce((t, x) => t + x, 0);
      let typical = 0;
      for (let acc = 0, n = 0; n < widths.length && acc < total / 2; n++) { acc += widths[n]; typical = widths[n]; }
      for (const r of runs) {
        if (!r.touch || r.en - r.st > SLIVER || 3 * (r.en - r.st) > typical) continue;
        for (let b = r.st; b < r.en; b++) set.delete(at(r.a, b));
      }
    }
  }
  const outline = traceCells({ set }, cw);
  const rooms = outline.length >= 4 ? [{ id: L, cells: set, outline }] : [];
  return {
    rooms, cw, ch,
    labelAt: (px, py) => {
      const cx = Math.floor(px / k), cy = Math.floor(py / k);
      return cx >= 0 && cy >= 0 && cx < cw && cy < ch && set.has(cy * cw + cx) ? L : 0;
    },
  };
}

// ── Room names from the PDF's text ──────────────────────────────────────────

const ROOM_WORDS = /\b(BED(ROOM)?|BR|BDRM|BATH(ROOM)?|BA|KITCHEN|KIT|LIVING|DINING|FAMILY|GREAT|DEN|OFFICE|STUDY|LIBRARY|FOYER|ENTRY|HALL(WAY)?|CORRIDOR|STAIRS?|LAUNDRY|MUD|PANTRY|CLOSET|CLO|CL|W\.?I\.?C|WALK[- ]?IN|GARAGE|PORCH|SUN ?ROOM|NOOK|LOFT|GUEST|PLAY|MEDIA|THEATER|GYM|EXERCISE|REC(REATION)?|BONUS|PRIMARY|MASTER|SUITE|POWDER|UTILITY|MECH(ANICAL)?|STORAGE|WORKSHOP|DRESSING|VESTIBULE|LOBBY|ROOM|AREA|LAV|TOILET|SHOWER|NURSERY|SITTING|PARLOR|BREAKFAST|BAR|WINE|CRAFT|SEWING|ATTIC|BASEMENT|CELLAR|BOILER|FURNACE|ENSUITE)\b/i;
const NOT_NAME = /^(UP|DN|DOWN|REF|DW|W\/D|WH|HWH|OPEN|TO|BELOW|ABOVE|N|S|E|W|SCALE|PLAN|FLOOR|SF|SQ|FT)$/i;
// Room names from the plan in Title Case ("WIC" stays upper case).
const titleCase = (s) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bW\.?i\.?c\.?/i, 'WIC');

/**
 * Text items of a PDF page in rendered-image pixels: [{ str, x, y, size }],
 * x,y at the middle of the text. Empty for a scanned page or on any error.
 */
export async function pdfPageText(file, page, ptsPerPx, loadPdf) {
  try {
    const pdfjs = await loadPdf();
    // Same safe options as planUnderlay.openPdf: no code compiled from the PDF, no XFA.
    const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false, enableXfa: false });
    const doc = await task.promise;
    try {
      const p = await doc.getPage(page || 1);
      const vp = p.getViewport({ scale: 1 });
      const tc = await p.getTextContent();
      return tc.items.filter((i) => i.str && i.str.trim()).map((i) => {
        const [a, b, c, d, e, f] = i.transform;
        const size = Math.hypot(c, d) || Math.hypot(a, b) || 8;
        const [x0, y0] = vp.convertToViewportPoint(e, f);
        const [x1, y1] = vp.convertToViewportPoint(e + (i.width || 0) * (a / (Math.hypot(a, b) || 1)), f + (i.width || 0) * (b / (Math.hypot(a, b) || 1)));
        const s = 1 / ptsPerPx;
        return {
          str: i.str.trim(), x: ((x0 + x1) / 2) * s, y: ((y0 + y1) / 2 - size / 2) * s, size: size * s,
          // Its box on the page (rendered px), for blanking it out of the scan.
          box: [Math.min(x0, x1) * s, Math.min(y0, y1) * s - size * s, Math.max(x0, x1) * s, Math.max(y0, y1) * s],
        };
      });
    } finally { task.destroy(); }
  } catch {
    return [];
  }
}

/** Best room name from the text items that fall in one room, or ''. */
export function pickRoomName(items) {
  if (!items.length) return '';
  // Join words on the same line that sit close together ("MASTER" "BEDROOM").
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const line = lines.find((l) => Math.abs(l.y - it.y) < it.size * 0.6 && Math.abs(l.size - it.size) < it.size * 0.4);
    if (line) { line.items.push(it); } else lines.push({ y: it.y, size: it.size, items: [it] });
  }
  const phrases = lines.map((l) => ({ text: l.items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim(), size: l.size, y: l.y }));
  // Notes aren't names: "STAIR CODE", "R11 INSULATION", header and lumber callouts.
  const NOTE = /\b(CODE|INSULATION|HDR|HEADER|LVL|SPF|MODULE|CEILING|OVERHANG|GASKET|SWEEP|REQ'?D|PROV|AREA)\b/i;
  const named = phrases.filter((p) => /[A-Za-z][^A-Za-z]?[A-Za-z]/.test(p.text) && ROOM_WORDS.test(p.text) && !NOT_NAME.test(p.text) && !NOTE.test(p.text));
  if (!named.length) return '';
  named.sort((a, b) => b.size - a.size || a.y - b.y);
  // Keep the name part: stop before dimensions like 12'-6" X 14'-0".
  const name = named[0].text.replace(/\s*\d+\s*['’′].*$/, '').replace(/\s*\d+\s*[xX×]\s*\d+.*$/, '').trim();
  return name.length >= 2 && name.length <= 40 ? titleCase(name) : '';
}

// ── Browser glue ────────────────────────────────────────────────────────────

const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('Could not read the plan image.'));
  img.src = src;
});

// ── Reading the plan ───────────────────────────────────────────────────────
// A PDF plan is read from its own lines: the page is drawn fresh at the
// detail the reading needs, so walls come out sharp and in the same place on
// every computer, however sharp the picture shown on screen is. underlay.pdf
// is { file, page, ptsPerPx, open } (open: a function giving a pdf.js
// loading task for the file); a picture (or a PDF that won't open) is read
// from the picture.

// The finest a PDF is drawn for reading: about 0.43" per pixel.
const VECTOR_FT_PER_PX = 0.036;
// Feet per picture pixel up and down: a scanned sheet can be stretched a
// little more one way than the other, so the plan keeps a vertical stretch
// (yScale, 1 when even).
const ftPerPxY = (u) => u.ftPerPx * (u.yScale || 1);
// Feet per pixel to read the plan at.
const readFtPerPx = (u) => (u?.pdf ? Math.min(u.ftPerPx, VECTOR_FT_PER_PX) : u.ftPerPx);
const pdfDocs = new WeakMap(); // file -> Promise of the open PDF
/**
 * Draw the plan onto ctx (a w×h canvas) with the canvas's top-left at
 * (ox, oy) feet and res feet per pixel.
 */
async function drawPlan(ctx, u, ox, oy, res) {
  const ys = u.yScale || 1;
  if (ys !== 1) {
    // Drawn as if even, stretched up and down about the plan's top edge.
    const top = (u.yFt - oy) / res;
    ctx.save();
    ctx.translate(0, top); ctx.scale(1, ys); ctx.translate(0, -top);
    try { await drawPlan(ctx, { ...u, yScale: 1 }, ox, oy, res); } finally { ctx.restore(); }
    return;
  }
  if (u.pdf?.file && u.pdf.open && u.pdf.ptsPerPx) {
    try {
      let doc = pdfDocs.get(u.pdf.file);
      if (!doc) {
        doc = Promise.resolve(u.pdf.open(u.pdf.file)).then((task) => task.promise);
        pdfDocs.set(u.pdf.file, doc);
        doc.catch(() => pdfDocs.delete(u.pdf.file));
      }
      const page = await (await doc).getPage(u.pdf.page || 1);
      // PDF points to canvas pixels: a point is ptsPerPx picture pixels'
      // worth of the picture, which is ftPerPx feet each.
      const scale = u.ftPerPx / u.pdf.ptsPerPx / res;
      const viewport = page.getViewport({ scale, offsetX: (u.xFt - ox) / res, offsetY: (u.yFt - oy) / res });
      await page.render({ canvasContext: ctx, viewport }).promise;
      return;
    } catch {
      // Read the picture instead.
    }
  }
  const img = await loadImage(u.src);
  ctx.drawImage(img, (u.xFt - ox) / res, (u.yFt - oy) / res, (u.widthPx * u.ftPerPx) / res, (u.heightPx * u.ftPerPx) / res);
}

/**
 * underlay: the floor's plan underlay; boundary: [[{col,row}...]] polygons;
 * existing: polygons of rooms already on the floor (left alone);
 * grid: { cellWidthFt, cellHeightFt, stepFt }; text: optional PDF text items
 * (rendered-image pixels). Returns [{ pts: [{col,row}], name }].
 */
// A boundary drawn with room to spare round the building (by hand, or
// snapped to the grid) puts white space and the outside walls' far side
// inside it, which reads the plan wrong. Each boundary polygon is swapped for
// the building's own outline (as Auto Boundary finds it from just outside the
// polygon) when that outline sits inside it and is clearly smaller.
const tightCache = new Map();
// Area of a polygon (shoelace formula), in square cells.
const shoelace = (poly) => Math.abs(poly.reduce((a, p, i) => { const q = poly[(i + 1) % poly.length]; return a + p.col * q.row - q.col * p.row; }, 0)) / 2;
// Whether pt is inside poly or within tol of its edge.
function nearOrInPoly(pt, poly, tol) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.row > pt.row) !== (b.row > pt.row) && pt.col < ((b.col - a.col) * (pt.row - a.row)) / (b.row - a.row) + a.col) inside = !inside;
    const dx = b.col - a.col, dy = b.row - a.row, L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((pt.col - a.col) * dx + (pt.row - a.row) * dy) / L2));
    if (Math.hypot(pt.col - (a.col + t * dx), pt.row - (a.row + t * dy)) <= tol) return true;
  }
  return inside;
}
// The boundary with each loose polygon swapped for the building's outline
// (see above). Cached per plan, placement and boundary.
async function tightenBoundary(boundary, underlay, grid, text) {
  const key = [underlay.src, underlay.ftPerPx, underlay.yScale || 1, underlay.xFt, underlay.yFt, grid.cellWidthFt, grid.cellHeightFt, JSON.stringify(boundary)].join('|');
  if (tightCache.has(key)) return tightCache.get(key);
  const out = [];
  for (const poly of boundary) {
    let use = poly;
    try {
      if (poly.length >= 3) {
        // From just inside the polygon's left-most corner: the space round the
        // building when the boundary is loose, the building itself when it's
        // tight (either way Auto Boundary finds the building's outline).
        const lc = poly.reduce((m, p) => (p.col < m.col ? p : m), poly[0]);
        const cx = poly.reduce((a, p) => a + p.col, 0) / poly.length, cy = poly.reduce((a, p) => a + p.row, 0) / poly.length;
        const d = Math.hypot(cx - lc.col, cy - lc.row) || 1, step = 0.6 / Math.min(grid.cellWidthFt, grid.cellHeightFt);
        const ab = await autoBoundaryFromUnderlay({ underlay, grid, point: { col: lc.col + ((cx - lc.col) / d) * step, row: lc.row + ((cy - lc.row) / d) * step }, text });
        const tol = 0.75 / Math.min(grid.cellWidthFt, grid.cellHeightFt);
        if (ab && ab.length >= 3 && ab.every((pt) => nearOrInPoly(pt, poly, tol))) {
          const r = shoelace(ab) / (shoelace(poly) || 1);
          if (r >= 0.6 && r <= 0.97) use = ab;
        }
      }
    } catch { /* keep the boundary as drawn */ }
    out.push(use);
  }
  if (tightCache.size > 20) tightCache.clear();
  tightCache.set(key, out);
  return out;
}

const styleCache = new Map();
// Whether the plan is drawn with thin inside walls (as load programs draw
// them) rather than an architect's double lines; cached like the boundary.
async function planStyle(boundary, underlay, grid, text) {
  const key = [underlay.src, underlay.ftPerPx, underlay.yScale || 1, underlay.xFt, underlay.yFt, grid.cellWidthFt, grid.cellHeightFt, JSON.stringify(boundary)].join('|');
  if (styleCache.has(key)) return styleCache.get(key);
  let v = null;
  try { v = !!(await autoRoomsFromUnderlay({ underlay, boundary, grid, text, styleOnly: true }))?.thinWalls; } catch { v = null; }
  if (styleCache.size > 20) styleCache.clear();
  styleCache.set(key, v);
  return v;
}

// Auto Room: read rooms off the plan picture. One room from a box (box) or
// a click (point) inside the boundary, or every room when neither is given.
// existing: rooms already drawn (left alone). Returns
// [{ pts, name, windows }] with corners in grid cells.
export async function autoRoomsFromUnderlay({ underlay, boundary, existing = [], grid, text = [], box = null, point = null, outline: traced = null, styleOnly = false, openingsOn = null, pickAt = null, fine = false }) {
  const { cellWidthFt: cwFt, cellHeightFt: chFt, stepFt } = grid;
  if (boundary && boundary.length && !traced && !styleOnly && !openingsOn) boundary = await tightenBoundary(boundary, underlay, grid, text);
  // One room from a box or a click: the plan's style (a load program's thin
  // inside walls, or an architect's) is judged once on the whole boundary.
  const style = (box || point || openingsOn) && boundary && boundary.length && !styleOnly ? await planStyle(boundary, underlay, grid, text) : null;
  // Grid point to feet.
  const toFt = (p) => ({ x: p.col * cwFt, y: p.row * chFt });
  // A dragged box (one room): look a little past it so the walls at its edge
  // are seen, and only inside the floor's boundary when there is one.
  const BOX_MARGIN_FT = 2.5;
  const boxPoly = box ? (() => {
    const mc = BOX_MARGIN_FT / cwFt, mr = BOX_MARGIN_FT / chFt;
    return [{ col: box.col - mc, row: box.row - mr }, { col: box.col + box.w + mc, row: box.row - mr },
      { col: box.col + box.w + mc, row: box.row + box.h + mr }, { col: box.col - mc, row: box.row + box.h + mr }];
  })() : null;
  const area = traced ? [traced] : boxPoly ? [boxPoly] : boundary;
  // Openings only (Auto Openings): read the plan over the box and the whole
  // of each room in it, so every wall is seen end to end.
  const all = (openingsOn ? [...area, ...openingsOn.map((r) => r.pts)] : area).flat().map(toFt);
  if (!all.length) return [];
  // A margin round the area so the outside walls (and their windows) are seen whole.
  const RASTER_MARGIN_FT = 2.5;
  const ox = Math.floor((Math.min(...all.map((p) => p.x)) - RASTER_MARGIN_FT) / stepFt) * stepFt;
  const oy = Math.floor((Math.min(...all.map((p) => p.y)) - RASTER_MARGIN_FT) / stepFt) * stepFt;
  const cols = Math.ceil((Math.max(...all.map((p) => p.x)) + RASTER_MARGIN_FT - ox) / stepFt) + 1;
  const rows = Math.ceil((Math.max(...all.map((p) => p.y)) + RASTER_MARGIN_FT - oy) / stepFt) + 1;
  // Pixels per step: about the plan's own resolution, within a sensible budget.
  // fine (one window or door read up close): a PDF is drawn at 1/8" a pixel.
  let k = Math.round(stepFt / (fine && underlay.pdf ? 1 / 96 : readFtPerPx(underlay)));
  k = Math.max(3, Math.min(fine ? 48 : 24, k));
  while (k > 3 && cols * rows * k * k > 6e6) k--;
  const w = cols * k, h = rows * k, res = stepFt / k;

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  await drawPlan(ctx, underlay, ox, oy, res);
  // Text isn't walls: blank out every piece of PDF text (dimension figures,
  // door and window tags, room labels, notes) before looking for walls, so a
  // dimension's figures can't pair with its line and pass for a wall. The
  // figures are still read for names and window tags.
  const lum = (d, i) => (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000;
  // Lines that run right through a label (a wall drawn under a room name,
  // as load programs do) are put back once the label is blanked: a line
  // that's drawn on both sides of the label's box carries on through it.
  const keepThrough = [];
  if (text.length) {
    const raw = ctx.getImageData(0, 0, w, h).data;
    const dark = (x, y) => x >= 0 && y >= 0 && x < w && y < h && lum(raw, y * w + x) < 160;
    ctx.fillStyle = '#fff';
    const f = underlay.ftPerPx / res, fY = ftPerPxY(underlay) / res, pad = 1.5;
    for (const t of text) {
      if (!t.box) continue;
      const [x0, y0, x1, y1] = t.box;
      const X = (underlay.xFt - ox) / res + x0 * f, Y = (underlay.yFt - oy) / res + y0 * fY;
      const W = (x1 - x0) * f, H = (y1 - y0) * fY;
      ctx.fillRect(X - pad, Y - pad, W + 2 * pad, H + 2 * pad);
      const bx0 = Math.floor(X - pad), by0 = Math.floor(Y - pad), bx1 = Math.ceil(X + W + pad), by1 = Math.ceil(Y + H + pad);
      const out = 3;
      for (let x = bx0; x <= bx1; x++) {
        if (dark(x, by0 - out) && dark(x, by1 + out)) for (let y = by0; y <= by1; y++) if (dark(x, y)) keepThrough.push([y * w + x, lum(raw, y * w + x)]);
      }
      for (let y = by0; y <= by1; y++) {
        if (dark(bx0 - out, y) && dark(bx1 + out, y)) for (let x = bx0; x <= bx1; x++) if (dark(x, y)) keepThrough.push([y * w + x, lum(raw, y * w + x)]);
      }
    }
  }
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = lum(rgba, i);
  for (const [i, v] of keepThrough) gray[i] = v;
  stretchInk(gray);

  // Paint the given polygons white on black into the work canvas (a mask of
  // where rooms may be found).
  const fillMask = (polys) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    for (const poly of polys) {
      if (!poly || poly.length < 3) continue;
      ctx.beginPath();
      poly.forEach((p, i) => { const f = toFt(p); const X = (f.x - ox) / res, Y = (f.y - oy) / res; if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
      ctx.closePath(); ctx.fill('evenodd');
    }
    const d = ctx.getImageData(0, 0, w, h).data;
    const m = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = d[i * 4] > 127 ? 1 : 0;
    return m;
  };
  let inside = fillMask(area);
  let tracedCells = null;
  if (traced) {
    // Look a little past the traced outline (walls at its edge), like a box.
    const ownPx = inside.slice();
    const d = distance(ownPx, w, h); // distance to the outline's inside
    const reach = 3 * (BOX_MARGIN_FT / res);
    for (let i = 0; i < inside.length; i++) inside[i] = ownPx[i] || d[i] <= reach ? 1 : 0;
    const cwN = Math.floor(w / k), chN = Math.floor(h / k);
    tracedCells = new Uint8Array(cwN * chN);
    for (let cy = 0; cy < chN; cy++) for (let cx = 0; cx < cwN; cx++) tracedCells[cy * cwN + cx] = ownPx[(cy * k + (k >> 1)) * w + cx * k + (k >> 1)];
  }
  // The floor's boundary as pixels (where rooms may grow to).
  const inBoundary = boundary?.length ? ((boxPoly || traced) ? fillMask(boundary) : inside.slice()) : null;
  if ((boxPoly || traced) && inBoundary) {
    for (let i = 0; i < inside.length; i++) inside[i] = inside[i] && inBoundary[i] ? 1 : 0;
  }
  const excluded = existing.length ? fillMask(existing) : null;

  let boxArg = null;
  if (traced) {
    boxArg = { cellIn: tracedCells, px: 0, py: 0 };
  } else if (point) {
    boxArg = { click: true, px: (point.col * cwFt - ox) / res, py: (point.row * chFt - oy) / res };
  } else if (box) {
    const px = (x) => (x * cwFt - ox) / res, py = (y) => (y * chFt - oy) / res;
    boxArg = {
      cx0: Math.floor(px(box.col) / k), cy0: Math.floor(py(box.row) / k),
      cx1: Math.ceil(px(box.col + box.w) / k), cy1: Math.ceil(py(box.row + box.h) / k),
      px: px(box.col + box.w / 2), py: py(box.row + box.h / 2),
      // How far past the box the plan is read, in steps.
      margin: Math.round(BOX_MARGIN_FT / stepFt),
    };
  }
  // Openings only: no rooms are looked for, just the ink level and the
  // plan's style that the window and open-wall finders need.
  const result = openingsOn
    ? { rooms: [], thr: Math.min(215, Math.max(100, otsu(gray, inside))), thinWalls: !!style, labelAt: () => 0 }
    : detectRooms({ gray, inside, excluded, w, h, k, stepFt, box: boxArg, style, styleOnly });
  if (styleOnly) return result;

  // Names: PDF text that lands in each room.
  const byRoom = new Map();
  for (const t of text) {
    const fx = underlay.xFt + t.x * underlay.ftPerPx, fy = underlay.yFt + t.y * ftPerPxY(underlay);
    const L = result.labelAt((fx - ox) / res, (fy - oy) / res);
    if (!L) continue;
    if (!byRoom.has(L)) byRoom.set(L, []);
    byRoom.get(L).push({ ...t, size: t.size * underlay.ftPerPx, x: fx, y: fy });
  }
  // Windows and doors on each room's outside walls.
  const pxPerFt = 1 / res;
  let wallsAll = null, inkAll = null;
  const outsideEdges = (boundary || []).flatMap((poly) => poly.map((a, i) => [toFt(a), toFt(poly[(i + 1) % poly.length])]));
  // Windows along a found room's outside walls (wall bands worked out once, on
  // first use).
  const windowsFor = (ptsFt, edges = outsideEdges) => {
    if (!edges.length || result.thr == null) return [];
    if (!wallsAll) {
      inkAll = new Uint8Array(w * h);
      for (let i = 0; i < inkAll.length; i++) inkAll[i] = gray[i] < result.thr ? 1 : 0;
      wallsAll = wallBands(inkAll, w, h, pxPerFt);
    }
    return findWindows({ ptsFt, outsideEdges: edges, wallsAll, inkAll, w, h, ox, oy, res, text: textFt, thinWalls: !!result.thinWalls });
  };
  // Open walls shared with rooms already drawn (and, in a scan, with the
  // rooms found before this one).
  const existingFt = existing.map((poly) => poly.map(toFt));
  // Open walls (no door) between a found room and the rooms already drawn.
  const openingsFor = (ptsFt) => {
    if (!existingFt.length || result.thr == null) return [];
    if (!wallsAll) {
      inkAll = new Uint8Array(w * h);
      for (let i = 0; i < inkAll.length; i++) inkAll[i] = gray[i] < result.thr ? 1 : 0;
      wallsAll = wallBands(inkAll, w, h, pxPerFt);
    }
    return findWallOpenings({ ptsFt, existingFt, wallsAll, inkAll, w, h, ox, oy, res, thinWalls: !!result.thinWalls });
  };
  const textFt = text.map((t) => ({ str: t.str, x: underlay.xFt + t.x * underlay.ftPerPx, y: underlay.yFt + t.y * ftPerPxY(underlay) }));
  const atGrid = (wi) => ({ ...wi, at: { col: wi.x / cwFt, row: wi.y / chFt } });
  // The break in the wall under point P (ft) along the room's nearest side:
  // { x, y (its middle, on the side), widthIn } or null.
  const gapAt = (ptsFt, P) => {
    if (result.thr == null) return null;
    if (!wallsAll) {
      inkAll = new Uint8Array(w * h);
      for (let i = 0; i < inkAll.length; i++) inkAll[i] = gray[i] < result.thr ? 1 : 0;
      wallsAll = wallBands(inkAll, w, h, pxPerFt);
    }
    let side = null;
    ptsFt.forEach((A, i) => {
      const B = ptsFt[(i + 1) % ptsFt.length];
      const horiz = Math.abs(A.y - B.y) < 1e-6, vert = Math.abs(A.x - B.x) < 1e-6;
      if (horiz === vert) return;
      const lo = horiz ? Math.min(A.x, B.x) : Math.min(A.y, B.y), hi = horiz ? Math.max(A.x, B.x) : Math.max(A.y, B.y);
      const along = horiz ? P.x : P.y;
      if (along < lo - 0.5 || along > hi + 0.5) return;
      const d = Math.abs(horiz ? P.y - A.y : P.x - A.x);
      if (d <= 2 && (!side || d < side.d)) side = { horiz, at: horiz ? A.y : A.x, lo, hi, d };
    });
    if (!side) return null;
    const { horiz, at } = side;
    const wallHere = (s0) => {
      for (let d = -0.6; d <= 0.6; d += res) {
        const X = horiz ? s0 : at + d, Y = horiz ? at + d : s0;
        const xi = Math.round((X - ox) / res), yi = Math.round((Y - oy) / res);
        if (xi >= 0 && yi >= 0 && xi < w && yi < h && wallsAll[yi * w + xi]) return true;
      }
      return false;
    };
    const c = horiz ? P.x : P.y;
    // Wall or not along the side, 9 ft each way, at 1" steps. A bit of
    // "wall" under 6" long in a gap is a door tag or the door's frame lines.
    const st = 1 / 12, M = Math.round(9 / st);
    const on = [];
    for (let k = -M; k <= M; k++) on.push(wallHere(c + k * st));
    for (let k = 0; k < on.length;) {
      if (!on[k]) { k++; continue; }
      let e = k;
      while (e < on.length && on[e]) e++;
      if (k > 0 && e < on.length && (e - k) * st < 0.5) for (let q = k; q < e; q++) on[q] = false;
      k = e;
    }
    // The open stretch at the click, or the nearest one within a foot of it.
    let k0 = null;
    for (let d = 0; d <= 12 && k0 == null; d++) {
      if (!on[M + d]) k0 = M + d; else if (!on[M - d]) k0 = M - d;
    }
    if (k0 == null) return null;
    let ka = k0, kb = k0;
    while (ka > 0 && !on[ka - 1]) ka--;
    while (kb < on.length - 1 && !on[kb + 1]) kb++;
    if (ka === 0 || kb === on.length - 1) return null;
    const a = c + (ka - M) * st, b = c + (kb + 1 - M) * st;
    const len = b - a;
    if (len < 2.25 || len > 8.5) return null;
    const mid = (a + b) / 2;
    return { x: horiz ? mid : at, y: horiz ? at : mid, widthIn: Math.round(len * 12) };
  };
  if (openingsOn && pickAt) {
    // One window or door, at a click: every wall of the room is looked at
    // (inside walls too: a door between rooms), and the opening nearest the
    // click (within 3 ft) is the one. One not on the outside boundary is an
    // inside door or opening, which goes on the room beside it too.
    const P = toFt(pickAt);
    const onBoundary = (wi) => outsideEdges.some(([a, b]) => {
      const hz = Math.abs(a.y - b.y) < 1e-6;
      return hz ? Math.abs(wi.y - a.y) < 1 && wi.x >= Math.min(a.x, b.x) - 0.5 && wi.x <= Math.max(a.x, b.x) + 0.5
        : Math.abs(wi.x - a.x) < 1 && wi.y >= Math.min(a.y, b.y) - 0.5 && wi.y <= Math.max(a.y, b.y) + 0.5;
    });
    return openingsOn.map((r) => {
      const ptsFt = r.pts.map(toFt);
      const ownEdges = ptsFt.map((a, i) => [a, ptsFt[(i + 1) % ptsFt.length]]);
      // Only one the click is on: within 2 ft of its wall, and along the wall
      // no further than a foot past its ends.
      const hits = (wi) => {
        const dx = Math.abs(wi.x - P.x), dy = Math.abs(wi.y - P.y), half = (wi.widthIn || 0) / 24;
        return (dy <= 2 && dx <= half + 1) || (dx <= 2 && dy <= half + 1);
      };
      let all = [...windowsFor(ptsFt, ownEdges), ...openingsFor(ptsFt)]
        .map((wi) => ({ ...wi, interior: wi.kind === 'door' ? !onBoundary(wi) : wi.interior }))
        .filter(hits)
        .map((wi) => ({ wi, d: Math.hypot(wi.x - P.x, wi.y - P.y) }))
        .sort((a, b) => a.d - b.d);
      if (!all.length) {
        // Nothing read with its lines and swing: the gap in the wall at the
        // click itself, 2'-3" to 8'-6" wide with wall at both ends, is a door.
        const g = gapAt(ptsFt, P);
        if (g) all = [{ wi: { ...g, kind: 'door', interior: !onBoundary(g) }, d: 0 }];
      }
      return { id: r.id, windows: all.length ? [atGrid(all[0].wi)] : [] };
    });
  }
  if (openingsOn) {
    // Each room's windows and doors, and open walls to the other rooms given.
    return openingsOn.map((r) => {
      const ptsFt = r.pts.map(toFt);
      const others = openingsOn.filter((o) => o !== r).map((o) => o.pts.map(toFt));
      const before = existingFt.length;
      existingFt.push(...others);
      const windows = [...windowsFor(ptsFt), ...openingsFor(ptsFt)].map(atGrid);
      existingFt.length = before;
      return { id: r.id, windows };
    });
  }
  const list = result.rooms.map((r) => {
    // Grid point (in steps) outside the floor's boundary.
    const outsideB = inBoundary ? (cx, cy) => {
      const X = Math.round(cx * k), Y = Math.round(cy * k);
      return X < 0 || Y < 0 || X >= w || Y >= h || !inBoundary[Y * w + X];
    } : null;
    const outline = straightenJogs(r.outline, Math.round(0.8 / stepFt), Math.round(6.5 / stepFt), outsideB);
    const pts = outline.map(([cx, cy]) => ({ col: (ox + cx * stepFt) / cwFt, row: (oy + cy * stepFt) / chFt }));
    const ptsFt = pts.map((p) => ({ x: p.col * cwFt, y: p.row * chFt }));
    const windows = [...windowsFor(ptsFt), ...openingsFor(ptsFt)].map(atGrid);
    // A scan finds the rooms together: the next one meets this one as a room
    // already there, for the open walls between them.
    if (!(box || point || traced)) existingFt.push(ptsFt);
    const area = Math.abs(outline.reduce((a, [x, y], i) => { const [x2, y2] = outline[(i + 1) % outline.length]; return a + x * y2 - x2 * y; }, 0)) / 2;
    return { pts, name: pickRoomName(byRoom.get(r.id) || []), sqft: area * stepFt * stepFt, windows };
  });
  // Is there a real wall along this straight edge (grid points a, b)? Over
  // half its length, a wall band (3" or more) drawn in black on the line. A
  // counter's edge or a fixture (drawn in grey), or no line at all, isn't.
  list.wallAlong = (a, b) => {
    if (result.thr == null) return false;
    if (!wallsAll) {
      inkAll = new Uint8Array(w * h);
      for (let i = 0; i < inkAll.length; i++) inkAll[i] = gray[i] < result.thr ? 1 : 0;
      wallsAll = wallBands(inkAll, w, h, pxPerFt);
    }
    const A = toFt(a), B = toFt(b);
    const horiz = Math.abs(A.y - B.y) < Math.abs(A.x - B.x);
    const lo = horiz ? Math.min(A.x, B.x) : Math.min(A.y, B.y), hi = horiz ? Math.max(A.x, B.x) : Math.max(A.y, B.y);
    const at = horiz ? (A.y + B.y) / 2 : (A.x + B.x) / 2;
    const n = 12;
    let walled = 0;
    for (let j = 0; j < n; j++) {
      const sAlong = lo + ((j + 0.5) / n) * (hi - lo);
      // The wall-band run across the line here (within 6" of it), and how
      // dark its lines are: walls are drawn in black, counters and fixtures
      // in grey.
      let run = 0, dark = 255, best = 0, bestDark = 255;
      for (let d = -1; d <= 1 + 1e-9; d += res) {
        const X = horiz ? sAlong : at + d, Y = horiz ? at + d : sAlong;
        const xi = Math.round((X - ox) / res), yi = Math.round((Y - oy) / res);
        const q = xi >= 0 && yi >= 0 && xi < w && yi < h ? yi * w + xi : -1;
        if (q >= 0 && wallsAll[q]) { run += res; dark = Math.min(dark, gray[q]); continue; }
        if (run > 0 && Math.abs(d - run / 2) <= 0.5 + run / 2 && run > best) { best = run; bestDark = dark; }
        run = 0; dark = 255;
      }
      if (run > best) { best = run; bestDark = dark; }
      if (best >= 3 / 12 && bestDark < WALL_BLACK) walled++;
    }
    return walled * 2 > n;
  };
  return list;
}

// ── Inner boundaries ────────────────────────────────────────────────────────

/**
 * An inner boundary traced roughly over a room, with each straight side moved
 * onto the nearest wall drawn on the plan (within reachFt, default 2.5 ft):
 * to the middle of that wall, so rooms on either side of it meet there. A
 * side with no wall near it stays where it was traced. polys: [[{ col, row }]]
 * (grid units). Returns the polys, in the same order.
 */
export async function snapOutlinesToWalls({ underlay, grid, polys, reachFt = 2.5 }) {
  const { cellWidthFt: cwFt, cellHeightFt: chFt } = grid;
  const all = polys.flat().map((p) => ({ x: p.col * cwFt, y: p.row * chFt }));
  if (!all.length || !underlay?.src) return polys;
  const M = reachFt + 1;
  const ox = Math.min(...all.map((p) => p.x)) - M, oy = Math.min(...all.map((p) => p.y)) - M;
  const wFt = Math.max(...all.map((p) => p.x)) + M - ox, hFt = Math.max(...all.map((p) => p.y)) + M - oy;
  // About the plan's own resolution, within a sensible budget.
  let res = Math.max(readFtPerPx(underlay), 1 / 48);
  while ((wFt / res) * (hFt / res) > 6e6) res *= 1.25;
  const w = Math.ceil(wFt / res), h = Math.ceil(hFt / res);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  await drawPlan(ctx, underlay, ox, oy, res);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const N = w * h;
  const gray = new Uint8Array(N);
  for (let i = 0; i < N; i++) gray[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  stretchInk(gray);
  const thr = Math.min(215, Math.max(100, otsu(gray)));
  const ink = new Uint8Array(N);
  for (let i = 0; i < N; i++) ink[i] = gray[i] < thr ? 1 : 0;
  const walls = wallBands(ink, w, h, 1 / res);
  // A wall pixel (black: its face lines, counters and fixtures are grey),
  // or with band set, any pixel of a wall band (a filled wall's middle).
  const isWall = (X, Y, band = false) => {
    const xi = Math.round((X - ox) / res), yi = Math.round((Y - oy) / res);
    if (xi < 0 || yi < 0 || xi >= w || yi >= h) return false;
    const q = yi * w + xi;
    if (!walls[q]) return false;
    if (band) return true;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const x2 = xi + dx, y2 = yi + dy;
      if (x2 >= 0 && y2 >= 0 && x2 < w && y2 < h && gray[y2 * w + x2] < WALL_BLACK) return true;
    }
    return false;
  };
  return polys.map((pts) => {
    const ft = pts.map((p) => ({ x: p.col * cwFt, y: p.row * chFt }));
    const n = ft.length;
    // Where each side goes: { horiz, at } or null (stays).
    const sides = ft.map((A, i) => {
      const B = ft[(i + 1) % n];
      const horiz = Math.abs(A.y - B.y) < 1e-6, vert = Math.abs(A.x - B.x) < 1e-6;
      if (horiz === vert) return null;
      const at = horiz ? A.y : A.x;
      const lo = horiz ? Math.min(A.x, B.x) : Math.min(A.y, B.y), hi = horiz ? Math.max(A.x, B.x) : Math.max(A.y, B.y);
      if (hi - lo < 1) return null;
      const S = 16;
      // How much of the side's middle 80% has wall at offset d.
      const cover = (d, band = false) => {
        let c = 0;
        for (let j = 0; j < S; j++) {
          const s = lo + (0.1 + 0.8 * (j + 0.5) / S) * (hi - lo);
          if (horiz ? isWall(s, at + d, band) : isWall(at + d, s, band)) c++;
        }
        return c / S;
      };
      // The wall nearest the traced side: walk out both ways together.
      let hit = null;
      for (let k = 0; k * res <= reachFt && hit == null; k++) {
        for (const sgn of k ? [1, -1] : [1]) {
          if (cover(sgn * k * res) >= 0.5) { hit = sgn * k * res; break; }
        }
      }
      if (hit == null) return null;
      // Its middle: from the hit, out to both faces of the band.
      let a = hit, b = hit;
      while (a - res >= hit - 1 && cover(a - res, true) >= 0.5) a -= res;
      while (b + res <= hit + 1 && cover(b + res, true) >= 0.5) b += res;
      return { horiz, at: at + (a + b) / 2 };
    });
    return ft.map((P, i) => {
      const q = { ...P };
      for (const sd of [sides[(i + n - 1) % n], sides[i]]) if (sd) { if (sd.horiz) q.y = sd.at; else q.x = sd.at; }
      return { col: Math.round(q.x * 96) / 96 / cwFt, row: Math.round(q.y * 96) / 96 / chFt };
    });
  });
}

// ── Open walls ──────────────────────────────────────────────────────────────

/**
 * Open walls between a new room and the rooms already drawn: along a side the
 * two share, a stretch of 2 ft or more with no wall drawn (only real walls
 * count: a dimension line or a label across it doesn't) and no door leaf
 * standing off either end of it. Each is a wall opening (no door).
 * Returns [{ kind: 'opening', x, y (ft, its centre on the shared side), widthIn, heightIn, horiz }].
 */
export function findWallOpenings({ ptsFt, existingFt, wallsAll, inkAll, w, h, ox, oy, res, thinWalls = false }) {
  const pxPerFt = 1 / res, step = res;
  const out = [];
  const n = ptsFt.length;
  // Pixel index of a point in feet, or -1 off the image.
  const pix = (X, Y) => {
    const xi = Math.round((X - ox) * pxPerFt), yi = Math.round((Y - oy) * pxPerFt);
    return xi >= 0 && yi >= 0 && xi < w && yi < h ? yi * w + xi : -1;
  };
  for (let i = 0; i < n; i++) {
    const a = ptsFt[i], b = ptsFt[(i + 1) % n];
    const horiz = Math.abs(a.y - b.y) < 1e-6, vert = Math.abs(a.x - b.x) < 1e-6;
    if (horiz === vert) continue;
    const at = horiz ? a.y : a.x;
    const lo = horiz ? Math.min(a.x, b.x) : Math.min(a.y, b.y), hi = horiz ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
    // Stretches this side shares with a room already there.
    const shared = [];
    for (const poly of existingFt) {
      for (let j = 0; j < poly.length; j++) {
        const p = poly[j], q = poly[(j + 1) % poly.length];
        const ph = Math.abs(p.y - q.y) < 1e-6, pv = Math.abs(p.x - q.x) < 1e-6;
        if (horiz ? !ph : !pv) continue;
        if (Math.abs((horiz ? p.y : p.x) - at) > 0.6) continue;
        const s0 = Math.max(lo, horiz ? Math.min(p.x, q.x) : Math.min(p.y, q.y));
        const s1 = Math.min(hi, horiz ? Math.max(p.x, q.x) : Math.max(p.y, q.y));
        if (s1 - s0 >= 2) shared.push([s0, s1]);
      }
    }
    for (const [s0, s1] of shared) {
      // Columns with no wall within 7" either side of the line.
      const S = Math.floor((s1 - s0) / step);
      const open = new Array(S);
      const band = new Array(S); // a real wall band crosses here
      for (let k = 0; k < S; k++) {
        const sp = s0 + (k + 0.5) * step;
        // A wall: a real wall band, or two thin lines close together (a
        // partition drawn light). One line alone (a dimension) isn't a wall.
        let wall = false, lines = [], inRun = false, runLen = 0;
        for (let d = -0.6; d <= 0.6 + 1e-9 && !wall; d += step) {
          const q = horiz ? pix(sp, at + d) : pix(at + d, sp);
          if (q >= 0 && wallsAll[q]) wall = true;
          const ink = q >= 0 && inkAll[q];
          if (ink && !inRun) lines.push(d);
          runLen = ink ? runLen + step : 0;
          // Solid across for over 5" (a post, a hatched wall end): not a
          // thin line drawn over a gap.
          if (runLen > 0.42) wall = true;
          inRun = ink;
        }
        // Open only where nearly nothing is drawn across: at most one line.
        // On a plan drawn with thin inside walls, one line is the wall.
        open[k] = !wall && lines.length <= (thinWalls ? 0 : 1);
        band[k] = wall;
      }
      // Blips under 3" (a jamb line) don't break a run.
      const blip = Math.max(1, Math.round(0.25 / step));
      for (let j = 0; j < S;) {
        if (open[j]) { j++; continue; }
        let e = j; while (e < S && !open[e]) e++;
        if (j > 0 && e < S && e - j <= blip) for (let q = j; q < e; q++) open[q] = true;
        j = e;
      }
      // A break of up to 15" with no real wall in it (a label, a dimension
      // tick, a hatch line drawn across the gap) doesn't split the opening.
      const mark = Math.round(1.25 / step);
      for (let j = 0; j < S;) {
        if (open[j]) { j++; continue; }
        let e = j; while (e < S && !open[e]) e++;
        let real = false; for (let q = j; q < e; q++) if (band[q]) real = true;
        if (j > 0 && e < S && e - j <= mark && !real) for (let q = j; q < e; q++) open[q] = true;
        j = e;
      }
      let k = 0;
      while (k < S) {
        if (!open[k]) { k++; continue; }
        let e = k; while (e < S && open[e]) e++;
        const st = k; k = e;
        const lenFt = (e - st) * step;
        // Under 21" isn't a doorway at all.
        if (lenFt < 1.75) continue;
        const r0 = s0 + st * step, r1 = s0 + e * step;
        // A door leaf: a line standing straight off one end of the gap, about
        // as long as the gap is wide, on either side. Then it's a door.
        // Drawn straight out from the wall or at a slant: try a few angles.
        // The leaf starts at the wall's face, which can sit a few inches
        // either side of the room's edge: try it from there too.
        const FACES = [0, -0.1, 0.1, -0.2, 0.2, -0.3, 0.3, -0.4, 0.4, -0.5, 0.5];
        // Each check gives how well it fits (0..1); 0.6 or more is a match.
        const leafAt = (jamb, inwardSign, side) => {
          let bestFit = 0;
          for (const f0 of FACES) {
          for (let deg = 90; deg >= 30; deg -= 7.5) {
          const ca = Math.cos((deg * Math.PI) / 180), sa = Math.sin((deg * Math.PI) / 180);
          for (let off = 0; off <= 0.35; off += step) {
            let hit = 0, tot = 0;
            for (let d = 0.35; d <= Math.min(0.9 * lenFt, 4); d += step) {
              const sp = jamb + inwardSign * (off + d * ca), dd = f0 + side * d * sa;
              const q = horiz ? pix(sp, at + dd) : pix(at + dd, sp);
              // A leaf is a thin line, not a wall (the wall the gap ends at
              // runs the same way and mustn't count).
              // Within a pixel of the line counts (a slanted line is thin).
              let on = false;
              if (q >= 0) for (const dq of [0, -1, 1, -w, w]) { const r = q + dq; if (r >= 0 && r < w * h && inkAll[r] && !wallsAll[r]) { on = true; break; } }
              tot++; if (on) hit++;
            }
            if (tot) bestFit = Math.max(bestFit, hit / tot);
          }
          }
          }
          return bestFit;
        };
        // Or a swing: an arc about as wide as the gap, round either end of it.
        const inkNear = (X, Y) => {
          const q = pix(X, Y);
          if (q < 0) return false;
          for (const dq of [0, -1, 1, -w, w]) { const r = q + dq; if (r >= 0 && r < w * h && inkAll[r] && !wallsAll[r]) return true; }
          return false;
        };
        // Doors are often drawn part-open (the leaf at 45°), so the swing only
        // covers part of the quarter: a run of it over 30° counts.
        const arcAt = (jamb, inwardSign, side) => {
          let bestFit = 0;
          for (const f0 of FACES) {
          for (const shift of [0, 0.2, -0.2]) {
          for (const rf of [0.85, 0.95, 1.05]) {
            const R = lenFt * rf, J = jamb + inwardSign * shift;
            const on = [];
            for (let deg = 5; deg <= 85; deg += 5) {
              const ca = Math.cos((deg * Math.PI) / 180), sa = Math.sin((deg * Math.PI) / 180);
              const sp = J + inwardSign * R * ca, dd = f0 + side * R * sa;
              on.push(horiz ? inkNear(sp, at + dd) : inkNear(at + dd, sp));
            }
            for (let i = 0; i + 7 <= on.length; i++) {
              let c = 0; for (let j = i; j < i + 7; j++) if (on[j]) c++;
              // 6 of 7 is a match (scaled so that lands on 0.6).
              bestFit = Math.max(bestFit, (c / 7) * (0.6 / (6 / 7)));
            }
          }
          }
          }
          return bestFit;
        };
        // Swinging doors go up to 6' (a 6068 double); a wider gap is open wall.
        // A leaf or swing makes it a door between the two rooms, hinged and
        // opening the way the plan shows (swing names are screen-absolute:
        // across a horizontal wall top/bottom is the side it opens to and
        // left/right the hinge end; on a vertical wall the other way round).
        // The best-fitting leaf wins (a swing's curve can pass for a slanted
        // leaf off the other jamb); with no leaf, the best-fitting swing.
        let swing = null;
        if (lenFt <= 6.25) {
          const ends = [[r0, 1, 0], [r1, -1, 1]];
          for (const check of [leafAt, arcAt]) {
            let best = null;
            for (const [jamb, sgn, endIdx] of ends) {
              for (const side of [1, -1]) {
                const fit = check(jamb, sgn, side);
                if (fit >= 0.6 && (!best || fit > best.fit)) best = { fit, endIdx, side };
              }
            }
            if (best) {
              swing = horiz
                ? `${best.side > 0 ? 'bottom' : 'top'}-${best.endIdx === 0 ? 'left' : 'right'}`
                : `${best.endIdx === 0 ? 'top' : 'bottom'}-${best.side > 0 ? 'right' : 'left'}`;
              break;
            }
          }
        }
        // A doorway: left as it is (doors between rooms are put in by hand,
        // with the Door tool); only open walls go in automatically.
        if (swing) continue;
        // Doorways are mostly 24"–32" (2068–2868); an open wall is wider.
        if (lenFt < 2.75) continue;
        // Within 6" of the end of the shared side, where a wall crosses at the
        // corner (half its thickness): the opening runs right to the corner.
        // A post or a wall stub at the end of the opening stays out.
        const crossing = (k0, k1) => {
          for (let kk = Math.max(0, k0); kk < Math.min(S, k1); kk++) {
            const sp = s0 + (kk + 0.5) * step;
            for (const side of [1, -1]) {
              let on = 0, tot = 0;
              for (let d = 0.9; d <= 2 + 1e-9; d += step) {
                const q = horiz ? pix(sp, at + side * d) : pix(at + side * d, sp);
                tot++; if (q >= 0 && inkAll[q]) on++;
              }
              if (tot && on >= 0.8 * tot) return true;
            }
          }
          return false;
        };
        const e0 = st * step <= 0.5 && crossing(0, st + 1) ? s0 : r0;
        const e1 = (S - e) * step <= 0.5 && crossing(e - 1, S) ? s1 : r1;
        const mid = (e0 + e1) / 2;
        const widthFt = e1 - e0;
        out.push({ kind: 'opening', x: horiz ? mid : at, y: horiz ? at : mid, widthIn: Math.round(widthFt * 12), heightIn: 84, horiz });
      }
    }
  }
  return out;
}

// ── Auto boundary ───────────────────────────────────────────────────────────

/**
 * The building's outside outline from the plan, for a first-try boundary.
 * `point` is a click outside the building or inside it (grid units). From there the
 * outside spreads up to the outside walls; doorways and window breaks are
 * closed first so it can't leak in. What it can't reach is the building, and
 * its outline (on the walls' outer face) comes back as grid points.
 * Returns [{ col, row }] or null when nothing closed in was found.
 */
export async function autoBoundaryFromUnderlay(args) {
  // Walls first. If the outside gets in that way (wide windows drawn as a gap
  // in a thick wall with thin glass lines across it, as load programs draw
  // them), look again with straight thin lines counted as wall too.
  const first = (await boundaryFrom(args, false)) || (await boundaryFrom(args, true));
  // A second look that keeps well clear of the walls (it can't get through a
  // gap under about 7 ft, whatever the wall finder made of a window's glass
  // lines). If the outside got into the house the first time, through a wide
  // window or slider, this one finds the whole house: take it when it's
  // clearly bigger and holds the first.
  const wide = await boundaryFrom(args, false, 3.5);
  if (!wide) return first;
  if (!first) return wide;
  const area = (pts) => Math.abs(pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p.col * q.row - q.col * p.row; }, 0)) / 2;
  const inPoly = (P, poly) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.row > P.row) !== (b.row > P.row) && P.col < ((b.col - a.col) * (P.row - a.row)) / (b.row - a.row) + a.col) c = !c;
    }
    return c;
  };
  const cx = first.reduce((a, p) => a + p.col, 0) / first.length, cy = first.reduce((a, p) => a + p.row, 0) / first.length;
  return area(wide) > 1.15 * area(first) && inPoly({ col: cx, row: cy }, wide) ? wide : first;
}

// A heavy single line up to this thick (about 3.5") is a wall drawn as a line.
const SINGLE_LINE_WALL_FT = 0.3;
// Wall lines are drawn darker than this (counters, fixtures and furniture are grey).
const WALL_BLACK = 60;

// One try at the building's outline from a click: flood the space round the
// building (or the building itself) and trace its edge. withLines: also
// count thin straight lines as wall. clearFt: how far from the walls the
// fill keeps (default 1.25 ft, so it can't squeeze through a doorway).
async function boundaryFrom({ underlay, grid, point, text = [] }, withLines, clearFt = null) {
  const { cellWidthFt: cwFt, cellHeightFt: chFt } = grid;
  const stepFt = 0.5;
  const sheetW = underlay.widthPx * underlay.ftPerPx, sheetH = underlay.heightPx * ftPerPxY(underlay);
  const M = 3;
  const ox = Math.floor((underlay.xFt - M) / stepFt) * stepFt;
  const oy = Math.floor((underlay.yFt - M) / stepFt) * stepFt;
  const cols = Math.ceil((underlay.xFt + sheetW + M - ox) / stepFt) + 1;
  const rows = Math.ceil((underlay.yFt + sheetH + M - oy) / stepFt) + 1;
  let k = Math.round(stepFt / readFtPerPx(underlay));
  k = Math.max(3, Math.min(16, k));
  while (k > 3 && cols * rows * k * k > 8e6) k--;
  const w = cols * k, h = rows * k, res = stepFt / k, pxPerFt = 1 / res, N = w * h;

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  await drawPlan(ctx, underlay, ox, oy, res);
  // The plan as drawn, before its text is blanked out: blanking a label that
  // hugs an outside wall can cut its outer line, and the sides are put on that
  // line at the end.
  let rawGray = null;
  if (text.length) {
    const raw = ctx.getImageData(0, 0, w, h).data;
    rawGray = new Uint8Array(N);
    for (let i = 0; i < N; i++) rawGray[i] = (raw[i * 4] * 299 + raw[i * 4 + 1] * 587 + raw[i * 4 + 2] * 114) / 1000;
    stretchInk(rawGray);
  }
  if (text.length) {
    ctx.fillStyle = '#fff';
    const f = underlay.ftPerPx / res, fY = ftPerPxY(underlay) / res, pad = 1.5;
    for (const t of text) {
      if (!t.box) continue;
      const [x0, y0, x1, y1] = t.box;
      ctx.fillRect((underlay.xFt - ox) / res + x0 * f - pad, (underlay.yFt - oy) / res + y0 * fY - pad, (x1 - x0) * f + 2 * pad, (y1 - y0) * fY + 2 * pad);
    }
  }
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(N);
  for (let i = 0; i < N; i++) gray[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  stretchInk(gray);
  const thr = Math.min(215, Math.max(100, otsu(gray)));
  const ink = new Uint8Array(N);
  for (let i = 0; i < N; i++) ink[i] = gray[i] < thr ? 1 : 0;

  // Walls (a construction print), or straight lines (a single-line sketch).
  let walls = wallBands(ink, w, h, pxPerFt);
  let wallPx = 0, inkPx = 0;
  for (let i = 0; i < N; i++) { wallPx += walls[i]; inkPx += ink[i]; }
  if (wallPx > 0.1 * inkPx) {
    if (withLines) {
      // Every line but specks (text, symbols), door swings included. Only
      // gaps with a long wall on both sides are bridged: a wall reaching
      // toward the sheet's border line (drawn close by) must not join it.
      const lines = ink.slice();
      dropSpecks(lines, w, h, Math.round(SPECK_FT * pxPerFt));
      for (let i = 0; i < N; i++) if (lines[i]) walls[i] = 1;
      const run = Math.max(4, Math.round(WALL_RUN_FT * pxPerFt));
      closeDoorways(walls, w, h, run, Math.round(WALL_DOOR_GAP_FT * pxPerFt), run);
    } else {
      closeDoorways(walls, w, h, Math.max(4, Math.round(WALL_RUN_FT * pxPerFt)), Math.round(WALL_DOOR_GAP_FT * pxPerFt), Math.max(2, Math.round(0.2 * pxPerFt)));
    }
    // A wide window or slider in an outside wall is drawn with thin glass or
    // door lines, which the wall finder may or may not take for a wall,
    // depending on how the page renders on that computer. Left open, the
    // outside gets in and the boundary covers only part of the house. So
    // bridge wider gaps too, where a wall runs in line on both sides.
    const runPx = Math.max(4, Math.round(WALL_RUN_FT * pxPerFt));
    closeDoorways(walls, w, h, runPx, Math.round(OUTSIDE_GAP_FT * pxPerFt), runPx);
  } else if (withLines) {
    return null; // a single-line sketch was already read as lines
  } else {
    walls = ink;
    dropSpecks(walls, w, h, Math.round(SPECK_FT * pxPerFt));
    keepStraight(walls, w, h, Math.max(4, Math.round(STRAIGHT_FT * pxPerFt)));
    closeDoorways(walls, w, h, Math.max(4, Math.round(STRAIGHT_FT * pxPerFt)), Math.round(WALL_DOOR_GAP_FT * pxPerFt));
  }
  // Thicken the walls so smaller breaks close too (chamfer units: 3 per px).
  // With thin lines counted the gaps are closed already, and a plan drawn
  // tight to the sheet's border must not join up with it.
  const R = Math.round((clearFt ?? (withLines ? 0.5 : 1.25)) * pxPerFt) * 3;
  const dW = distance(walls, w, h);
  const sx = Math.round((point.col * cwFt - ox) / res), sy = Math.round((point.row * chFt - oy) / res);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;
  // The click may land on ink; start from the nearest open spot.
  let seed = -1;
  for (let r = 0; r < 4 * pxPerFt && seed < 0; r++) {
    for (let dy = -r; dy <= r && seed < 0; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = sx + dx, y = sy + dy;
      if (x >= 0 && y >= 0 && x < w && y < h && dW[y * w + x] > R) { seed = y * w + x; break; }
    }
  }
  if (seed < 0) return null;
  const stack = new Int32Array(N);
  // Fill outward from seed pixel sd through pixels more than R from any wall
  // (so the fill can't squeeze through a gap narrower than a door). Returns
  // { o: the filled mask, n: how many pixels it covers }.
  const flood = (sd) => {
    const o = new Uint8Array(N);
    let top = 0, n = 1; stack[top++] = sd; o[sd] = 1;
    while (top) {
      const p = stack[--top], x = p % w;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w];
      for (const q of nb) if (q >= 0 && q < N && !o[q] && dW[q] > R) { o[q] = 1; stack[top++] = q; n++; }
    }
    return { o, n };
  };
  // The pieces left once the outside is taken away; the building is the
  // biggest closed-in one.
  const piecesOf = (outside) => {
    // Grow the outside back by the same amount: the edge lands on the walls' outer face.
    const dO = distance(outside, w, h);
    const foot0 = new Uint8Array(N);
    for (let i = 0; i < N; i++) foot0[i] = dO[i] > R ? 1 : 0;
    // Trim thin spikes (note leaders, dimension extension lines touching the
    // wall): shave the outline in, then grow it back. Anything narrower than
    // about 3 ft sticking out goes; bays and bump-outs stay.
    const T = Math.round(1.5 * pxPerFt) * 3;
    const notFoot = new Uint8Array(N);
    for (let i = 0; i < N; i++) notFoot[i] = foot0[i] ? 0 : 1;
    const dIn = distance(notFoot, w, h);
    const core = new Uint8Array(N);
    for (let i = 0; i < N; i++) core[i] = dIn[i] > T ? 1 : 0;
    const dCore = distance(core, w, h);
    const foot = new Uint8Array(N);
    for (let i = 0; i < N; i++) foot[i] = foot0[i] && dCore[i] <= T ? 1 : 0;
    // The building: the biggest closed-in piece that isn't the sheet's margin.
    const { labels, count } = label4(foot, w, h);
    if (!count) return { labels, size: [], edge: [], best: 0 };
    const size = new Float64Array(count + 1), edge = new Uint8Array(count + 1);
    // The sheet's edge counts as outside in the distances, so a piece that
    // runs out to it stops a little short: within this of the edge is at it.
    const E = Math.ceil(R / 3) + 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const L = labels[y * w + x]; if (!L) continue;
      size[L]++;
      if (x <= E || y <= E || x >= w - 1 - E || y >= h - 1 - E) edge[L] = 1;
    }
    let best = 0;
    for (let L = 1; L <= count; L++) if (!edge[L] && (!best || size[L] > size[best])) best = L;
    return { labels, size, edge, best };
  };
  let { o: outside } = flood(seed);
  let { labels, size, edge, best } = piecesOf(outside);
  // No closed-in piece: the click was inside the building and filled just the
  // room it landed in. The outside is the big open space round the plan: look
  // out from the click in each direction for it, and take the building the
  // click is in.
  const clickedIn = !best || size[best] * res * res < 100;
  if (clickedIn) {
    const nOut = outside.reduce((a, v) => a + v, 0);
    const sx0 = seed % w, sy0 = (seed / w) | 0, stepPx = Math.max(1, Math.round(0.5 * pxPerFt));
    let bestO = null, bestN = nOut;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let x = sx0, y = sy0, inOwn = true;
      while (x >= 0 && y >= 0 && x < w && y < h) {
        const q = y * w + x;
        if (outside[q]) inOwn = true;
        else if (dW[q] > R && inOwn && !(bestO && bestO[q])) {
          const f = flood(q);
          if (f.n > bestN) { bestN = f.n; bestO = f.o; }
          if (f.n >= 0.35 * N) break;
          inOwn = false;
        }
        x += dx * stepPx; y += dy * stepPx;
      }
      if (bestN >= 0.35 * N) break;
    }
    if (!bestO) return null;
    ({ labels, size, edge, best } = piecesOf(bestO));
    if (labels[seed] && !edge[labels[seed]]) best = labels[seed];
  }
  if (!best || size[best] * res * res < 100) return null; // under 100 sq ft: not a building
  // To grid cells (half-foot steps), then the outline, small jogs straightened.
  const set = new Set();
  for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
    const px = cx * k + (k >> 1), py = cy * k + (k >> 1);
    if (px < w && py < h && labels[py * w + px] === best) set.add(cy * cols + cx);
  }
  // Half-foot steps along long walls are drawing noise; a foot-deep jog only
  // counts as a real step when it runs over 4 ft.
  let outline = straightenJogs(traceCells({ set }, cols), 1, Math.round(20 / stepFt));
  outline = straightenJogs(outline, Math.round(1 / stepFt), Math.round(4 / stepFt));
  if (outline.length < 3) return null;
  // The outline is traced in half-foot steps; put each side back on the
  // walls' outer face as found at full detail, so a 56' wall measures 56',
  // not 56'-6".
  // A box stuck onto the outside of the house (an entry step or stoop, a
  // landing, a section marker drawn against the wall) is outside the
  // boundary when the house's wall runs straight across its base: the outline
  // then goes along the wall instead. A bay or bump-out opens into the house
  // (no wall across its base) and stays. Up to 6 ft deep.
  const wallAcross = (A, D) => {
    const horiz = Math.abs(A.y - D.y) < 1e-6;
    const len = horiz ? Math.abs(D.x - A.x) : Math.abs(D.y - A.y);
    if (len < 1) return false;
    let hit = 0, tot = 0;
    for (let f = 0.1; f <= 0.9 + 1e-9; f += 0.8 / 15) {
      const X = A.x + (D.x - A.x) * f, Y = A.y + (D.y - A.y) * f;
      tot++;
      let on = false;
      for (let d = -0.75; d <= 0.75 && !on; d += res) {
        const xi = Math.round((horiz ? X : X + d) / res - ox / res), yi = Math.round((horiz ? Y + d : Y) / res - oy / res);
        if (xi >= 0 && yi >= 0 && xi < w && yi < h && walls[yi * w + xi]) on = true;
      }
      if (on) hit++;
    }
    return hit >= 0.7 * tot;
  };
  const insidePoly = (P, poly) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a.y > P.y) !== (b.y > P.y) && P.x < ((b.x - a.x) * (P.y - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
    return c;
  };
  const trimOutsideBumps = (poly) => {
    let pts = poly.slice();
    for (let guard = 0; guard < 20 && pts.length > 4; guard++) {
      let cut = false;
      const m = pts.length;
      for (let i = 0; i < m && !cut; i++) {
        const A = pts[i], B = pts[(i + 1) % m], C = pts[(i + 2) % m], D = pts[(i + 3) % m];
        const ab = Math.hypot(B.x - A.x, B.y - A.y), cd = Math.hypot(D.x - C.x, D.y - C.y);
        // A and D on one line, parallel to B-C, with A-B and C-D the sides.
        const baseH = Math.abs(A.y - D.y) < 1e-6 && Math.abs(B.y - C.y) < 1e-6;
        const baseV = Math.abs(A.x - D.x) < 1e-6 && Math.abs(B.x - C.x) < 1e-6;
        if (!(baseH || baseV) || ab > 6 || cd > 6 || Math.abs(ab - cd) > 1e-6 || ab < 0.5) continue;
        const M = { x: (A.x + D.x) / 2, y: (A.y + D.y) / 2 }, N = { x: (B.x + C.x) / 2, y: (B.y + C.y) / 2 };
        if (!insidePoly({ x: (M.x + N.x) / 2, y: (M.y + N.y) / 2 }, pts)) continue; // a notch, not a bump
        if (!wallAcross(A, D)) continue;
        const keep = new Set([(i + 1) % m, (i + 2) % m]);
        pts = pts.filter((_, k) => !keep.has(k));
        cut = true;
      }
      if (!cut) break;
    }
    return pts;
  };
  let ft = outline.map(([cx, cy]) => ({ x: ox + cx * stepFt, y: oy + cy * stepFt }));
  ft = trimOutsideBumps(ft);
  if (ft.length < 3) return null;
  const n = ft.length;
  const lineInk = rawGray ? (i) => rawGray[i] < thr : (i) => ink[i] === 1;
  // Refine one straight side of the traced outline onto the walls' outer face.
  const sideAt = (A, B) => {
    const horiz = Math.abs(A.y - B.y) < 1e-9, vert = Math.abs(A.x - B.x) < 1e-9;
    if (horiz === vert) return null;
    const at = horiz ? A.y : A.x;
    const lo = Math.min(horiz ? A.x : A.y, horiz ? B.x : B.y), hi = Math.max(horiz ? A.x : A.y, horiz ? B.x : B.y);
    const len = hi - lo;
    if (len < 1) return null;
    const stepS = Math.max(res, len / 60);
    const base = horiz ? oy : ox;
    const pix = (along, across) => (horiz ? along + across * w : across + along * w);
    // Which way is outside: just off the side's middle, is the traced
    // outline itself on that side (not the filled shape, whose edge can sit
    // a little past the half-foot outline)?
    const midS = (lo + hi) / 2;
    const probe = horiz ? { x: midS, y: at + 0.1 } : { x: at + 0.1, y: midS };
    let inPlus = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = ft[i], b = ft[j];
      if ((a.y > probe.y) !== (b.y > probe.y) && probe.x < ((b.x - a.x) * (probe.y - a.y)) / (b.y - a.y) + a.x) inPlus = !inPlus;
    }
    const out = inPlus ? -1 : 1;
    const alongs = [];
    for (let sAlong = lo + 0.1 * len; sAlong <= hi - 0.1 * len; sAlong += stepS) {
      const a = Math.round((sAlong - (horiz ? ox : oy)) / res);
      if (a >= 0 && a < (horiz ? w : h)) alongs.push(a);
    }
    if (alongs.length < 5) return null;
    // Walk in from outside the traced line to the first line drawn along most
    // of the side (a wall; labels and notes outside it don't run its length):
    // its outer edge is the walls' outer face.
    const c0 = Math.round((at + out * 1 - base) / res), c1 = Math.round((at - out * 1 - base) / res);
    const dir = c1 > c0 ? 1 : -1;
    let m = null;
    for (let c = c0; c !== c1; c += dir) {
      if (c < 0 || c >= (horiz ? h : w)) continue;
      let hit = 0;
      for (const a of alongs) if (lineInk(pix(a, c))) hit++;
      if (hit >= 0.5 * alongs.length) {
        m = base + (dir > 0 ? c : c + 1) * res;
        // A wall drawn as one heavy line (as load programs draw them) is
        // measured to the line's middle: a 40' house drawn that way spans
        // 40' centre to centre, and its outer edge would add a few inches
        // each side. A real wall is thicker than this, and the outer line
        // of a double-line wall is thin, so its middle is its edge anyway.
        let t = 0;
        for (let c2 = c; c2 !== c1 && c2 >= 0 && c2 < (horiz ? h : w) && t * res <= SINGLE_LINE_WALL_FT; c2 += dir, t++) {
          let h2 = 0;
          for (const a of alongs) if (lineInk(pix(a, c2))) h2++;
          if (h2 < 0.5 * alongs.length) break;
        }
        // Only a lone line: a second line just inside it is the wall's
        // inner face, and then the outer edge is the outside of the wall.
        let lone = t * res <= SINGLE_LINE_WALL_FT;
        for (let c2 = c + dir * t, j = 0; lone && c2 !== c1 && c2 >= 0 && c2 < (horiz ? h : w) && j * res <= 0.75; c2 += dir, j++) {
          let h2 = 0;
          for (const a of alongs) if (lineInk(pix(a, c2))) h2++;
          if (h2 >= 0.5 * alongs.length && j > 0) lone = false;
        }
        if (lone) m += dir * (t * res) / 2;
        break;
      }
    }
    if (m == null) return null;
    return Math.abs(m - at) <= 0.75 ? { horiz, at: Math.round(m * 96) / 96 } : null;
  };
  const sides = ft.map((A, i) => sideAt(A, ft[(i + 1) % n]));
  const fine = ft.map((P, i) => {
    const before = sides[(i + n - 1) % n], after = sides[i];
    const q = { ...P };
    for (const sd of [before, after]) if (sd) { if (sd.horiz) q.y = sd.at; else q.x = sd.at; }
    return q;
  });
  const pts = fine.map((q) => ({ col: q.x / cwFt, row: q.y / chFt }));
  // A click inside the building is fine (the outline round it); a click
  // outside that still lands inside the outline found it the wrong way round.
  if (clickedIn) return pts;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.row > point.row) !== (b.row > point.row) && point.col < ((b.col - a.col) * (point.row - a.row)) / (b.row - a.row) + a.col) inside = !inside;
  }
  return inside ? null : pts;
}

// ── Windows ─────────────────────────────────────────────────────────────────

/**
 * Window tags printed beside windows: "SH3036H" is a single-hung window
 * 3'0" wide × 3'6" tall (feet-inches pairs); "36\"x10\"" is inches.
 * Returns { widthIn, heightIn, door } or null.
 */
export function parseWindowTag(str) {
  const t = String(str || '').toUpperCase().replace(/\s+/g, ' ').trim();
  const sliding = /\b(SGD|PATIO|SLIDING|SLIDER)\b/.test(t);
  const door = sliding || /\b(DOOR|DR|RCDE|RCDZ|RCDDZ|ENTRY|EXT)\b/.test(t);
  // Four digits: feet and inches of the width, then of the height (3036 = 3'0" × 3'6").
  let m = t.match(/(?:^|[^0-9])(\d)(\d)(\d)(\d)(?![0-9"”])/);
  if (m && +m[1] > 0 && +m[3] > 0) {
    return { widthIn: +m[1] * 12 + +m[2], heightIn: +m[3] * 12 + +m[4], door, sliding };
  }
  m = t.match(/(\d{2,3})\s*["”]?\s*[X×]\s*(\d{2,3})\s*["”]?/);
  if (m) return { widthIn: +m[1], heightIn: +m[2], door, sliding };
  return null;
}

/**
 * Key tags that point to a window or door schedule ("W03", "D08", "WIN 2"):
 * they say which kind the opening is but not its size.
 * Returns { door, key: true } or null.
 */
export function parseKeyTag(str) {
  const m = String(str || '').toUpperCase().trim().match(/^(W|WIN|WD|D|DR)[-\s]?\d{1,3}[A-Z]?$/);
  if (!m) return null;
  return { door: m[1] === 'D' || m[1] === 'DR', sliding: false, key: true };
}

/**
 * Windows along a room's outside walls. A window is a break 1.25–10 ft long in
 * an outside wall with window lines (thin lines along the wall) across it and
 * no door swing on the room side. A tag beside it ("SH3036H") sets its size;
 * one marked as a door ("6068 SGD") is skipped.
 * Returns [{ x, y (ft, the window's centre on the room's edge), widthIn, heightIn }].
 */
function findWindows({ ptsFt, outsideEdges, inkAll, w, h, ox, oy, res, text, thinWalls = false }) {
  const pxPerFt = 1 / res;
  const out = [];
  const n = ptsFt.length;
  // Room's centre, to know which side of a wall is inside.
  const cx = ptsFt.reduce((a, p) => a + p.x, 0) / n, cy = ptsFt.reduce((a, p) => a + p.y, 0) / n;
  for (let i = 0; i < n; i++) {
    const a = ptsFt[i], b = ptsFt[(i + 1) % n];
    const horiz = Math.abs(a.y - b.y) < 1e-6, vert = Math.abs(a.x - b.x) < 1e-6;
    if (horiz === vert) continue;
    const lo = horiz ? Math.min(a.x, b.x) : Math.min(a.y, b.y), hi = horiz ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
    const at = horiz ? a.y : a.x;
    if (hi - lo < 1.5) continue;
    // On the boundary (an outside wall)?
    const onOutside = outsideEdges.some(([p, q]) => {
      const ph = Math.abs(p.y - q.y) < 1e-6, pv = Math.abs(p.x - q.x) < 1e-6;
      if (horiz ? !ph : !pv) return false;
      const pat = horiz ? p.y : p.x;
      const plo = horiz ? Math.min(p.x, q.x) : Math.min(p.y, q.y), phi = horiz ? Math.max(p.x, q.x) : Math.max(p.y, q.y);
      return Math.abs(pat - at) <= 1.25 && Math.min(phi, hi) - Math.max(plo, lo) > 1;
    });
    if (!onOutside) continue;
    const inward = horiz ? Math.sign(cy - at) || 1 : Math.sign(cx - at) || 1;
    // Pixel helpers: s along the wall (ft), d across it (ft, + is into the room).
    const px = (s, d) => {
      const X = horiz ? s : at + d * inward, Y = horiz ? at + d * inward : s;
      const xi = Math.round((X - ox) * pxPerFt), yi = Math.round((Y - oy) * pxPerFt);
      return xi >= 0 && yi >= 0 && xi < w && yi < h ? yi * w + xi : -1;
    };
    const step = res;
    // Scan a little past both ends of the room's wall: an opening that runs
    // up to where this room meets the next (a door between two rooms' walls)
    // is still seen whole, and goes to the room its middle is in.
    const EXT = 4;
    const sLo = lo - EXT;
    const S = Math.floor((hi + EXT - sLo) / step);
    if (S < 8) continue;
    // The plain wall: its most common pattern of 2–3 lines, 3"–11.5" deep,
    // looked for within a foot of the room's edge first. A boundary traced a
    // little inside the outside wall leaves the wall further out, so if there's
    // a clearer wall further out, the search uses that one (up to 2.5 ft out).
    const IN = 1 / 12;
    const k0 = Math.ceil((lo - sLo) / step), k1 = Math.floor((hi - sLo) / step);
    // What the scan finds for one stretch, kept the same way for both kinds
    // of wall below.
    const found = [];
    // Walls drawn filled (a solid or grey band, often with thin siding lines
    // outside it): the plain wall is that band; a window is where the band
    // stops and thin glass lines run across instead, a door where nothing does.
    {
      const C0 = -1.5, C1 = 2;
      const runsAt = (k) => {
        const sp = sLo + (k + 0.5) * step, r = []; let st0 = null;
        for (let d = C0; d <= C1 + 1e-9; d += step) {
          const q = px(sp, d); const v = q >= 0 ? inkAll[q] : 0;
          if (v && st0 == null) st0 = d;
          if (!v && st0 != null) { r.push([st0, d]); st0 = null; }
        }
        if (st0 != null) r.push([st0, C1]);
        return r;
      };
      const R = new Array(S);
      for (let k = 0; k < S; k++) R[k] = runsAt(k);
      const cnt = new Map();
      for (let k = k0; k < k1; k++) for (const [a0, a1] of R[k]) {
        if (a1 - a0 < 2.5 * IN || a1 - a0 > 14 * IN) continue;
        const c = Math.round((a0 + a1) / 2 / IN);
        cnt.set(c, (cnt.get(c) || 0) + 1);
      }
      let mode = null, nMode = 0;
      for (const [c, v] of cnt) {
        const tot = v + (cnt.get(c - 1) || 0) + (cnt.get(c + 1) || 0);
        if (tot > nMode) { nMode = tot; mode = c * IN; }
      }
      if (mode != null && nMode >= 0.35 * (k1 - k0)) {
        // The core's usual extent, for the band that window lines sit in.
        const ws = [];
        for (let k = k0; k < k1; k++) for (const [a0, a1] of R[k]) if (a1 - a0 >= 2.5 * IN && a0 <= mode && a1 >= mode) ws.push([a0, a1]);
        ws.sort((x, y) => (x[1] - x[0]) - (y[1] - y[0]));
        const [cLo, cHi] = ws[ws.length >> 1];
        const core = (k) => R[k].some(([a0, a1]) => a1 - a0 >= 2.5 * IN && a0 <= mode + 1.5 * IN && a1 >= mode - 1.5 * IN);
        const thin = (k) => R[k].filter(([a0, a1]) => a1 - a0 < 2.5 * IN && a1 >= cLo - 4 * IN && a0 <= cHi + 1 * IN).length;
        const blip = Math.max(1, Math.round((2 * IN) / step));
        let k = 0;
        while (k < S) {
          if (core(k)) { k++; continue; }
          const st = k;
          // The break runs until the core is back for more than a blip.
          let en = k;
          while (k < S) {
            if (!core(k)) { k++; en = k; continue; }
            let j = k; while (j < S && core(j)) j++;
            if (j - k > blip || j === S) break;
            k = j;
          }
          k = Math.max(k, en);
          if (st === 0 || en >= S) continue;
          const n = en - st, lenFt = n * step;
          if (lenFt < 1.25 || lenFt > 16) continue;
          let lined = 0;
          for (let j = st; j < en; j++) if (thin(j) >= 2) lined++;
          const kind = lined >= 0.6 * n ? 'window' : lined <= 0.3 * n ? 'door' : null;
          found.push({ a0: st, a1: en, kind, glass: lined >= 0.6 * n });
        }
        found.solid = true;
        found.wallIn = cHi;
      }
    }
    const key = (c) => c.map((d) => Math.round(d / IN)).join(',');
    let lines = null, plainKey = null, bestN = 0;
    for (const shift of found.solid ? [] : [0, -0.75, -1.5]) {
      const D0 = shift - 1, D1 = shift + 1;
      // The lines crossing the wall at each point along it (their offsets, ft).
      const ls = new Array(S);
      for (let k = 0; k < S; k++) {
        const sp = sLo + (k + 0.5) * step;
        const c = []; let st0 = null;
        for (let d = D0; d <= D1 + 1e-9; d += step) {
          const q = px(sp, d); const v = q >= 0 ? inkAll[q] : 0;
          if (v && st0 == null) st0 = d;
          if (!v && st0 != null) { c.push((st0 + d - step) / 2); st0 = null; }
        }
        if (st0 != null) c.push((st0 + D1) / 2);
        ls[k] = c;
      }
      const cs = new Map();
      // The wall's pattern comes from the room's own stretch of it.
      for (const c of ls.slice(k0, k1)) {
        if (c.length < 2 || c.length > 3) continue;
        const depth = c[c.length - 1] - c[0];
        if (depth < 2.5 * IN || depth > 12 * IN) continue;
        const kk = key(c); cs.set(kk, (cs.get(kk) || 0) + 1);
      }
      if (!cs.size) continue;
      const pk = [...cs.entries()].sort((x, y) => y[1] - x[1])[0][0];
      const nPk = cs.get(pk);
      if (nPk < Math.max(0.15 * (k1 - k0), 1 / step)) continue; // no clear wall pattern here
      // Further out only wins when it's clearly the stronger wall.
      if (plainKey && nPk < 1.25 * bestN) continue;
      lines = ls; plainKey = pk; bestN = nPk;
    }
    if (!plainKey && !found.solid) continue;
    const plain = plainKey ? plainKey.split(',').map((v) => +v * IN) : [];
    // A window shows inside the wall or outside it (sills stick out there).
    // Lines just inside the room are fixtures against the wall (a grab bar, a
    // tub, a counter), so the band stops close to the room-side face.
    const bandLo = plain[0] - 1.5 * IN, bandHi = plain[plain.length - 1] + 0.5 * IN;
    const inBand = (c) => c.filter((d) => d >= bandLo && d <= bandHi);
    const isPlain = (c) => {
      const b = inBand(c);
      return b.length === plain.length && b.every((d, j) => Math.abs(d - plain[j]) <= 1.2 * IN);
    };
    // Stretches where the wall's pattern changes (and still has lines): windows.
    let k = found.solid ? S : 0;
    while (k < S) {
      if (isPlain(lines[k])) { k++; continue; }
      const st = k; while (k < S && !isPlain(lines[k])) k++;
      const en = k;
      if (st === 0 || en === S) continue;
      const lenFt = (en - st) * step;
      if (lenFt < 1.25 || lenFt > 16) continue; // sizes are checked on the part kept below
      // Window lines across most of it: a window. Nothing across: an opening,
      // a door if it's door-sized. In between: not sure, skip it.
      // Where the wall's own lines all run on unbroken, with no glass lines
      // inside the wall, it's a wall with something drawn against it (a grab
      // bar, a tub, a cabinet, a label): not an opening.
      const plainLo = plain[0], plainHi = plain[plain.length - 1];
      const kindOf = (a, b) => {
        let lined = 0, intact = 0;
        for (let j = a; j < b; j++) {
          const c = lines[j];
          // (A load program draws glass as lines so close they read as one.)
          if (inBand(c).length >= (thinWalls ? 1 : 2)) lined++;
          const glass = c.some((d) => d > plainLo + 1.5 * IN && d < plainHi - 1.5 * IN && plain.every((pd) => Math.abs(d - pd) > 1.5 * IN));
          if (!glass && plain.every((pd) => c.some((d) => Math.abs(d - pd) <= 1.2 * IN))) intact++;
        }
        const n = b - a;
        if (!n || intact >= 0.6 * n) return null;
        return lined >= 0.7 * n ? 'window' : lined <= 0.3 * n ? 'door' : null;
      };
      // Past the end of this room's wall the stretch may be something else
      // (a door here, a different wall beyond): judge it by the part on this
      // room's wall, and keep the rest only if it's the same kind.
      const kIn0 = Math.max(st, Math.ceil((lo - sLo) / step)), kIn1 = Math.min(en, Math.floor((hi - sLo) / step));
      let a0 = st, a1 = en;
      let kind = kindOf(st, en);
      if (kIn1 > kIn0 && (kIn0 > st || kIn1 < en)) {
        const inner = kindOf(kIn0, kIn1);
        const sameBefore = kIn0 > st ? kindOf(st, kIn0) === inner : true;
        const sameAfter = kIn1 < en ? kindOf(kIn1, en) === inner : true;
        kind = inner;
        if (!sameBefore) a0 = kIn0;
        if (!sameAfter) a1 = kIn1;
      }
      if (!kind) {
        // Mixed: a doorway with other wall drawn beside it. The longest clear
        // stretch (no lines across, blips under 3" ignored) is the door.
        const blip = Math.max(1, Math.round(0.25 / step));
        let bs = -1, be = -1, cs = -1, gap = 0;
        for (let j = st; j <= en; j++) {
          const clear = j < en && inBand(lines[j]).length < 2;
          if (clear) { if (cs < 0) cs = j; gap = 0; } else if (cs >= 0 && (++gap > blip || j === en)) {
            const ce = j - gap + 1;
            if (ce - cs > be - bs) { bs = cs; be = ce; }
            cs = -1; gap = 0;
          }
        }
        if (bs >= 0 && (be - bs) * step >= 2.25 && (be - bs) * step <= 8.5) { kind = 'door'; a0 = bs; a1 = be; }
      }
      found.push({ a0, a1, kind, glass: kind === 'window' });
    }
    for (const f of found) {
      const { a0, a1, glass } = f;
      let { kind } = f;
      const runFt = (a1 - a0) * step;
      const mid = sLo + ((a0 + a1) / 2) * step;
      if (mid < lo || mid > hi) continue; // the next room's opening
      let widthIn = Math.round(runFt * 12), heightIn = null;
      // A tag just outside, near the middle of the break: a size tag
      // ("SH3036H", "6068 SGD") or a schedule key ("W03", "D08").
      let bestTag = null, bestD = Infinity;
      for (const t of text) {
        const along = horiz ? t.x : t.y, across = (horiz ? t.y : t.x) - at;
        // Tags sit outside the wall or on it (a key tag often straddles it).
        if (Math.sign(across) === inward && Math.abs(across) > Math.max(0.6, (found.wallIn || 0) + 0.25)) continue;
        if (Math.abs(across) > 6 || Math.abs(along - mid) > Math.max(2.5, runFt / 2 + 1)) continue;
        const tag = parseWindowTag(t.str) || parseKeyTag(t.str);
        if (!tag) continue;
        const dd = Math.abs(along - mid) + Math.abs(across);
        if (dd < bestD) { bestD = dd; bestTag = tag; }
      }
      if (bestTag?.door) kind = 'door';
      else if (bestTag?.key) kind = 'window';
      let slidingGuess = false;
      if (thinWalls) {
        // A load program's plan: glass is a window, whatever its width; a
        // wide opening with no swing drawn is a sliding glass door.
        if (kind === 'door' && runFt * 12 >= 60) slidingGuess = true;
      } else if (!bestTag && kind === 'window' && runFt * 12 >= 70 && runFt * 12 <= 100) {
        // No tag to go by: glass 70"–100" wide is a sliding patio door (plain
        // windows on residential plans stop well short of that).
        kind = 'door'; slidingGuess = true;
      } else if (bestTag?.key && kind === 'door' && glass && runFt * 12 >= 58) {
        // A door key over a wide glazed opening: a sliding glass door.
        slidingGuess = true;
      }
      if (kind === 'door' && (runFt < 2.25 || runFt > 8.5)) kind = null;
      if (kind === 'window' && (runFt < 1.25 || runFt > 10)) kind = null;
      if (!kind) continue;
      if (bestTag?.widthIn) { widthIn = bestTag.widthIn; heightIn = bestTag.heightIn; }
      out.push({ kind, sliding: !!bestTag?.sliding || slidingGuess, x: horiz ? mid : at, y: horiz ? at : mid, widthIn, heightIn, horiz });
    }
  }
  // A room with a stepped outline can see one opening from two of its edges.
  const kept = [];
  for (const o of out) {
    if (kept.some((q) => q.kind === o.kind && q.horiz === o.horiz && Math.hypot(q.x - o.x, q.y - o.y) < 1.5)) continue;
    kept.push(o);
  }
  return kept;
}

// ── One window or door, from a box dragged round it ─────────────────────────

/**
 * A box dragged round one window or door on a room's wall. wall: the room's
 * side through the box ({ horiz, at, lo, hi } in feet: the side's line and
 * the stretch of it inside the box). Reads the plan up close (1/8" a pixel)
 * and returns { lo, hi } (feet along the wall: where the opening's ends are,
 * the wall's own darkness picked up again either side of it, or the box's
 * ends when that isn't clear), doorStyle ('single' or 'double' when door
 * leaves and their swings are drawn, else null), side (+1 / -1: the side of
 * the wall they swing to) and hinge (a single door's hinged end, feet along).
 */
export async function measureOpeningInBox({ underlay, wall }) {
  const { horiz, at } = wall;
  const lo0 = wall.lo, hi0 = wall.hi, span = hi0 - lo0;
  const out = { lo: lo0, hi: hi0, door: false, doorStyle: null, side: 0, hinge: null, found: false };
  if (!underlay?.src || span < 0.5) return out;
  // Along the wall: the box and 1'-6" more each side (the wall either side);
  // across it: the wall and room enough for a door leaf both sides.
  const M = 1.5, R = Math.min(5, Math.max(2.5, span + 0.5));
  const a0 = lo0 - M, a1 = hi0 + M, p0 = at - R, p1 = at + R;
  let res = 1 / 96;
  while (((a1 - a0) / res) * ((p1 - p0) / res) > 4e6) res *= 1.25;
  const ox = horiz ? a0 : p0, oy = horiz ? p0 : a0;
  const w = Math.ceil((horiz ? a1 - a0 : p1 - p0) / res), h = Math.ceil((horiz ? p1 - p0 : a1 - a0) / res);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  await drawPlan(ctx, underlay, ox, oy, res);
  const rgba = ctx.getImageData(0, 0, w, h).data;
  const N = w * h;
  const gray = new Uint8Array(N);
  for (let i = 0; i < N; i++) gray[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  stretchInk(gray);
  const thr = Math.min(215, Math.max(100, otsu(gray)));
  // Darkness (0..1) and ink at (s along, d across), in feet.
  const px = (s, d) => {
    const X = horiz ? s : d, Y = horiz ? d : s;
    const xi = Math.round((X - ox) / res), yi = Math.round((Y - oy) / res);
    if (xi < 0 || yi < 0 || xi >= w || yi >= h) return -1;
    return yi * w + xi;
  };
  const dark = (s, d) => { const q = px(s, d); return q < 0 ? 0 : (255 - gray[q]) / 255; };
  const ink = (s, d) => { const q = px(s, d); return q >= 0 && gray[q] < thr; };
  // The wall's band across: where the wall either side of the box is dark.
  // Searched within 1'-3" of the room's side.
  const sideS = [];
  for (let s = a0 + 0.1; s < lo0 - 0.1; s += res * 2) sideS.push(s);
  for (let s = hi0 + 0.1; s < a1 - 0.1; s += res * 2) sideS.push(s);
  const rowDark = (d) => sideS.reduce((t, s) => t + (ink(s, d) ? 1 : 0), 0) / (sideS.length || 1);
  let bandA = null, bandB = null;
  {
    const ds = [];
    for (let d = at - 1.25; d <= at + 1.25; d += res) ds.push([d, rowDark(d)]);
    // The run of rows (gaps under 3" bridged) with ink on most of the wall
    // either side, nearest the room's side, 2" to 16" thick.
    const on = ds.map(([, v]) => v >= 0.5);
    const runs = [];
    let st = -1, lastOn = -1;
    on.forEach((v, i) => {
      if (v) { if (st < 0) st = i; lastOn = i; }
      else if (st >= 0 && (i - lastOn) * res > 0.25) { runs.push([st, lastOn]); st = -1; }
    });
    if (st >= 0) runs.push([st, lastOn]);
    let best = null;
    for (const [i, j] of runs) {
      const A = ds[i][0], B = ds[j][0];
      if (B - A < 1.5 / 12 || B - A > 16 / 12) continue;
      const dist = at < A ? A - at : at > B ? at - B : 0;
      if (!best || dist < best.dist) best = { A, B, dist };
    }
    if (best) { bandA = best.A; bandB = best.B; }
  }
  if (bandA == null) { bandA = at - 3 / 12; bandB = at + 3 / 12; }
  // Darkness across the band at each step along.
  const step = res;
  const prof = [];
  for (let s = a0; s <= a1; s += step) {
    let t = 0, n = 0;
    for (let d = bandA; d <= bandB; d += res) { t += dark(s, d); n++; }
    prof.push([s, t / (n || 1)]);
  }
  const wallLevel = (() => {
    const v = prof.filter(([s]) => s < lo0 - 0.1 || s > hi0 + 0.1).map(([, x]) => x).sort((x, y) => x - y);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
  })();
  if (wallLevel > 0.08) {
    // From the box's middle out, both ways, until the wall's own darkness
    // runs on for 3" (a tag, a sill line or a jamb inside the opening is
    // shorter or lighter than that).
    const wallish = prof.map(([, x]) => x >= wallLevel * 0.75);
    const need = Math.max(1, Math.round((3 / 12) / step));
    const mid = (lo0 + hi0) / 2;
    const c = prof.findIndex(([s]) => s >= mid);
    if (c >= 0) {
      const walk = (dir) => {
        let i = c, run = 0, last = c;
        while (i + dir >= 0 && i + dir < prof.length) {
          i += dir;
          if (!wallish[i]) { run = 0; last = i; } else if (++run >= need) break;
        }
        return prof[last][0];
      };
      const lo = walk(-1), hi = walk(1);
      // Kept when it's a real width and stays about within the box.
      // A side that runs on past the box by more than 1'-3" isn't clear:
      // that end is the box's.
      const L = lo >= lo0 - 1.25 ? lo : lo0, H = hi <= hi0 + 1.25 ? hi : hi0;
      if (H - L >= 1.25) { out.lo = L; out.hi = H; out.found = true; }
    }
  }
  // A door: a leaf standing straight off the wall at a jamb, as long as the
  // door is wide, and its swing, a quarter circle from the leaf's tip back
  // to the other jamb. A double door: two leaves half as long, one at each
  // jamb, on the same side.
  const width = out.hi - out.lo;
  const leafAt = (s, sgn, len) => {
    const face = sgn > 0 ? bandB : bandA;
    let best = 0;
    for (let ds = -3 / 12; ds <= 3 / 12; ds += res) {
      let n = 0, hit = 0;
      for (let d = 2 / 12; d <= len * 0.8; d += res) {
        n++;
        // The leaf may be drawn a pixel or two thick, or off by one.
        if (ink(s + ds, face + sgn * d) || ink(s + ds + res, face + sgn * d) || ink(s + ds - res, face + sgn * d)) hit++;
      }
      best = Math.max(best, n ? hit / n : 0);
    }
    return best;
  };
  const arcAt = (s, sgn, len, dir) => {
    const face = sgn > 0 ? bandB : bandA;
    let n = 0, hit = 0;
    for (let a = 12; a <= 78; a += 6) {
      const t = (a * Math.PI) / 180;
      n++;
      // The leaf (so the swing) can be a few inches off the opening's width.
      let got = false;
      for (let rr = len * 0.8; rr <= len * 1.15 && !got; rr += res) {
        if (ink(s + dir * rr * Math.cos(t), face + sgn * rr * Math.sin(t))) got = true;
      }
      if (got) hit++;
    }
    return hit / n;
  };
  if (width >= 1.25) {
    // Leaf and swing both drawn all the way (a dimension's extension lines
    // or a counter edge make part of one, not both whole).
    let single = 0, double = 0, dSide = 0;
    for (const sgn of [1, -1]) {
      for (const s of [out.lo, out.hi]) {
        const dir = s === out.lo ? 1 : -1;
        const v = Math.min(leafAt(s, sgn, width), arcAt(s, sgn, width, dir));
        if (v > single) { single = v; out.side = sgn; out.hinge = s; }
      }
      const half = width / 2;
      const v2 = Math.min(leafAt(out.lo, sgn, half), arcAt(out.lo, sgn, half, 1), leafAt(out.hi, sgn, half), arcAt(out.hi, sgn, half, -1));
      if (v2 > double) { double = v2; dSide = sgn; }
    }
    if (single >= 0.9) out.doorStyle = 'single';
    else if (double >= 0.9) { out.doorStyle = 'double'; out.side = dSide; out.hinge = null; }
    out.door = !!out.doorStyle;
    if (!out.door) { out.side = 0; out.hinge = null; }
  }
  return out;
}
