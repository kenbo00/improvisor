// Plan geometry used by the drawing: room areas, unconditioned rooms,
// open-to-below areas. (Taken from Solacium Pro, without any load math.)
import { getOutlinePoints } from '@/components/draw/unionOutline';

export const isUnconditioned = (r) => !!(r && (r.unconditioned || r.floorUnconditioned));

function pointInOutline(col, row, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.row > row) !== (b.row > row)) {
      const x = a.col + ((row - a.row) / (b.row - a.row)) * (b.col - a.col);
      if (col < x) inside = !inside;
    }
  }
  return inside;
}

function outlineBBox(pts) {
  let minCol = Infinity, minRow = Infinity, maxCol = -Infinity, maxRow = -Infinity;
  for (const p of pts) {
    if (p.col < minCol) minCol = p.col;
    if (p.row < minRow) minRow = p.row;
    if (p.col > maxCol) maxCol = p.col;
    if (p.row > maxRow) maxRow = p.row;
  }
  return { minCol, minRow, maxCol, maxRow };
}

function floorIndexOf(floors, room) {
  if (!Array.isArray(floors) || !floors.length || !room?.floorId) return -1;
  return floors.findIndex((f) => f.id === room.floorId);
}

export function openBelowHostId(room, allRooms, floors) {
  if (!room?.openToBelow) return null;
  const i = floorIndexOf(floors, room);
  if (i <= 0) return null;
  const below = floors[i - 1]?.id;
  const pts = getOutlinePoints(room);
  if (!pts || pts.length < 3) return null;
  const b = outlineBBox(pts);
  let best = null, bestN = 0;
  for (const o of allRooms) {
    if (o.floorId !== below || o.id === room.id) continue;
    const op = getOutlinePoints(o);
    if (!op || op.length < 3) continue;
    let n = 0;
    const step = Math.max((b.maxCol - b.minCol), (b.maxRow - b.minRow)) / 40 || 0.25;
    for (let r = b.minRow + step / 2; r < b.maxRow; r += step) {
      for (let c = b.minCol + step / 2; c < b.maxCol; c += step) {
        if (pointInOutline(c, r, pts) && pointInOutline(c, r, op)) n++;
      }
    }
    if (n > bestN) { bestN = n; best = o.id; }
  }
  return best;
}

// Footprint (plan-view) area in ft² — the area the ceiling and floor each

export function roomFootprintAreaFt(room, cellWidthFt, cellHeightFt) {
  if (room?.block) return Math.max(0, Number(room.block.areaSqFt) || 0);
  const pts = getOutlinePoints(room);
  if (!pts || pts.length < 3) {
    return (room.w || 0) * (cellWidthFt || 1) * (room.h || 0) * (cellHeightFt || 1);
  }
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.col * q.row - q.col * p.row;
  }
  return Math.abs(a) * 0.5 * (cellWidthFt || 1) * (cellHeightFt || 1);
}

export function conditionedFloorArea(allRooms, cellWidthFt = 1, cellHeightFt = 1) {
  return (allRooms || []).filter((r) => !r.unconditionedBasement && !isUnconditioned(r) && !r.openToBelow)
    .reduce((s, r) => s + roomFootprintAreaFt(r, cellWidthFt, cellHeightFt), 0);
}

// A vaulted ceiling (drawn in 3D).
export const isVaulted = (f) => !!f && f.ceilingType !== 'partition' && !!(f.vaulted || f.ceilingType === 'cathedral');
