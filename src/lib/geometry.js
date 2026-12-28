// Plan geometry shared by the page and the canvas.
import { getOutlinePoints } from '@/components/draw/unionOutline';

/**
 * A room's floor area in square feet, as seen from above.
 * Uses the room's outline (any shape: rectangle, polygon or joined parts) and
 * the shoelace formula; falls back to w × h for a room with no outline.
 * cellWidthFt / cellHeightFt: feet per grid cell across and down.
 */
export function roomFootprintAreaFt(room, cellWidthFt, cellHeightFt) {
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
