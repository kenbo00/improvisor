// DXF export of one floor of the drawing, for AutoCAD and for programs that
// import a DXF as a plan to trace over (Wrightsoft, for one).
//
// Written as AutoCAD Release 12 DXF (AC1009), plain LINE and TEXT entities
// only, which almost every DXF reader accepts. Units are inches, the usual
// unit for architectural drawings (1 drawing unit = 1 inch), true scale.
// The drawing's y axis runs down the screen; DXF's runs up, so y is flipped.
//
// Layers:
//   WALLS    room outlines (a wall shared by two rooms is drawn once)
//   WINDOWS  each window: a line along the wall plus a tick at each end
//   DOORS    each door or glass door, the same way
//   OPENINGS doorways with no door
//   ROOMS    room names and areas
import { getOutlinePoints } from '@/components/draw/unionOutline';

const LAYERS = [
  ['WALLS', 7], // white / black
  ['WINDOWS', 4], // cyan
  ['DOORS', 30], // orange
  ['OPENINGS', 8], // grey
  ['ROOMS', 3], // green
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

const n = (v) => (Math.round(v * 1000) / 1000).toString();
// DXF text is plain ASCII on one line.
const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7E]/g, '').trim();

/**
 * Build the DXF text for one floor.
 * rooms: the drawing's rooms; openings: its windows and doors;
 * floorId: the floor to export; cellWidthFt / cellHeightFt: feet per grid cell.
 * Returns { text, roomCount }.
 */
export function buildFloorDxf({ rooms = [], openings = [], floorId, cellWidthFt = 1, cellHeightFt = 1 }) {
  const ents = [];
  const line = (layer, x1, y1, x2, y2) => {
    ents.push('0', 'LINE', '8', layer, '10', n(x1), '20', n(-y1), '30', '0', '11', n(x2), '21', n(-y2), '31', '0');
  };
  const text = (layer, x, y, h, s, rot = 0) => {
    const t = clean(s);
    if (!t) return;
    // Centred on (x, y): horizontal centre (72 = 1), vertical middle (73 = 2);
    // rot in degrees, counter-clockwise, in DXF's y-up frame.
    // All text in red (color 1), whatever its layer, so it reads on a white or black screen.
    ents.push('0', 'TEXT', '8', layer, '62', '1', '10', n(x), '20', n(-y), '30', '0', '40', n(h), '1', t,
      ...(rot ? ['50', n(rot)] : []), '72', '1', '73', '2', '11', n(x), '21', n(-y), '31', '0');
  };
  const seen = new Set();
  const key = (a, b) => {
    const p = `${n(a[0])},${n(a[1])}`, q = `${n(b[0])},${n(b[1])}`;
    return p < q ? `${p}|${q}` : `${q}|${p}`;
  };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let roomCount = 0;
  const shown = rooms.filter((r) => r.floorId === floorId && !r.block);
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
      if (!seen.has(k)) { seen.add(k); line('WALLS', A[0], A[1], B[0], B[1]); }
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
        const tick = 3; // inches either side of the wall line
        line(layer, s[0], s[1], e[0], e[1]);
        line(layer, s[0] - uy * tick, s[1] + ux * tick, s[0] + uy * tick, s[1] - ux * tick);
        line(layer, e[0] - uy * tick, e[1] + ux * tick, e[0] + uy * tick, e[1] - ux * tick);
        // Its size beside it, inside the room, as width x height in feet-inches
        // (3-0 x 4-0), turned to read along the wall.
        const hIn = Number(o.height) || (o.type === 'window' ? 48 : 80);
        const label = layer === 'OPENINGS' ? ftIn(w) : `${ftIn(w)} x ${ftIn(hIn)}`;
        const side = inwardSign * 9;
        let rot = -Math.atan2(uy, ux) * 180 / Math.PI;
        if (rot > 90) rot -= 180;
        if (rot <= -90) rot += 180;
        text(layer, c[0] - uy * side, c[1] + ux * side, 4, label, Math.round(rot * 100) / 100);
      }
    });
    // Name and area at the middle of the room's box.
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const span = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const h = Math.max(4, Math.min(9, span / 12)); // text 4" to 9" tall
    let area = 0;
    P.forEach((A, i) => { const B = P[(i + 1) % P.length]; area += A[0] * B[1] - B[0] * A[1]; });
    text('ROOMS', cx, cy - h * 0.7, h, r.label || 'Room');
    text('ROOMS', cx, cy + h * 0.7, h * 0.7, `${Math.round(Math.abs(area) / 2 / 144)} sq ft`);
  }
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 120; maxY = 120; }

  const out = [];
  out.push('0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$EXTMIN', '10', n(minX), '20', n(-maxY), '30', '0',
    '9', '$EXTMAX', '10', n(maxX), '20', n(-minY), '30', '0',
    '0', 'ENDSEC');
  out.push('0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LTYPE', '70', '1',
    '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0',
    '0', 'ENDTAB',
    '0', 'TABLE', '2', 'LAYER', '70', String(LAYERS.length));
  for (const [name, color] of LAYERS) out.push('0', 'LAYER', '2', name, '70', '0', '62', String(color), '6', 'CONTINUOUS');
  out.push('0', 'ENDTAB', '0', 'ENDSEC');
  out.push('0', 'SECTION', '2', 'ENTITIES', ...ents, '0', 'ENDSEC', '0', 'EOF');
  return { text: `${out.join('\r\n')}\r\n`, roomCount };
}
