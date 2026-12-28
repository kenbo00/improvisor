/**
 * Room geometry helpers shared by the drawing canvas and the outdoor-unit
 * markers. Both need the same wall endpoints and marker centers, so the
 * placement math lives here once instead of being copied into each renderer.
 */

/** Ray-cast point-in-polygon (supports diagonal walls). */
export const pointInPoly = (col, row, pts) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.row > row) !== (b.row > row)) {
      const x = a.col + ((row - a.row) / (b.row - a.row)) * (b.col - a.col);
      if (col < x) inside = !inside;
    }
  }
  return inside;
};

/**
 * Endpoints of a room's wall by index (polygon vertex segment, or one of the
 * 4 bounding-box edges for a simple rect room). Combined (parts) rooms return
 * null — openings aren't supported on them.
 */
export const wallEnds = (room, wallIdx) => {
  if (Array.isArray(room.polyPts) && room.polyPts.length >= 3) {
    return { A: room.polyPts[wallIdx], B: room.polyPts[(wallIdx + 1) % room.polyPts.length] };
  }
  if (room.parts && room.parts.length > 1) return null;
  const pts = [
    { col: room.col, row: room.row },
    { col: room.col + room.w, row: room.row },
    { col: room.col + room.w, row: room.row + room.h },
    { col: room.col, row: room.row + room.h },
  ];
  return { A: pts[wallIdx], B: pts[(wallIdx + 1) % 4] };
};
