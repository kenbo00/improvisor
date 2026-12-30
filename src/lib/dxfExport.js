// DXF export of one floor of the drawing, for AutoCAD and for programs that
// import a DXF as a plan to trace over (Wrightsoft, for one).
//
// Written as AutoCAD Release 12 DXF (AC1009), plain LINE and TEXT entities
// only, which almost every DXF reader accepts. Units are inches, the usual
// unit for architectural drawings (1 drawing unit = 1 inch), true scale.
// The drawing's y axis runs down the screen; DXF's runs up, so y is flipped.
//
// Layers:
//   WALLS    room outlines (a wall shared by two rooms is drawn once), plus
//            the floor's boundary where no room wall already runs along it
//            (outside walls of hallways and other spaces not made into rooms)
//   WINDOWS  each window: a line along the wall plus a long tick (8" each
//            side of the wall) at each end, so it stands out
//   DOORS    each door or glass door, the same way
//   OPENINGS doorways with no door
//   ROOMS    room names
//   FRAME    two half-inch marks just past the bottom-left and top-right
//            corners: Wrightsoft drops lines lying on the outer edge of
//            what it reads, so the marks make that edge, clear of the walls
import { getOutlinePoints } from '@/components/draw/unionOutline';

const LAYERS = [
  ['WALLS', 7], // white / black
  ['WINDOWS', 5], // blue: dark enough to stand out on a white sheet
  ['DOORS', 30], // orange
  ['OPENINGS', 8], // grey
  ['ROOMS', 3], // green
  ['FRAME', 8], // grey: the two corner marks
];

// A room's corners in grid cells, in wall order (the order windows and doors
// number their walls by: a plain room's walls are top, right, bottom, left).
const roomCorners = (r) => {
  if (r.polyPts?.length >= 3) return r.polyPts;
  if (r.parts?.length > 1) { const o = getOutlinePoints(r); return o?.length >= 3 ? o : null; }
  return [{ col: r.col, row: r.row }, { col: r.col + r.w, row: r.row }, { col: r.col + r.w, row: r.row + r.h }, { col: r.col, row: r.row + r.h }];
};

// Inches as feet-inches: 36 -> 3-0, 32 -> 2-8.
const ftIn = (inches) => { const t = Math.round(Number(inches) || 0); return `${Math.floor(t / 12)}-${t % 12}`; };

// A number for the file: at most three decimals, no trailing zeros.
const n = (v) => (Math.round(v * 1000) / 1000).toString();
// DXF text is plain ASCII on one line.
const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7E]/g, '').trim();

/**
 * Build the DXF text for one floor.
 * rooms: the drawing's rooms; openings: its windows and doors;
 * floorId: the floor to export; cellWidthFt / cellHeightFt: feet per grid cell;
 * boundary: the floor's boundary outlines (arrays of { col, row }), or null;
 * origin: { col, row } from dxfOrigin for all floors of one export, or null.
 * Returns { text, roomCount, boundaryCount }.
 */
export function buildFloorDxf({ rooms = [], openings = [], floorId, cellWidthFt = 1, cellHeightFt = 1, boundary = null, origin = null }) {
  let ox = 0, oy = 0;
  const ents = [];
  // Add a LINE (inches, drawing coordinates) on a layer.
  const line = (layer, x1, y1, x2, y2) => {
    ents.push('0', 'LINE', '8', layer, '10', n(x1 - ox), '20', n(oy - y1), '30', '0', '11', n(x2 - ox), '21', n(oy - y2), '31', '0');
  };
  // Add a TEXT of height h, centred on (x, y), turned rot degrees.
  const text = (layer, x, y, h, s, rot = 0) => {
    const t = clean(s);
    if (!t) return;
    // Centred on (x, y): horizontal centre (72 = 1), vertical middle (73 = 2);
    // rot in degrees, counter-clockwise, in DXF's y-up frame.
    // All text in red (color 1), whatever its layer, so it reads on a white or black screen.
    ents.push('0', 'TEXT', '8', layer, '62', '1', '10', n(x - ox), '20', n(oy - y), '30', '0', '40', n(h), '1', t,
      ...(rot ? ['50', n(rot)] : []), '72', '1', '73', '2', '11', n(x - ox), '21', n(oy - y), '31', '0');
  };
  const seen = new Set();
  // The same key for a wall whichever way round it's drawn, so a wall two
  // rooms share goes in once.
  const key = (a, b) => {
    const p = `${n(a[0])},${n(a[1])}`, q = `${n(b[0])},${n(b[1])}`;
    return p < q ? `${p}|${q}` : `${q}|${p}`;
  };
  // Room walls drawn so far, to leave out the parts of the boundary they cover.
  const wallSegs = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let roomCount = 0;
  const shown = rooms.filter((r) => r.floorId === floorId);
  // The drawing sits just off 0,0 at its lower-left corner (all coordinates
  // positive), as plans usually do: some importers (Wrightsoft) cut off what
  // lies outside the sheet they assume from the origin. `origin` (grid cells:
  // the leftmost column and the lowest row) is shared by every floor of one
  // export so the floors still stack; without it, this floor's own corner.
  const o = origin || dxfOrigin(shown, boundary);
  // Two feet in from 0,0, so the margin round the drawing is positive too.
  ox = o.col * cellWidthFt * 12 - 24;
  oy = o.row * cellHeightFt * 12 + 24;
  for (const r of shown) {
    const pts = roomCorners(r) || [];
    if (pts.length < 3) continue;
    roomCount += 1;
    // Inches.
    const P = pts.map((p) => [p.col * cellWidthFt * 12, p.row * cellHeightFt * 12]);
    // Which side of each wall is inside the room (labels go there).
    const a2 = P.reduce((acc, A, i) => { const B = P[(i + 1) % P.length]; return acc + A[0] * B[1] - B[0] * A[1]; }, 0);
    const inwardSign = a2 >= 0 ? 1 : -1;
    P.forEach((A, i) => {
      const B = P[(i + 1) % P.length];
      minX = Math.min(minX, A[0]); maxX = Math.max(maxX, A[0]);
      minY = Math.min(minY, A[1]); maxY = Math.max(maxY, A[1]);
      const k = key(A, B);
      if (!seen.has(k)) { seen.add(k); line('WALLS', A[0], A[1], B[0], B[1]); wallSegs.push([A, B]); }
      // Windows and doors on this wall (wall i runs from point i to point i+1).
      const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (!len) return;
      const ux = (B[0] - A[0]) / len, uy = (B[1] - A[1]) / len;
      for (const o of openings) {
        if (o.roomId !== r.id || o.wallIdx !== i) continue;
        const w = Math.min(len, Number(o.width) || 36);
        const t = Math.max(w / 2 / len, Math.min(1 - w / 2 / len, Number(o.t) || 0.5));
        const c = [A[0] + ux * len * t, A[1] + uy * len * t];
        const s = [c[0] - ux * w / 2, c[1] - uy * w / 2], e = [c[0] + ux * w / 2, c[1] + uy * w / 2];
        const layer = o.type === 'window' ? 'WINDOWS' : (o.doorType === 'opening' ? 'OPENINGS' : 'DOORS');
        // Inches either side of the wall line: windows long, to be seen easily.
        const tick = layer === 'WINDOWS' ? 8 : 3;
        line(layer, s[0], s[1], e[0], e[1]);
        line(layer, s[0] - uy * tick, s[1] + ux * tick, s[0] + uy * tick, s[1] - ux * tick);
        line(layer, e[0] - uy * tick, e[1] + ux * tick, e[0] + uy * tick, e[1] - ux * tick);
        // Its size beside it, inside the room, as width x height in feet-inches
        // (3-0 x 4-0), turned to read along the wall.
        const hIn = Number(o.height) || (o.type === 'window' ? 48 : 80);
        const label = layer === 'OPENINGS' ? ftIn(w) : `${ftIn(w)} x ${ftIn(hIn)}`;
        const side = inwardSign * (layer === 'WINDOWS' ? 12 : 9);
        let rot = -Math.atan2(uy, ux) * 180 / Math.PI;
        if (rot > 90) rot -= 180;
        if (rot <= -90) rot += 180;
        text(layer, c[0] - uy * side, c[1] + ux * side, 4, label, Math.round(rot * 100) / 100);
      }
    });
    // Its name at the middle of the room's box.
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const span = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const h = Math.max(4, Math.min(9, span / 12)); // text 4" to 9" tall
    text('ROOMS', cx, cy, h, r.label || 'Room');
  }
  // The boundary: each side, less the stretches a room wall already draws.
  let boundaryCount = 0;
  for (const poly of boundary || []) {
    if (!Array.isArray(poly) || poly.length < 3) continue;
    boundaryCount += 1;
    const P = poly.map((p) => [p.col * cellWidthFt * 12, p.row * cellHeightFt * 12]);
    P.forEach((A, i) => {
      const B = P[(i + 1) % P.length];
      minX = Math.min(minX, A[0]); maxX = Math.max(maxX, A[0]);
      minY = Math.min(minY, A[1]); maxY = Math.max(maxY, A[1]);
      for (const [s0, s1] of uncovered(A, B, wallSegs)) line('WALLS', s0[0], s0[1], s1[0], s1[1]);
    });
  }
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 120; maxY = 120; }
  // The drawing's extents and limits, two feet clear of the walls all round:
  // some importers (Wrightsoft among them) treat the extents as the edge of
  // the sheet and can leave out a wall lying exactly on it.
  const PAD = 24;
  // The corner marks (see FRAME above), two feet out from the drawing.
  line('FRAME', minX - PAD, maxY + PAD, minX - PAD + 0.5, maxY + PAD);
  line('FRAME', maxX + PAD - 0.5, minY - PAD, maxX + PAD, minY - PAD);

  const out = [];
  out.push('0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$EXTMIN', '10', n(minX - ox - PAD), '20', n(oy - maxY - PAD), '30', '0',
    '9', '$EXTMAX', '10', n(maxX - ox + PAD), '20', n(oy - minY + PAD), '30', '0',
    '9', '$LIMMIN', '10', n(minX - ox - PAD), '20', n(oy - maxY - PAD),
    '9', '$LIMMAX', '10', n(maxX - ox + PAD), '20', n(oy - minY + PAD),
    '0', 'ENDSEC');
  out.push('0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LTYPE', '70', '1',
    '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
    '0', 'ENDTAB',
    '0', 'TABLE', '2', 'LAYER', '70', String(LAYERS.length));
  for (const [name, color] of LAYERS) out.push('0', 'LAYER', '2', name, '70', '0', '62', String(color), '6', 'CONTINUOUS');
  out.push('0', 'ENDTAB', '0', 'ENDSEC');
  out.push('0', 'SECTION', '2', 'ENTITIES', ...ents, '0', 'ENDSEC', '0', 'EOF');
  return { text: `${out.join('\r\n')}\r\n`, roomCount, boundaryCount };
}

// The pieces of segment A-B that no segment in `segs` lies along (within half
// an inch), as [[start, end], ...]. Pieces shorter than an inch are dropped.
function uncovered(A, B, segs) {
  const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
  if (len < 1) return [];
  const ux = (B[0] - A[0]) / len, uy = (B[1] - A[1]) / len;
  const TOL = 0.5;
  const cover = [];
  for (const [C, D] of segs) {
    // Both ends of C-D on the line A-B?
    const dC = Math.abs((C[0] - A[0]) * uy - (C[1] - A[1]) * ux);
    const dD = Math.abs((D[0] - A[0]) * uy - (D[1] - A[1]) * ux);
    if (dC > TOL || dD > TOL) continue;
    const tC = (C[0] - A[0]) * ux + (C[1] - A[1]) * uy, tD = (D[0] - A[0]) * ux + (D[1] - A[1]) * uy;
    const lo = Math.max(0, Math.min(tC, tD)), hi = Math.min(len, Math.max(tC, tD));
    if (hi - lo > TOL) cover.push([lo, hi]);
  }
  cover.sort((a, b) => a[0] - b[0]);
  const out = [];
  let t = 0;
  for (const [lo, hi] of cover) {
    if (lo - t >= 1) out.push([t, lo]);
    t = Math.max(t, hi);
  }
  if (len - t >= 1) out.push([t, len]);
  return out.map(([a, b]) => [[A[0] + ux * a, A[1] + uy * a], [A[0] + ux * b, A[1] + uy * b]]);
}

// The lower-left corner (leftmost column, lowest row on screen) of the rooms
// and boundary outlines given, in grid cells: the DXF origin.
export function dxfOrigin(rooms = [], boundary = null) {
  let col = Infinity, row = -Infinity;
  for (const r of rooms || []) {
    for (const p of roomCorners(r) || []) { col = Math.min(col, p.col); row = Math.max(row, p.row); }
  }
  for (const poly of boundary || []) for (const p of poly || []) { col = Math.min(col, p.col); row = Math.max(row, p.row); }
  return Number.isFinite(col) && Number.isFinite(row) ? { col, row } : { col: 0, row: 0 };
}
