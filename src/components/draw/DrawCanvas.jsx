// DrawCanvas: The drawing canvas (SVG): grid, plan picture, rooms, openings, dimensions,
// boundary, and every pointer tool. The biggest component in the app.
import { moveSpeedFactor } from '@/lib/moveSpeed';
import { getAngleStep } from '@/lib/angleSnap';
import { getGridOpacity, onGridOpacityChange } from '@/lib/gridOpacity';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { unionOutlinePaths, unionCentroid, getOutlinePoints } from '@/components/draw/unionOutline';
import RoomLabelEditor from '@/components/draw/RoomLabelEditor';
import { roomFootprintAreaFt } from '@/lib/geometry';
import { fmtFeet, parseFtIn } from '@/lib/planUnderlay';
import { pointInPoly, wallEnds } from '@/components/draw/roomGeometry';
import DistanceReadoutCard from '@/components/draw/DistanceReadoutCard';
import { labelPoint as leftoverLabelPoint, polygonArea as leftoverArea, subtractAll } from '@/lib/polygonOps';

const CELL = 28;

// Format a cell distance as feet/inches using the canvas scale.
const fmtDist = (cells, ftPerCell) => {
  const totalIn = Math.round(cells * ftPerCell * 12);
  const ft = Math.floor(totalIn / 12);
  const inch = totalIn % 12;
  return `${ft}'-${inch}"`;
};

// Build an SVG path "d" straight from a clicked polygon — preserves diagonal
// walls instead of approximating them with axis-aligned rectangles.
const polyPath = (pts, cell) => {
  if (!pts || !pts.length) return '';
  const m = pts.map((p) => `${p.col * cell},${p.row * cell}`);
  return `M ${m[0]} L ${m.slice(1).join(' ')} Z`;
};

// A wall color: the floor's color made dark (or dark blue), so walls read
// clearly over the plan.
function darkWall(c) {
  const m = /^#([0-9a-f]{6})$/i.exec(c || '');
  if (!m) return '#1e3a8a';
  const n = parseInt(m[1], 16);
  const ch = (sh) => Math.round(((n >> sh) & 255) * 0.5).toString(16).padStart(2, '0');
  return `#${ch(16)}${ch(8)}${ch(0)}`;
}

// Area-weighted centroid of a polygon, for label placement.
const polyCentroid = (pts) => {
  let area = 0, cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    const cross = a.col * b.row - b.col * a.row;
    area += cross;
    cx += (a.col + b.col) * cross;
    cy += (a.row + b.row) * cross;
  }
  area *= 0.5;
  if (area === 0) {
    const sx = pts.reduce((s, p) => s + p.col, 0) / pts.length;
    const sy = pts.reduce((s, p) => s + p.row, 0) / pts.length;
    return { x: sx, y: sy };
  }
  return { x: cx / (6 * area), y: cy / (6 * area) };
};

/**
 * SVG grid canvas. Drag to draw rooms (snap-to-grid); tap to select rooms or
 * draw dimensions depending on the active mode. In "dimension"
 * mode, tap two parallel room edges to drop a dimension line measuring the
 * distance between them; in "select" mode, drag an existing dimension to
 * reposition it.
 */
// Text size of dimension lengths and angle readouts (both the two-wall
// Measure dimension and the toolbar's free dimension), in canvas units.
const DIM_FONT = 44;
// Dimension and angle-arc line thickness, end-tick half-length and color.
const DIM_STROKE = 7.5;
const DIM_CAP = 30;
// Arrowheads on free dimensions: length along the line, and half their width.
const DIM_ARROW_LEN = 42;
const DIM_ARROW_HALF = 15;
const DIM_COLOR = '#1e293b';


// The drawing canvas: an SVG grid with the plan picture, rooms, windows and
// doors, dimensions and the boundary, and every pointer tool (draw, select,
// stretch, measure, calibrate). It holds only the gesture in progress; the
// drawing itself lives in the page (Takeoff) and changes through the on* props.
export default function DrawCanvas({
  rooms, mode, selectedRoomId, selectedRoomIds, onToggleRoom,
  onAddRoom, onSelectRoom, onSelectRooms,
  dimensions, selectedDimensionId, onAddDimension, onSelectDimension, selectedDimensionIds, onSelectDimensions,
  onMoveDimension, onDimensionDragStart,
  angleDimensions, selectedAngleDimensionId, onAddAngleDimension, onSelectAngleDimension,
  selectedAngleDimensionIds = [], onSelectBox,
  cellWidthFt = 1, cellHeightFt = 1, onMoveRoom, onMoveRooms, onResizeRoom, onMovePolyVertex, onMoveWall, onRoomDragStart,
  onRenameRoom, onAddWallRoom, onEditWallAngle, onPickCorner = null, onExitBoundaryMode,
  gridCols = 30, gridRows = 20, snapToGrid = true, gridOn = true, zoom = 1,
  snapWidthFt = 1, snapHeightFt = 1,
  activeFloorId, floorVisibleMap = {}, notationsVisibleMap = {}, floors = [],
  activeOpening, openings = [], selectedOpeningId, selectedOpeningIds = [], onAddOpening, onSelectOpening,
  onMoveOpening, onOpeningDragStart, onOpeningContextMenu, onRoomContextMenu,
  // Pasted windows/doors not yet on a wall: [{ id, type, width, col, row, floorId, ... }].
  // Dragged onto a wall they're placed there (onPlaceLoose); dropped
  // elsewhere they stay loose (onMoveLoose).
  looseOpenings = [], selectedLooseId, onSelectLoose, onMoveLoose, onPlaceLoose,
  // A placed window/door dragged off its wall: onto another wall
  // (onRelocateOpening) or into open space, where it comes loose (onDetachOpening).
  onRelocateOpening, onDetachOpening,
  onDragSize,
  onZoom, onZoomWindowDone = null,
  // Changes when a file is opened: zoom and scroll so the whole drawing fits.
  fitRequest = 0,
  underlay = null, onCalibratePoints, onMoveUnderlay, onUnderlayDragStart,
  onAlignUnderlay, onAlignStep,
  placeRoomSize = null, onRoomSizePlaced, drawTarget = null, canvasShift = null, boundaryStopFloorId = null, alignGuides = [], onDrawExtent,
  drawingBoundary = false, floorBoundaries = {}, leftoverByFloor = {},
  // A box drawn freely (an inner boundary): no snap to the grid or to walls.
  freeDraw = false,
  editBoundary = false, onEditBoundary, onBoundaryEditStart, onBoundaryEditEnd = null, onWallDragEnd = null, onRescaleBoundarySide = null,
  roomInfo = {},
  selectedLeftover = null, onSelectLeftover,
}) {
  // Snap step in grid cells, kept fractional so a sub-cell snap resolution
  // (e.g. 6 in on a 12 in cell) lands on half-grid positions rather than
  // rounding back to a full cell. When snap is off, fall back to 1-cell steps
  // so rooms still align to the visible grid corners.
  const snapStepC = snapToGrid ? (snapWidthFt / cellWidthFt) : 1;
  const snapStepR = snapToGrid ? (snapHeightFt / cellHeightFt) : 1;
  const svgRef = useRef(null);

  // Wall-by-wall in-progress polygon. Cleared when leaving Wall mode or on Esc.
  const [wallPts, setWallPts] = useState([]);
  const [wallCursor, setWallCursor] = useState(null);
  // Edit angle: the first wall clicked, waiting for the wall it meets.
  const [anglePick, setAnglePick] = useState(null);
  useEffect(() => { if (mode !== 'angle-edit') setAnglePick(null); }, [mode]);
  useEffect(() => { if (mode !== 'wall') { setWallPts([]); onDragSize?.(null); } }, [mode, onDragSize]);
  // Report the live length of the wall segment being drawn (last placed point
  // → cursor) so the toolbar readout shows the wall length, not a bounding
  // box. Diagonals use the true Euclidean length in feet.
  useEffect(() => {
    if (mode !== 'wall') return;
    // A finished outline clears the wall-length readout.
    if (!wallPts.length) { onDragSize?.(null); return; }
    const last = wallPts[wallPts.length - 1];
    const target = wallCursor || last;
    const dCol = target.col - last.col;
    const dRow = target.row - last.row;
    if (dCol === 0 && dRow === 0) { onDragSize?.(null); return; }
    const lengthFt = Math.hypot(dCol * cellWidthFt, dRow * cellHeightFt);
    onDragSize?.({ kind: 'length', lengthFt });
  }, [mode, wallPts, wallCursor, onDragSize, cellWidthFt, cellHeightFt]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      // Nothing half-drawn: Esc puts the Room / Wall by Wall tool down.
      if ((mode === 'draw' || mode === 'wall') && !wallPts.length) { onExitBoundaryMode?.(); return; }
      // Clear the wall-by-wall in-progress polygon and the boundary-dimension
      // chain so the user has to pick a fresh start point to continue.
      setWallPts([]);
      setCalA(null);
      setCalCursor(null);
      setDimFirstPt(null);
      setFreeDimRef.current?.(null);
      setAngMeasRef.current?.((m) => (m ? { cur: m.cur } : m));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, wallPts.length, onExitBoundaryMode]);
  const setFreeDimRef = useRef(null);
  const setAngMeasRef = useRef(null);
  const wallSegsRef = useRef([]); // room walls, for the Angle tool's line picking
  const [drag, setDrag] = useState(null);
  // Plan underlay: calibration line (first point + live cursor, in cells) and
  // an in-progress move drag of the underlay image.
  const [calA, setCalA] = useState(null);
  const [calCursor, setCalCursor] = useState(null);
  const [underlayDrag, setUnderlayDrag] = useState(null);
  useEffect(() => { if (mode !== 'calibrate') { setCalA(null); setCalCursor(null); } }, [mode]);
  // Align plan to floor below: the points clicked so far, in cells —
  // [plan point, matching point below, (plan point 2, matching point 2)].
  const [alignPts, setAlignPts] = useState([]);
  // The drawing was shifted to make room at the left or top (canvas
  // stretching): scroll the view by the same amount so nothing jumps on
  // screen, and carry a room drag in progress along with it.
  useEffect(() => {
    if (!canvasShift) return;
    const { dCol, dRow } = canvasShift;
    setRoomDrag((rd) => (rd ? { ...rd, grabCol: rd.grabCol + dCol, grabRow: rd.grabRow + dRow, origCol: rd.origCol + dCol, origRow: rd.origRow + dRow } : rd));
    setResizeDrag((rz) => (rz ? { ...rz, orig: { ...rz.orig, col: rz.orig.col + dCol, row: rz.orig.row + dRow } } : rz));
    // A shape being drawn moves with the drawing.
    setDrag((d) => (d ? { ...d, startCol: d.startCol + dCol, startRow: d.startRow + dRow, col: d.col + dCol, row: d.row + dRow } : d));
    setWallPts((pts) => pts.map((q) => ({ ...q, col: q.col + dCol, row: q.row + dRow })));
    // A dimension being placed or stretched moves with it too.
    const mvq = (q) => (q ? { ...q, col: q.col + dCol, row: q.row + dRow } : q);
    setFreeDim((fd) => (fd ? { ...fd, a: mvq(fd.a), b: mvq(fd.b) } : fd));
    setBdEndpointDrag((bd) => (bd ? { ...bd, orig: { x1: bd.orig.x1 + dCol, y1: bd.orig.y1 + dRow, x2: bd.orig.x2 + dCol, y2: bd.orig.y2 + dRow } } : bd));
    requestAnimationFrame(() => {
      const svg = svgRef.current, box = svg?.parentElement;
      if (!svg || !box) return;
      const cellPx = svg.getBoundingClientRect().width / gridCols;
      box.scrollLeft += dCol * cellPx;
      box.scrollTop += dRow * cellPx;
    });
  }, [canvasShift?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // Corner handle under the pointer: { roomId, col, row } shows the room's size
  // beside it, or null.
  const [hoverCorner, setHoverCorner] = useState(null);
  // Props for a corner handle: hovering shows the room's size beside it.
  const cornerHover = (room, col, row) => ({
    'data-corner-handle': 'true',
    onPointerEnter: () => setHoverCorner({ roomId: room.id, col, row }),
    onPointerLeave: () => setHoverCorner(null),
  });
  // The browser sends no "leave" when a handle vanishes under the pointer
  // (room deselected, tool changed) or a drag starts from it, so the label
  // could stay up: it's also dropped whenever the pointer is over anything
  // that isn't a corner handle, on any press, and when the tool or selection
  // changes.
  const dropCornerHover = (e) => {
    if (!hoverCorner) return;
    if (e?.type === 'pointermove' && e.target?.closest?.('[data-corner-handle]')) return;
    setHoverCorner(null);
  };
  useEffect(() => { setHoverCorner(null); }, [mode, selectedRoomId]);
  // Where a typed-size room would land (follows the pointer), or null.
  const [placeAt, setPlaceAt] = useState(null);
  useEffect(() => { if (!placeRoomSize || mode !== 'draw') setPlaceAt(null); }, [placeRoomSize, mode]);
  useEffect(() => { if (mode !== 'underlay-align') setAlignPts([]); }, [mode]);
  useEffect(() => { onAlignStep?.(mode === 'underlay-align' ? alignPts.length : null); }, [mode, alignPts.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [roomDrag, setRoomDrag] = useState(null);
  const [resizeDrag, setResizeDrag] = useState(null);
  const [vertexDrag, setVertexDrag] = useState(null);
  const [wallDrag, setWallDrag] = useState(null);
  // Dragging a boundary corner or wall: { poly, i, kind: 'v' | 'w', lastCol, lastRow }.
  const [boundaryEdit, setBoundaryEdit] = useState(null);
  // A boundary side whose length is being typed: { poly, i, text }.
  const [sideLenEdit, setSideLenEdit] = useState(null);
  // Set one straight side of the active floor's boundary to an exact length.
  // The side's far end moves, and everything of the outline beyond it moves
  // with it, so a rectangle stays a rectangle (an L stretches the same way).
  const setBoundarySideLength = (pi, i, ft) => {
    const pts = (floorBoundaries?.[activeFloorId] || [])[pi];
    if (!pts || !(ft > 0)) return;
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const horiz = Math.abs(a.row - b.row) < 1e-6;
    const k = horiz ? 'col' : 'row';
    const cellFt = horiz ? (cellWidthFt || 1) : (cellHeightFt || 1);
    const cur = Math.abs(b[k] - a[k]);
    const delta = ft / cellFt - cur;
    if (Math.abs(delta) < 1e-9 || !cur) return;
    const dir = Math.sign(b[k] - a[k]);
    const edge = dir > 0 ? Math.max(a[k], b[k]) : Math.min(a[k], b[k]);
    const next = pts.map((q) => ((dir > 0 ? q[k] >= edge - 1e-6 : q[k] <= edge + 1e-6) ? { ...q, [k]: q[k] + dir * delta } : q));
    onBoundaryEditStart?.();
    onEditBoundary?.(pi, next);
  };
  const [dimDrag, setDimDrag] = useState(null);
  // Panning the canvas by dragging empty space (Select mode, no Shift).
  const [panDrag, setPanDrag] = useState(null);
  // Dragging a single endpoint of a boundary dimension to stretch it (Select
  // mode). `which` is 'a' (x1,y1) or 'b' (x2,y2); the other endpoint stays put.
  const [bdEndpointDrag, setBdEndpointDrag] = useState(null);
  // Dragging a placed window/door along its wall (Select mode). The opening's
  // position t (0..1 along the wall) follows the pointer's projection.
  const [openingDrag, setOpeningDrag] = useState(null);
  // A loose (pasted) window/door being dragged: where it is, and the wall
  // spot it has locked onto ({ roomId, wallIdx, t, a, b }) if any.
  const [looseDrag, setLooseDrag] = useState(null);
  // Settings ▸ Grid opacity (percent), live as the slider moves.
  const [gridOpacity, setGridOpacityState] = useState(getGridOpacity);
  useEffect(() => onGridOpacityChange(setGridOpacityState), []);
  // A newly pasted window/door can land outside the part of the canvas in
  // view; bring it into view so the paste is seen.
  const looseCount = useRef(looseOpenings.length);
  useEffect(() => {
    const grew = looseOpenings.length > looseCount.current;
    looseCount.current = looseOpenings.length;
    if (!grew) return;
    const id = looseOpenings[looseOpenings.length - 1]?.id;
    const el = id && svgRef.current?.querySelector(`[data-loose-id="${id}"]`);
    try { el?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch { /* old browser */ }
  }, [looseOpenings]);
  // An end of a selected window/door/opening being dragged to resize it:
  // { id, roomId, wallIdx, fixed } with `fixed` the other end, in grid units
  // along the wall from its first corner.
  const [openingResize, setOpeningResize] = useState(null);
  // Grab an end dot of a window/door/opening to resize it along its wall.
  const startOpeningResize = (op, end, e) => {
    e.stopPropagation(); e.preventDefault();
    const room = rooms.find((r) => r.id === op.roomId);
    const ends = room && wallEnds(room, op.wallIdx);
    if (!ends) return;
    const Lg = Math.hypot(ends.B.col - ends.A.col, ends.B.row - ends.A.row) || 1;
    const LFt = Math.hypot((ends.B.col - ends.A.col) * cellWidthFt, (ends.B.row - ends.A.row) * cellHeightFt) || 1;
    const half = ((op.width || 0) / 12 / LFt) * Lg / 2;
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    onOpeningDragStart?.();
    justSelectedOpening.current = true;
    setOpeningResize({ id: op.id, roomId: op.roomId, wallIdx: op.wallIdx, fixed: op.t * Lg - end * half });
  };
  // The two end dots of a selected opening: drag one to stretch or shrink it.
  const openingEndHandles = (op, e1, e2, toX, toY) => (
    <g>
      {[[e1, -1], [e2, 1]].map(([p, end]) => (
        <circle key={end} cx={toX(p)} cy={toY(p)} r={6} fill="#f97316" stroke="white" strokeWidth={1.5}
          style={{ cursor: 'grab' }} pointerEvents="all"
          onPointerDown={(e) => startOpeningResize(op, end, e)}
          onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} />
      ))}
    </g>
  );
  const [dimFirstPt, setDimFirstPt] = useState(null);
  // Wall segment currently hovered in Dimension mode — highlights it so the
  // builder gets feedback for which wall they'll grab before clicking.
  // Wall currently under the cursor (Select mode) — shows a compass label so
  // the software's per-wall orientation can be inspected.
  const [dimHoverSeg, setDimHoverSeg] = useState(null);
  useEffect(() => {
    if (mode !== 'dimension') setDimFirstPt(null);
  }, [mode]);
  // Scroll-wheel zoom toward the cursor. A native non-passive wheel listener
  // is required so preventDefault can stop the page from scrolling. The SVG
  // scales via width %, so after the zoom state updates we adjust the
  // container's scroll to keep the point under the cursor fixed.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !onZoom) return;
    const container = svg.parentElement;
    const handler = (e) => {
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const fx = rect.width > 0 ? (container.scrollLeft + px) / rect.width : 0;
      const fy = rect.height > 0 ? (container.scrollTop + py) / rect.height : 0;
      // Settings ▸ Movement speed scales how far each wheel notch zooms.
      const factor = Math.exp(-e.deltaY * 0.0015 * moveSpeedFactor());
      const next = Math.min(8, Math.max(0.25, zoom * factor));
      onZoom(next);
      requestAnimationFrame(() => {
        const newRect = svg.getBoundingClientRect();
        container.scrollLeft = fx * newRect.width - px;
        container.scrollTop = fy * newRect.height - py;
      });
    };
    svg.addEventListener('wheel', handler, { passive: false });
    return () => svg.removeEventListener('wheel', handler);
  }, [onZoom, zoom]);
  // Zoom window: the box being dragged, in grid cells.
  const [zoomBox, setZoomBox] = useState(null);
  useEffect(() => { if (mode !== 'zoom-window') setZoomBox(null); }, [mode]);
  // Zoom so the dragged box fills the view, centred on it.
  const zoomToBox = (b, fill = 0.95, done = true) => {
    const svg = svgRef.current, container = svg?.parentElement;
    const c0 = Math.min(b.c0, b.c1), c1 = Math.max(b.c0, b.c1), r0 = Math.min(b.r0, b.r1), r1 = Math.max(b.r0, b.r1);
    const rw = c1 - c0, rh = r1 - r0;
    if (!container || rw < 0.5 || rh < 0.5) { if (done) onZoomWindowDone?.(); return; }
    const cw = container.clientWidth, chh = container.clientHeight || cw;
    const next = Math.max(0.25, Math.min(8, fill * Math.min(gridCols / rw, (chh * gridCols) / (rh * cw))));
    onZoom?.(+next.toFixed(3));
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const ppc = svg.getBoundingClientRect().width / gridCols;
      container.scrollLeft = ((c0 + c1) / 2) * ppc - cw / 2;
      container.scrollTop = ((r0 + r1) / 2) * ppc - chh / 2;
    }));
    if (done) onZoomWindowDone?.();
  };
  // A file was opened: fit every room (all floors) in the view, centred.
  useEffect(() => {
    if (!fitRequest) return;
    const id = requestAnimationFrame(() => requestAnimationFrame(() => {
      let c0 = Infinity, r0 = Infinity, c1 = -Infinity, r1 = -Infinity;
      for (const r of rooms) {
        const pts = Array.isArray(r.polyPts) && r.polyPts.length >= 3 ? r.polyPts : getOutlinePoints(r);
        for (const p of pts || []) {
          c0 = Math.min(c0, p.col); c1 = Math.max(c1, p.col);
          r0 = Math.min(r0, p.row); r1 = Math.max(r1, p.row);
        }
      }
      if (!Number.isFinite(c0)) return;
      zoomToBox({ c0, r0, c1, r1 }, 0.85, false);
    }));
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRequest]);
  const [editingRoom, setEditingRoom] = useState(null);
  const [marquee, setMarquee] = useState(null);
  const justDraggedRoom = useRef(false);
  const justMarquee = useRef(false);
  const justPanned = useRef(false);
  const justSelectedDim = useRef(false);
  const justSelectedOpening = useRef(false);
  const justSelectedLeftover = useRef(false);
  // Window/door tool: drag a box around a window or door on the plan. The
  // outside wall that runs through the box gets the opening, as wide as the
  // part of the wall inside the box.
  const [openingBox, setOpeningBox] = useState(null);
  const justBoxedOpening = useRef(false);
  // Where the drawing cursor last locked onto a boundary or room edge, for
  // the small snap marker.
  const [snapHint, setSnapHint] = useState(null);
  useEffect(() => { if (mode !== 'draw' && mode !== 'wall') setSnapHint(null); }, [mode]);
  // Show (or hide) the snap marker, re-rendering only when it actually moves.
  const updateSnapHint = (sp) => setSnapHint((prev) => {
    const next = sp && sp.snapped ? sp : null;
    if (!next && !prev) return prev;
    if (next && prev && next.snapped === prev.snapped && next.col === prev.col && next.row === prev.row) return prev;
    return next;
  });
  const dragMoved = useRef(false);
  // Hold Space (or Shift) to pan the canvas instead of marquee-selecting — the
  // standard drag-to-pan convention in design tools. Tracked as state so the
  // cursor can switch to a grab hand while Space is held.
  const [spaceHeld, setSpaceHeld] = useState(false);
  // Ctrl (Cmd on a Mac) held: dragging anywhere moves the view, and the
  // cursor shows a hand. A Ctrl+click that doesn't move still adds a room,
  // window or door to the selection.
  const [ctrlHeld, setCtrlHeld] = useState(false);
  useEffect(() => {
    const isTyping = (e) => {
      // Check the event target first (the element actually receiving the key),
      // then fall back to activeElement — an input inside an SVG foreignObject
      // is the event target but isn't always reported as activeElement.
      const el = e?.target || document.activeElement;
      if (el) {
        const t = (el.tagName || '').toLowerCase();
        if (t === 'input' || t === 'textarea' || t === 'select' || el.isContentEditable) return true;
      }
      const a = (document.activeElement?.tagName || '').toLowerCase();
      return a === 'input' || a === 'textarea' || a === 'select';
    };
    const down = (e) => {
      if (e.code === 'Space' && !isTyping(e)) { e.preventDefault(); setSpaceHeld(true); }
      if (e.key === 'Control' || e.key === 'Meta') setCtrlHeld(true);
    };
    const up = (e) => {
      if (e.code === 'Space') setSpaceHeld(false);
      if (e.key === 'Control' || e.key === 'Meta') setCtrlHeld(false);
    };
    const blur = () => setCtrlHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, []);

  // Pointer position in grid cells, snapped to the snap resolution when snapping is on.
  const toGrid = (e) => {
    const rect = svgRef.current.getBoundingClientRect();
    const cellW = rect.width / gridCols;
    const cellH = rect.height / gridRows;
    // Snap the pointer to the nearest grid corner at the snap resolution
    // (snapStepC/R cells). This is what "snap to grid" does: a room started
    // or moved lands on the closest corner of the snap grid.
    const col = Math.round((e.clientX - rect.left) / cellW / snapStepC) * snapStepC;
    const row = Math.round((e.clientY - rect.top) / cellH / snapStepR) * snapStepR;
    return {
      col: Math.max(0, Math.min(gridCols - 1, col)),
      row: Math.max(0, Math.min(gridRows - 1, row)),
    };
  };

  // Fractional grid coords — used for smooth dimension dragging.
  const toGridFloat = (e) => {
    const rect = svgRef.current.getBoundingClientRect();
    const cellW = rect.width / gridCols;
    const cellH = rect.height / gridRows;
    const col = (e.clientX - rect.left) / cellW;
    const row = (e.clientY - rect.top) / cellH;
    return { col, row };
  };

  // Drawing snap for Room and Wall by Wall: a point near a corner of the floor
  // boundary or of a room on this floor jumps to that corner; near one of
  // their walls it lines up with the wall (x and y separately, so a room's
  // corner lands where two walls meet). Otherwise it falls on the snap grid.
  // The pull reaches about 14 screen pixels, at least half a cell.
  // The floor directly below the active one (floors run bottom → top), or null.
  const activeFloorIdx = floors.findIndex((f) => f.id === activeFloorId);
  // The floor to line up with and trace over: the one below, or for the
  // lowest floor (a basement) the one above it.
  const refFloorIdx = activeFloorIdx > 0 ? activeFloorIdx - 1 : activeFloorIdx === 0 && floors.length > 1 ? 1 : -1;
  const floorBelowId = refFloorIdx >= 0 ? floors[refFloorIdx].id : null;
  // Outlines of the floor below (its boundary and its rooms), for snapping an
  // upper floor onto it and for the dashed guide line.
  const belowOutlines = () => (floorBelowId ? [
    ...((floorBoundaries && floorBoundaries[floorBelowId]) || []).map((pts) => ({ id: null, pts, below: true })),
    ...rooms.filter((r) => r.floorId === floorBelowId).map((r) => ({ id: r.id, pts: getOutlinePoints(r), below: true })),
  ] : []);
  // What snaps: this floor's boundary and its visible rooms, each tagged with
  // its room id so a room being moved or reshaped doesn't snap to itself, then
  // the floor below (weaker, so this floor wins when both are close).
  const snapSources = () => [
    ...((floorBoundaries && floorBoundaries[activeFloorId]) || []).map((pts) => ({ id: null, pts })),
    ...rooms.filter((r) => (!activeFloorId || r.floorId === activeFloorId) && r.visible !== false
      && !(floorVisibleMap && floorVisibleMap[r.floorId] === false))
      .map((r) => ({ id: r.id, pts: getOutlinePoints(r) })),
    // The floor below: the boundary tools snap to its corners and walls; the
    // room tools only to its corners (a pull along its walls made rooms hard
    // to size).
    ...belowOutlines().map((o) => (drawingBoundary || editBoundary ? o : { ...o, cornersOnly: true })),
  ];
  // The outside line of the floor below, as segments: its boundary when it has
  // one, else every room edge that doesn't face another room on that floor
  // (inside walls drop out). Edges are walked in short steps so a wall shared
  // over only part of its length keeps the rest.
  const belowGuide = () => (floorBelowId ? outsideSegments(floorBelowId) : []);
  // A floor's outside line as segments (used for the guide and the match check).
  const outsideSegments = (fid, preferBoundary = true) => {
    const bnd = (floorBoundaries && floorBoundaries[fid]) || [];
    const toSegs = (pts) => pts.map((a, i) => [a, pts[(i + 1) % pts.length]]);
    if (preferBoundary && bnd.length) return bnd.flatMap(toSegs);
    const polys = rooms.filter((r) => r.floorId === fid).map((r) => ({ id: r.id, pts: getOutlinePoints(r) }))
      .filter((o) => o.pts.length >= 3);
    const STEP = 0.25, OFF = 0.05;
    const segs = [];
    polys.forEach(({ id, pts }) => {
      toSegs(pts).forEach(([a, b]) => {
        const len = Math.hypot(b.col - a.col, b.row - a.row);
        if (!len) return;
        const ux = (b.col - a.col) / len, uy = (b.row - a.row) / len;
        // Outward side: the side whose nearby point is outside this room.
        const mid = { col: (a.col + b.col) / 2, row: (a.row + b.row) / 2 };
        let nx = -uy, ny = ux;
        if (pointInPoly(mid.col + nx * OFF, mid.row + ny * OFF, pts)) { nx = -nx; ny = -ny; }
        const n = Math.max(1, Math.ceil(len / STEP));
        let start = null;
        for (let k = 0; k <= n; k++) {
          const t0 = (k / n) * len, t1 = ((k + 1) / n) * len;
          const tm = (t0 + t1) / 2;
          const inner = k < n && polys.some((o) => o.id !== id
            && pointInPoly(a.col + ux * tm + nx * OFF, a.row + uy * tm + ny * OFF, o.pts));
          const keep = k < n && !inner;
          if (keep && start == null) start = t0;
          if (!keep && start != null) {
            segs.push([{ col: a.col + ux * start, row: a.row + uy * start }, { col: a.col + ux * t0, row: a.row + uy * t0 }]);
            start = null;
          }
        }
      });
    });
    return segs;
  };
  // Distance weight for the floor below's outlines: they must be this much
  // closer than this floor's to win the snap.
  const BELOW_SNAP_WEIGHT = 1.15;
  // Parts of this floor's outside line (its boundary and its rooms' outside
  // walls) that lie exactly on the floor below's outside line: drawn green so
  // it's easy to see the upper floor matches the wall below.
  const matchingSegments = () => {
    if (!floorBelowId) return [];
    const guide = belowGuide();
    if (!guide.length) return [];
    const mine = [...outsideSegments(activeFloorId, true), ...outsideSegments(activeFloorId, false)];
    const TOL = 0.02;
    const out = [];
    mine.forEach(([a, b]) => {
      const len = Math.hypot(b.col - a.col, b.row - a.row);
      if (len < TOL) return;
      const ux = (b.col - a.col) / len, uy = (b.row - a.row) / len;
      // Distance of a point from this segment's line, and its position along it.
      const off = (p) => Math.abs((p.col - a.col) * uy - (p.row - a.row) * ux);
      const along = (p) => (p.col - a.col) * ux + (p.row - a.row) * uy;
      guide.forEach(([c, d]) => {
        if (off(c) > TOL || off(d) > TOL) return;
        const t0 = Math.max(0, Math.min(along(c), along(d)));
        const t1 = Math.min(len, Math.max(along(c), along(d)));
        if (t1 - t0 < 0.1) return;
        out.push([{ col: a.col + ux * t0, row: a.row + uy * t0 }, { col: a.col + ux * t1, row: a.row + uy * t1 }]);
      });
    });
    return out;
  };
  // How far the snap reaches (see below).
  const snapReach = () => {
    const rect = svgRef.current.getBoundingClientRect();
    const cellPx = rect.width / gridCols || 1;
    // About 20 screen pixels, but never more than 6 inches of real distance
    // (zoomed out or on a fine grid, 20 px can be a foot or more and pulled
    // rooms off the size being drawn), and at least half a snap step.
    const maxCells = 0.5 / Math.min(cellWidthFt || 1, cellHeightFt || 1);
    return Math.max(snapStepC / 2, Math.min(20 / cellPx, maxCells));
  };

  // Drawing snap: lock onto a nearby boundary/room corner, else line up with
  // nearby walls (x and y separately), else the grid.
  // The point a drawn box goes to: snapped (smartSnap), or exactly at the
  // pointer when drawing freely.
  const drawPoint = (e) => (freeDraw ? { ...toGridFloat(e), snapped: null } : smartSnap(e));
  const smartSnap = (e, excludeIds = []) => {
    const raw = toGridFloat(e);
    const base = toGrid(e);
    // Holding Alt turns the pull to walls and corners off: grid snap only.
    if (e.altKey) return { col: base.col, row: base.row, snapped: null };
    const thr = snapReach();
    let bestV = null, bestVd = thr, bestVBelow = false;
    let xLock = null, xd = thr, yLock = null, yd = thr, xBelow = false, yBelow = false;
    let diag = null, diagD = thr, diagBelow = false;
    snapSources().forEach(({ id, pts: poly, below, cornersOnly }) => {
      if (id && excludeIds.includes(id)) return;
      if (!Array.isArray(poly) || poly.length < 3) return;
      const w = below ? BELOW_SNAP_WEIGHT : 1;
      poly.forEach((a, i) => {
        const b = poly[(i + 1) % poly.length];
        const dv = Math.hypot(raw.col - a.col, raw.row - a.row) * w;
        if (dv < bestVd) { bestVd = dv; bestV = a; bestVBelow = !!below; }
        if (cornersOnly) return;
        const vertical = Math.abs(a.col - b.col) < 1e-6;
        const horizontal = Math.abs(a.row - b.row) < 1e-6;
        if (vertical) {
          const lo = Math.min(a.row, b.row) - thr, hi = Math.max(a.row, b.row) + thr;
          const d = Math.abs(raw.col - a.col) * w;
          if (raw.row >= lo && raw.row <= hi && d < xd) { xd = d; xLock = a.col; xBelow = !!below; }
        } else if (horizontal) {
          const lo = Math.min(a.col, b.col) - thr, hi = Math.max(a.col, b.col) + thr;
          const d = Math.abs(raw.row - a.row) * w;
          if (raw.col >= lo && raw.col <= hi && d < yd) { yd = d; yLock = a.row; yBelow = !!below; }
        } else {
          const dx = b.col - a.col, dy = b.row - a.row;
          const t = Math.max(0, Math.min(1, ((raw.col - a.col) * dx + (raw.row - a.row) * dy) / (dx * dx + dy * dy)));
          const q = { col: a.col + t * dx, row: a.row + t * dy };
          const d = Math.hypot(raw.col - q.col, raw.row - q.row) * w;
          if (d < diagD) { diagD = d; diag = q; diagBelow = !!below; }
        }
      });
    });
    let out;
    if (bestV) out = { col: bestV.col, row: bestV.row, snapped: 'corner', below: bestVBelow };
    else if (xLock != null || yLock != null) {
      out = { col: xLock ?? base.col, row: yLock ?? base.row, snapped: 'wall', below: (xLock != null && xBelow) || (yLock != null && yBelow) };
    } else if (diag) out = { col: diag.col, row: diag.row, snapped: 'wall', below: diagBelow };
    else out = { col: base.col, row: base.row, snapped: null };
    return out;
  };

  // Wall by Wall: the next corner. A corner or wall nearby wins (smartSnap);
  // otherwise a wall heading within 5 degrees of a multiple of 15 (15, 30,
  // 45, 60, 75...) locks to it, its length to the inch. Alt: no snapping.
  // Shift: straight across or up and down only.
  const ANGLE_SNAP_DEG = 15, ANGLE_PULL_DEG = 5;
  // Where the next corner of Wall by Wall goes for pointer event e.
  const wallPoint = (e) => {
    const sp = smartSnap(e);
    const last = wallPts[wallPts.length - 1];
    // Shift: straight across or straight up and down from the last corner.
    if (last && e.shiftKey) {
      const raw = toGridFloat(e);
      const across = Math.abs((raw.col - last.col) * cellWidthFt) >= Math.abs((raw.row - last.row) * cellHeightFt);
      return across
        ? { col: sp.col, row: last.row, snapped: 'axis', angle: sp.col >= last.col ? 0 : 180 }
        : { col: last.col, row: sp.row, snapped: 'axis', angle: sp.row <= last.row ? 90 : 270 };
    }
    if (!last || e.altKey || sp.snapped === 'corner') return { ...sp, angle: null };
    const raw = toGridFloat(e);
    const dx = (raw.col - last.col) * cellWidthFt, dy = (raw.row - last.row) * cellHeightFt;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.25) return { ...sp, angle: null };
    const head = ((Math.atan2(-dy, dx) * 180 / Math.PI) + 360) % 360;
    const lock = Math.round(head / ANGLE_SNAP_DEG) * ANGLE_SNAP_DEG;
    if (Math.abs(head - lock) > ANGLE_PULL_DEG) return { ...sp, angle: null };
    // Straight across or up and down: the grid (and walls) already line it up.
    if (lock % 90 === 0) return { ...sp, angle: lock % 360 };
    const th = lock * Math.PI / 180;
    const lenFt = Math.round(dist * Math.cos((head - lock) * Math.PI / 180) * 12) / 12;
    return {
      col: last.col + (lenFt * Math.cos(th)) / cellWidthFt,
      row: last.row - (lenFt * Math.sin(th)) / cellHeightFt,
      snapped: 'angle', angle: lock % 360,
    };
  };

  // The guide and the green matches only change with the rooms and boundaries,
  // so they are worked out once per change rather than on every pointer move.
  const guideSegs = useMemo(() => belowGuide(), [rooms, floorBoundaries, floorBelowId]); // eslint-disable-line react-hooks/exhaustive-deps
  const matchSegs = useMemo(() => matchingSegments(), [rooms, floorBoundaries, floorBelowId, activeFloorId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Align-plan target: the floor below's nearest corner within reach (a wider
  // reach than drawing, since a corner is what's wanted), else the nearest
  // point on one of its walls, else the pointer itself.
  const snapToBelow = (e) => {
    const raw = toGridFloat(e);
    const thr = snapReach() * 1.5;
    let best = null, bestD = thr, wall = null, wallD = thr;
    belowOutlines().forEach(({ pts }) => pts.forEach((a, i) => {
      const b = pts[(i + 1) % pts.length];
      const dv = Math.hypot(raw.col - a.col, raw.row - a.row);
      if (dv < bestD) { bestD = dv; best = a; }
      const dx = b.col - a.col, dy = b.row - a.row, L2 = dx * dx + dy * dy;
      if (!L2) return;
      const t = Math.max(0, Math.min(1, ((raw.col - a.col) * dx + (raw.row - a.row) * dy) / L2));
      const q = { col: a.col + t * dx, row: a.row + t * dy };
      const d = Math.hypot(raw.col - q.col, raw.row - q.row);
      if (d < wallD) { wallD = d; wall = q; }
    }));
    return best ? { col: best.col, row: best.row } : (wall || raw);
  };

  // Moving rooms: nudge the move so a wall of the moved room(s) lands on a
  // parallel wall of the boundary or another room when it comes within reach.
  const alignMove = (movingIds, dCol, dRow) => {
    const thr = snapReach();
    const moving = rooms.filter((r) => movingIds.includes(r.id));
    const vEdges = [], hEdges = [];
    snapSources().forEach(({ id, pts }) => {
      if (id && movingIds.includes(id)) return;
      pts.forEach((a, i) => {
        const b = pts[(i + 1) % pts.length];
        if (Math.abs(a.col - b.col) < 1e-6) vEdges.push({ x: a.col, lo: Math.min(a.row, b.row), hi: Math.max(a.row, b.row) });
        else if (Math.abs(a.row - b.row) < 1e-6) hEdges.push({ y: a.row, lo: Math.min(a.col, b.col), hi: Math.max(a.col, b.col) });
      });
    });
    let adjX = 0, bestX = thr, adjY = 0, bestY = thr;
    moving.forEach((r) => {
      const pts = getOutlinePoints(r).map((q) => ({ col: q.col + dCol, row: q.row + dRow }));
      pts.forEach((a, i) => {
        const b = pts[(i + 1) % pts.length];
        if (Math.abs(a.col - b.col) < 1e-6) {
          const lo = Math.min(a.row, b.row), hi = Math.max(a.row, b.row);
          vEdges.forEach((ed) => {
            if (ed.hi < lo - thr || ed.lo > hi + thr) return;
            const d = ed.x - a.col;
            if (Math.abs(d) < bestX) { bestX = Math.abs(d); adjX = d; }
          });
        } else if (Math.abs(a.row - b.row) < 1e-6) {
          const lo = Math.min(a.col, b.col), hi = Math.max(a.col, b.col);
          hEdges.forEach((ed) => {
            if (ed.hi < lo - thr || ed.lo > hi + thr) return;
            const d = ed.y - a.row;
            if (Math.abs(d) < bestY) { bestY = Math.abs(d); adjY = d; }
          });
        }
      });
    });
    return { dCol: dCol + adjX, dRow: dRow + adjY };
  };

  // Find the nearest corner of another room (excluding excludeId) for vertex
  // snapping during Edit Points, so an outer room's corner can be pulled to an
  // inner room's corner. Returns { room, cornerIdx, corner } or null.
  const findSnapCorner = (pt, excludeId) => {
    // Within the snap reach, and only rooms on the dragged room's floor.
    const threshold = snapReach();
    const floorId = rooms.find((r) => r.id === excludeId)?.floorId;
    let best = null, bestDist = threshold;
    rooms.forEach((room) => {
      if (room.id === excludeId) return;
      if (floorId && room.floorId !== floorId) return;
      if (floorVisibleMap && floorVisibleMap[room.floorId] === false) return;
      const corners = Array.isArray(room.polyPts) && room.polyPts.length >= 3
        ? room.polyPts.map((p) => ({ col: p.col, row: p.row }))
        : getOutlinePoints(room);
      corners.forEach((c, idx) => {
        const dist = Math.hypot(c.col - pt.col, c.row - pt.row);
        if (dist < bestDist) { bestDist = dist; best = { room, cornerIdx: idx, corner: { col: c.col, row: c.row } }; }
      });
    });
    return best;
  };

  // Does segment (x1,y1)-(x2,y2) intersect the axis-aligned rect
  // [rx1,rx2] x [ry1,ry2]? (Liang–Barsky.) Used so a marquee box can grab
  // boundary dimensions whose line crosses the selection rectangle.
  const segIntersectsRect = (x1, y1, x2, y2, rx1, ry1, rx2, ry2) => {
    const dx = x2 - x1, dy = y2 - y1;
    let t0 = 0, t1 = 1;
    const p = [-dx, dx, -dy, dy];
    const q = [x1 - rx1, rx2 - x1, y1 - ry1, ry2 - y1];
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) {
        if (q[i] < 0) return false;
      } else {
        const r = q[i] / p[i];
        if (p[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
        else { if (r < t0) return false; if (r < t1) t1 = r; }
      }
    }
    return t0 <= t1;
  };

  // Drop one boundary-dimension segment and advance the chain. Each segment is
  // axis-aligned (horizontal or vertical) between grid corners so its endpoints
  // are grid corners the next segment can chain from. The chain ends when a
  // segment lands back on the origin, closing the boundary.
  // ── Free dimension tool (toolbar) ──────────────────────────────────────
  // Press, drag and release: one dimension from where the press was to where
  // it's released, at any angle; holding Shift keeps it horizontal or
  // vertical. Ends snap to other dimensions' ends and to room corners and
  // walls, so dimensions can be laid end to end around a house (and turned
  // into a room with Measure ▸ Dimensions → Room).
  const [freeDim, setFreeDim] = useState(null); // { a, b } in cells while dragging
  setFreeDimRef.current = setFreeDim;
  // Where the press that started the measurement was (screen px), and whether
  // the first click was let go in place: then the line follows the pointer and
  // the next click ends it (click, move, click). Press-drag-release still works.
  const freeDimPress = useRef(null);
  // The point under the pointer while the tool is on but not dragging, so a
  // snap onto a dimension's end shows before the press.
  const [freeHover, setFreeHover] = useState(null);
  // Ends of every dimension on this floor: what the tool snaps to first.
  const dimEnds = (excludeId = null) => (dimensions || [])
    .filter((d) => d.id !== excludeId && (!activeFloorId || !d.floorId || d.floorId === activeFloorId))
    .flatMap((d) => [{ col: d.x1, row: d.y1 }, { col: d.x2, row: d.y2 }]);
  // A pressed, dragged or hovered point: the nearest dimension end within
  // about 20 screen pixels ({ ..., end: true }), else the usual snap (room
  // corners and walls, the grid).
  const dimPoint = (e, excludeId = null) => {
    const raw = toGridFloat(e);
    const rect = svgRef.current.getBoundingClientRect();
    const cellPx = rect.width / gridCols || 1;
    const thr = Math.max(snapReach() * 1.5, 20 / cellPx);
    let best = null, bestD = thr;
    dimEnds(excludeId).forEach((q) => {
      const dd = Math.hypot(q.col - raw.col, q.row - raw.row);
      if (dd < bestD) { bestD = dd; best = q; }
    });
    if (best) return { col: best.col, row: best.row, end: true };
    const sp = smartSnap(e);
    return { col: sp.col, row: sp.row, end: false, corner: sp.snapped === 'corner' };
  };
  // The far end with Shift held: straight across or straight down.
  // Otherwise the dimension turns in steps (Settings: 1 to 5 degrees; its
  // length to the inch),
  // unless its end is on another dimension's end or a corner, or Alt is held.
  const lockAxis = (a, b, shift, e = null) => {
    if (shift) return Math.abs(b.col - a.col) >= Math.abs(b.row - a.row) ? { col: b.col, row: a.row, end: false } : { col: a.col, row: b.row, end: false };
    if (b.end || b.corner || e?.altKey) return b;
    const raw = e ? toGridFloat(e) : b;
    const dx = (raw.col - a.col) * cellWidthFt, dy = (raw.row - a.row) * cellHeightFt;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.25) return b;
    const step = getAngleStep() * Math.PI / 180; // Settings > Dimension angle snap
    const th = Math.round(Math.atan2(dy, dx) / step) * step;
    const lenFt = Math.round(dist * Math.cos(Math.atan2(dy, dx) - th) * 12) / 12;
    return { col: a.col + (lenFt * Math.cos(th)) / cellWidthFt, row: a.row + (lenFt * Math.sin(th)) / cellHeightFt, end: false };
  };
  useEffect(() => { if (mode !== 'boundary-dimension') { setFreeHover(null); setFreeDim(null); freeDimPress.current = null; } }, [mode]);

  // Angle (Measure): click one line (a wall or a dimension), then the line it
  // meets, then move to the corner you want measured and click to place the
  // arc there. { l1?, l2?, hover?, cur } while the tool is on.
  const [angMeas, setAngMeas] = useState(null);
  setAngMeasRef.current = setAngMeas;
  useEffect(() => { if (mode !== 'angle-measure') setAngMeas(null); }, [mode]);

  // Lines the Angle tool can pick: room walls, dimensions and traced
  // boundaries on this floor. Each is { a, b } in cells.
  const angleLines = () => {
    const out = [];
    wallSegsRef.current.forEach((sg) => out.push({ a: sg.a, b: sg.b }));
    (dimensions || []).forEach((d) => {
      if (activeFloorId && d.floorId && d.floorId !== activeFloorId) return;
      out.push({ a: { col: d.x1, row: d.y1 }, b: { col: d.x2, row: d.y2 } });
    });
    ((floorBoundaries && floorBoundaries[activeFloorId]) || []).forEach((pts) => {
      (pts || []).forEach((p, i) => { const q = pts[(i + 1) % pts.length]; if (q) out.push({ a: p, b: q }); });
    });
    return out.filter((l) => Math.hypot(l.b.col - l.a.col, l.b.row - l.a.row) > 0.01);
  };
  // The line nearest the pointer, within about 14 screen pixels.
  const lineUnder = (e) => {
    const p = toGridFloat(e);
    const rect = svgRef.current.getBoundingClientRect();
    const cellPx = rect.width / gridCols || 1;
    let best = null, bestD = 14 / cellPx;
    angleLines().forEach((l) => {
      const dx = l.b.col - l.a.col, dy = l.b.row - l.a.row;
      const t = Math.max(0, Math.min(1, ((p.col - l.a.col) * dx + (p.row - l.a.row) * dy) / (dx * dx + dy * dy)));
      const d = Math.hypot(l.a.col + t * dx - p.col, l.a.row + t * dy - p.row);
      if (d < bestD) { bestD = d; best = l; }
    });
    return best;
  };
  // Where two lines (extended) cross, and which of the four corners there the
  // pointer is in: { v, a, b, r } with a and b one cell along each side of
  // that corner and r the arc radius (pointer distance). Null if parallel.
  const angleSector = (l1, l2, cur) => {
    const d1x = l1.b.col - l1.a.col, d1y = l1.b.row - l1.a.row;
    const d2x = l2.b.col - l2.a.col, d2y = l2.b.row - l2.a.row;
    const den = d1x * d2y - d1y * d2x;
    const n1 = Math.hypot(d1x, d1y), n2 = Math.hypot(d2x, d2y);
    if (Math.abs(den) / (n1 * n2) < 0.02) return null; // (nearly) parallel
    const t = ((l2.a.col - l1.a.col) * d2y - (l2.a.row - l1.a.row) * d2x) / den;
    const v = { col: l1.a.col + t * d1x, row: l1.a.row + t * d1y };
    const u1 = { col: d1x / n1, row: d1y / n1 }, u2 = { col: d2x / n2, row: d2y / n2 };
    const cx = cur.col - v.col, cy = cur.row - v.row;
    // cur - v = x*u1 + y*u2: the signs pick the corner.
    const det = u1.col * u2.row - u1.row * u2.col;
    const x = (cx * u2.row - cy * u2.col) / det, y = (u1.col * cy - u1.row * cx) / det;
    const s1 = x < 0 ? -1 : 1, s2 = y < 0 ? -1 : 1;
    return {
      v,
      a: { col: v.col + s1 * u1.col, row: v.row + s1 * u1.row },
      b: { col: v.col + s2 * u2.col, row: v.row + s2 * u2.row },
      r: Math.max(0.5, Math.hypot(cx, cy)),
    };
  };

  // A measured angle: its two sides, an arc between them and the angle in
  // degrees (the smaller angle, 0-180, in real feet so unequal cell sizes
  // read right).
  const angleMark = (v, a, b, { selected = false, preview = false, rCells = null, ext = null } = {}) => {
    const vx = v.col * CELL, vy = v.row * CELL;
    const ax = a.col * CELL, ay = a.row * CELL, bx = b.col * CELL, by = b.row * CELL;
    const la = Math.hypot(ax - vx, ay - vy), lb = Math.hypot(bx - vx, by - vy);
    if (la < 1 || lb < 1) return null;
    const ta = Math.atan2(ay - vy, ax - vx), tb = Math.atan2(by - vy, bx - vx);
    let d = tb - ta;
    while (d <= -Math.PI) d += 2 * Math.PI;
    while (d > Math.PI) d -= 2 * Math.PI;
    const fa = Math.atan2((a.row - v.row) * cellHeightFt, (a.col - v.col) * cellWidthFt);
    const fb = Math.atan2((b.row - v.row) * cellHeightFt, (b.col - v.col) * cellWidthFt);
    let deg = Math.abs(((fb - fa) * 180) / Math.PI) % 360;
    if (deg > 180) deg = 360 - deg;
    // Placed by picking two lines: the arc sits where it was dropped and no
    // sides are drawn (the lines are already there).
    const r = rCells ? rCells * CELL : Math.max(50, Math.min(140, 0.45 * Math.min(la, lb)));
    const sx = vx + r * Math.cos(ta), sy = vy + r * Math.sin(ta);
    const ex = vx + r * Math.cos(tb), ey = vy + r * Math.sin(tb);
    const mid = ta + d / 2;
    // The label sits past the arc, further out on a narrow angle so it clears the sides.
    const off = r + DIM_FONT * (Math.abs(d) < 0.8 ? 1.6 : 1.1);
    const tx = vx + off * Math.cos(mid), ty = vy + off * Math.sin(mid);
    const stroke = selected || preview ? 'hsl(var(--accent))' : DIM_COLOR;
    const label = `${Math.round(deg * 10) / 10}°`;
    return (
      <>
        {!rCells && <line x1={vx} y1={vy} x2={ax} y2={ay} stroke={stroke} strokeWidth={DIM_STROKE} strokeOpacity={0.7} />}
        {!rCells && <line x1={vx} y1={vy} x2={bx} y2={by} stroke={stroke} strokeWidth={DIM_STROKE} strokeOpacity={0.7} />}
        {/* Where the arc lands past the end of a line: a thin extension
            line from that line out to the arc, as on a drawing. */}
        {rCells && (ext || []).map((l, i) => {
          if (!l) return null;
          const ux = i === 0 ? Math.cos(ta) : Math.cos(tb), uy = i === 0 ? Math.sin(ta) : Math.sin(tb);
          const along = (q) => (q.col * CELL - vx) * ux + (q.row * CELL - vy) * uy;
          const reach = Math.max(along(l.a), along(l.b));
          if (reach >= r - 1) return null;
          const s0 = Math.max(0, reach);
          return <line key={`x${i}`} x1={vx + s0 * ux} y1={vy + s0 * uy} x2={vx + (r + 12) * ux} y2={vy + (r + 12) * uy}
            stroke={stroke} strokeWidth={DIM_STROKE * 0.5} strokeDasharray="10 8" />;
        })}
        <path d={`M ${sx} ${sy} A ${r} ${r} 0 0 ${d > 0 ? 1 : 0} ${ex} ${ey}`} fill="none" stroke={stroke} strokeWidth={DIM_STROKE + 1} />
        {/* Arrowheads at both ends of the arc, pointing at the lines (outside
            the arc, pointing in, when the arc is too short for them). */}
        {(() => {
          const sg = d > 0 ? 1 : -1;
          const inside = r * Math.abs(d) > 2.5 * DIM_ARROW_LEN;
          return [[sx, sy, ta, -sg], [ex, ey, tb, sg]].map(([px, py, th, k], i) => {
            // Direction the arrow points: along the arc, toward its end.
            let ux = k * -Math.sin(th), uy = k * Math.cos(th);
            if (!inside) { ux = -ux; uy = -uy; }
            const nx = -uy, ny = ux;
            const bx0 = px - ux * DIM_ARROW_LEN, by0 = py - uy * DIM_ARROW_LEN;
            return (
              <polygon key={`aa${i}`} fill={stroke}
                points={`${px},${py} ${bx0 + nx * DIM_ARROW_HALF},${by0 + ny * DIM_ARROW_HALF} ${bx0 - nx * DIM_ARROW_HALF},${by0 - ny * DIM_ARROW_HALF}`} />
            );
          });
        })()}
        {/* A wide clear stroke on the arc so it is easy to click. */}
        <path d={`M ${sx} ${sy} A ${r} ${r} 0 0 ${d > 0 ? 1 : 0} ${ex} ${ey}`} fill="none" stroke="transparent" strokeWidth={16} />
        <text x={tx} y={ty} fontSize={DIM_FONT} fontWeight={600} textAnchor="middle" dominantBaseline="central"
              fill={selected || preview ? 'hsl(var(--accent))' : 'hsl(var(--foreground))'}
              style={{ paintOrder: 'stroke', stroke: 'hsl(var(--card))', strokeWidth: 8, strokeLinejoin: 'round' }}>{label}</text>
      </>
    );
  };

  // 'draw' creates a room rectangle.
  const onPointerDown = (e) => {
    if (mode === 'select') {
      // While a window/door tool is active, a drag draws a box around the
      // window/door on the plan; a plain click on a highlighted wall still
      // drops a default-size one there.
      if (activeOpening) {
        if (e.button !== 0 || spaceHeld) return;
        // Pointer capture waits until the mouse really moves (below), so a
        // plain click still reaches the highlighted wall under it.
        const p = toGridFloat(e);
        setOpeningBox({ startCol: p.col, startRow: p.row, col: p.col, row: p.row, sx: e.clientX, sy: e.clientY, ex: e.clientX, ey: e.clientY });
        return;
      }
      // A press on a dimension (justSelectedDim) is that dimension's: don't
      // start a pan or Select box that would swallow it.
      if (justSelectedDim.current) return;
      // Dragging empty space draws a marquee (rubber-band) box-select over the
      // rooms; hold Space (or Shift) to pan the scrollable canvas instead.
      if (e.shiftKey || spaceHeld) {
        const container = svgRef.current?.parentElement;
        if (container) {
          try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
          setPanDrag({ startX: e.clientX, startY: e.clientY, scrollLeft: container.scrollLeft, scrollTop: container.scrollTop });
          dragMoved.current = false;
        }
        return;
      }
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
      const { col, row } = toGridFloat(e);
      setMarquee({ startCol: col, startRow: row, col, row });
      return;
    }
    if (mode === 'angle-measure') {
      if (e.button !== 0 || spaceHeld) return;
      e.preventDefault();
      const m = angMeas || {};
      // Third click: place the arc in the corner the pointer is in.
      if (m.l1 && m.l2) {
        const sec = angleSector(m.l1, m.l2, toGridFloat(e));
        if (sec) onAddAngleDimension?.({ ...sec, l1: m.l1, l2: m.l2 });
        setAngMeas({ cur: toGridFloat(e) });
        return;
      }
      const l = lineUnder(e);
      if (!l) return;
      if (!m.l1) { setAngMeas({ l1: l, cur: toGridFloat(e) }); onSelectAngleDimension?.(null); return; }
      const same = (p, q) => Math.hypot(p.col - q.col, p.row - q.row) < 1e-3;
      if ((same(l.a, m.l1.a) && same(l.b, m.l1.b)) || (same(l.a, m.l1.b) && same(l.b, m.l1.a))) return;
      // A line parallel to the first one has no corner with it.
      if (!angleSector(m.l1, l, toGridFloat(e))) return;
      setAngMeas({ l1: m.l1, l2: l, cur: toGridFloat(e) });
      return;
    }
    if (mode === 'boundary-dimension') {
      if (e.button !== 0 || spaceHeld) return;
      // Stop the browser from starting its own drag or text selection, which
      // cancels the pointer mid-drag.
      e.preventDefault();
      // Second click of click, move, click: end the measurement here.
      if (freeDim && freeDimPress.current?.armed) {
        const b = lockAxis(freeDim.a, dimPoint(e), e.shiftKey, e);
        const a0 = freeDim.a;
        setFreeDim(null);
        freeDimPress.current = null;
        if (Math.hypot(b.col - a0.col, b.row - a0.row) > 0.05) {
          onAddDimension?.({ x1: a0.col, y1: a0.row, x2: b.col, y2: b.row, boundary: true });
        }
        return;
      }
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
      freeDimPress.current = { x: e.clientX, y: e.clientY, armed: false };
      const a = dimPoint(e);
      setFreeDim({ a, b: a });
      setFreeHover(null);
      // Starting a new dimension lets go of the one made before it.
      onSelectDimension?.(null);
      return;
    }
    if (mode !== 'draw') return;
    // Room tool with a typed size: one click places the room, its top-left
    // corner at the (snapped) click.
    if (placeRoomSize) {
      const sp = smartSnap(e);
      onAddRoom({ col: sp.col, row: sp.row, w: placeRoomSize.w, h: placeRoomSize.h });
      // One room per typed size: clear the size so the next click draws normally.
      onRoomSizePlaced?.();
      return;
    }
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    const sp = drawPoint(e);
    updateSnapHint(sp);
    setDrag({ startCol: sp.col, startRow: sp.row, col: sp.col, row: sp.row });
  };

  // Press on a room: select it (Ctrl/Cmd toggles) and start a move drag.
  const onRoomPointerDown = (room, e) => {
    if (mode !== 'select' && mode !== 'edit-points') return;
    e.stopPropagation();
    if (mode === 'edit-points') {
      if (e.metaKey || e.ctrlKey) { onToggleRoom?.(room.id); return; }
      onSelectRoom(room.id);
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      justDraggedRoom.current = true;
      onToggleRoom?.(room.id);
      return;
    }
    // If the grabbed room is part of an active multi-selection (the primary
    // selectedRoomId OR any Ctrl-added room), keep the group so the whole
    // selection moves together; otherwise select just this room.
    const allSel = new Set([selectedRoomId, ...(selectedRoomIds || [])].filter(Boolean));
    const inGroup = allSel.has(room.id) && allSel.size > 1;
    if (!inGroup) onSelectRoom(room.id);
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    const { col, row } = toGrid(e);
    setRoomDrag({ roomId: room.id, grabCol: col, grabRow: row, origCol: room.col, origRow: room.row });
    dragMoved.current = false;
    if (onRoomDragStart) onRoomDragStart();
  };

  // Press on a dimension: select it and start dragging it sideways.
  const onDimensionPointerDown = (d, e) => {
    e.stopPropagation();
    // Keep the browser from starting its own drag, which cancels ours after
    // the first move (the dimension looked locked in place).
    const canDrag = mode === 'select' || mode === 'dimension';
    if (canDrag) e.preventDefault();
    onSelectDimension?.(d.id);
    // Prevent the SVG click handler (which fires after pointer-up) from
    // clearing the selection we just made.
    justSelectedDim.current = true;
    // Drag in Select, and with the Dimension tool (to slide the one just
    // placed); in other modes the click just selects the dimension so it can
    // be deleted without switching tools.
    if (!canDrag) return;
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    const { col, row } = toGridFloat(e);
    setDimDrag({ id: d.id, grabCol: col, grabRow: row, orig: { x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2 } });
    dragMoved.current = false;
    if (onDimensionDragStart) onDimensionDragStart();
  };

  // Grab a boundary dimension endpoint handle (Select mode) so the user can
  // drag that endpoint along the dimension's axis, stretching it longer or
  // shorter. Snaps to grid corners; the other endpoint stays fixed.
  const onBoundaryEndpointDown = (d, which, e) => {
    e.stopPropagation();
    e.preventDefault();
    onSelectDimension?.(d.id);
    justSelectedDim.current = true;
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    setBdEndpointDrag({ id: d.id, which, orig: { x1: d.x1, y1: d.y1, x2: d.x2, y2: d.y2 } });
    dragMoved.current = false;
    if (onDimensionDragStart) onDimensionDragStart();
  };

  // Grab a placed window/door to drag it along its wall (Select mode). The
  // opening is selected first so Delete targets it; pointer capture on the
  // SVG lets onPointerMove reproject the pointer onto the wall and update t.
  // Two presses on the same window/door within 400 ms open its dialog. The
  // browser's own dblclick can't be used: grabbing the opening for dragging
  // sends that event to the canvas instead.
  const lastOpeningPress = useRef({ id: null, at: 0 });
  // Press on a window/door: select it (Ctrl/Cmd adds to the selection) and start
  // sliding it along its wall.
  const onOpeningPointerDown = (op, e) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    // Keep the browser from starting its own drag, which cancels ours after
    // the first move.
    e.preventDefault();
    // Ctrl/Cmd adds this window or door to the selection (or takes it out),
    // keeping rooms and other openings selected. No drag starts.
    if (e.metaKey || e.ctrlKey) {
      justSelectedOpening.current = true;
      onSelectOpening?.(op.id, false, true);
      return;
    }
    const now = Date.now();
    const again = lastOpeningPress.current.id === op.id && now - lastOpeningPress.current.at < 400;
    lastOpeningPress.current = { id: op.id, at: again ? 0 : now };
    if (again) {
      justSelectedOpening.current = true;
      onSelectOpening?.(op.id, true);
      return;
    }
    onSelectOpening?.(op.id, false, false);
    justSelectedOpening.current = true;
    if (mode !== 'select') return;
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    setOpeningDrag({ id: op.id, roomId: op.roomId, wallIdx: op.wallIdx, type: op.type, width: op.width });
    dragMoved.current = false;
    if (onOpeningDragStart) onOpeningDragStart();
  };


  // Capture-phase handler on the SVG: if the pointer is near a dimension line,
  // grab it (select + start drag) and stop propagation so the room rect beneath
  // never steals the grab. Selection works in any mode so a dimension can be
  // deleted without first switching to Select; dragging still requires Select.
  // Calibration point in cells. The scale line is always horizontal or
  // vertical (whichever way it's mostly going), so a printed dimension
  // string is measured squarely without holding Shift.
  const calPoint = (e) => {
    const p = toGridFloat(e);
    if (calA) {
      const dx = Math.abs(p.col - calA.col) * cellWidthFt;
      const dy = Math.abs(p.row - calA.row) * cellHeightFt;
      return dx >= dy ? { col: p.col, row: calA.row } : { col: calA.col, row: p.row };
    }
    return p;
  };

  // Capture-phase press on the canvas: panning (Space/middle button) and grabbing
  // things drawn under rooms take priority over the room underneath.
  // Right-click on a room opens its properties with any tool on (the rooms
  // only catch it themselves with Select). Not mid-wall or while picking.
  const onPlanContextMenu = (e) => {
    if (mode === 'select' || (mode === 'wall' && wallPts.length)) return;
    const { col, row } = toGridFloat(e);
    const inside = (rm) => {
      if (Array.isArray(rm.polyPts) && rm.polyPts.length >= 3) return pointInPoly(col, row, rm.polyPts);
      if (rm.parts && rm.parts.length > 1) return rm.parts.some((rc) => col >= rc.col && col < rc.col + rc.w && row >= rc.row && row < rc.row + rc.h);
      return col >= rm.col && col < rm.col + rm.w && row >= rm.row && row < rm.row + rm.h;
    };
    const hit = [...rooms].reverse().find((rm) => (rm.floorId || activeFloorId) === activeFloorId && !rm.openToBelow && inside(rm));
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    const allSel = new Set([selectedRoomId, ...(selectedRoomIds || [])].filter(Boolean));
    if (!(allSel.has(hit.id) && allSel.size > 1)) onSelectRoom(hit.id);
    onRoomContextMenu?.(hit, e);
  };
  // Runs before any element's own pointer-down handler.
  const onSvgPointerDownCapture = (e) => {
    // A fresh press: forget an earlier dimension press whose click never came
    // (after dragging a dimension or its end there is no click to clear it),
    // which otherwise stopped the next Select box from starting. A press on a
    // dimension sets it again just after this, in its own handler.
    justSelectedDim.current = false;
    dropCornerHover(e);
    // Ctrl/Cmd + drag moves the view, over rooms or not.
    // The press goes no further; if the pointer is let go without moving,
    // it counts as a Ctrl+click on the room, window or door under it
    // (handled on release).
    // Not while placing a window or door: Ctrl+V on a copied window turns
    // that tool on, and Ctrl is often still held for the click on the wall.
    if ((e.ctrlKey || e.metaKey) && e.button === 0 && !activeOpening) {
      e.stopPropagation();
      e.preventDefault();
      const t = e.target;
      const roomEl = t?.closest?.('[data-room-id]');
      const opEl = t?.closest?.('[data-opening-id]');
      let toggle = null;
      if (opEl) toggle = { kind: 'opening', id: opEl.getAttribute('data-opening-id') };
      else if (roomEl && (mode === 'select' || mode === 'edit-points')) toggle = { kind: 'room', id: roomEl.getAttribute('data-room-id') };
      else if (mode === 'draw' && (drawTarget === 'auto' || drawTarget === 'auto-stairs')) {
        // Auto Room: Ctrl+click a room drawn on this floor to add it to the
        // selection (to Combine it with others) without leaving the tool.
        const { col, row } = toGridFloat(e);
        const hit = [...rooms].reverse().find((rm) => (rm.floorId || activeFloorId) === activeFloorId && rm.visible !== false && !rm.openToBelow
          && pointInPoly(col, row, getOutlinePoints(rm) || []));
        if (hit) toggle = { kind: 'room', id: hit.id };
      }
      try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
      const container = svgRef.current?.parentElement;
      setPanDrag({ startX: e.clientX, startY: e.clientY, scrollLeft: container?.scrollLeft ?? 0, scrollTop: container?.scrollTop ?? 0, toggle });
      dragMoved.current = false;
      return;
    }
    // Zoom window: the press starts the box, whatever is under it.
    if (mode === 'zoom-window' && e.button === 0) {
      e.stopPropagation();
      e.preventDefault();
      try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
      const p = toGridFloat(e);
      setZoomBox({ c0: p.col, r0: p.row, c1: p.col, r1: p.row });
      return;
    }
    if (mode === 'calibrate' && spaceHeld) {
      // Space + drag pans mid-measurement without placing a point.
      e.stopPropagation();
      try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
      const container = svgRef.current?.parentElement;
      setPanDrag({ startX: e.clientX, startY: e.clientY, scrollLeft: container?.scrollLeft ?? 0, scrollTop: container?.scrollTop ?? 0 });
      dragMoved.current = false;
      return;
    }
    if (mode === 'calibrate') {
      e.stopPropagation();
      const p = calPoint(e);
      if (!calA) { setCalA(p); setCalCursor(p); return; }
      if (Math.hypot(p.col - calA.col, p.row - calA.row) < 0.05) return;
      onCalibratePoints?.(
        { x: calA.col * cellWidthFt, y: calA.row * cellHeightFt },
        { x: p.col * cellWidthFt, y: p.row * cellHeightFt },
      );
      setCalA(null);
      setCalCursor(null);
      return;
    }
    if (mode === 'underlay-align' && underlay) {
      // Two clicks: a point on this floor's plan, then the same point on the
      // floor below.
      e.stopPropagation();
      const step = alignPts.length;
      const p = step % 2 === 1 ? snapToBelow(e) : toGridFloat(e);
      const next = [...alignPts, p];
      const ft = (q) => ({ x: q.col * cellWidthFt, y: q.row * cellHeightFt });
      // One pair: the plan moves so the first point lands on the second (it
      // never rescales; the scale is set once, with Scale, and copied to the
      // other floors' sheets).
      if (next.length === 2) {
        onAlignUnderlay?.({ from: ft(next[0]), to: ft(next[1]) });
        setAlignPts([]);
        return;
      }
      setAlignPts(next);
      return;
    }
    if (mode === 'underlay-move' && underlay) {
      e.stopPropagation();
      try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
      const p = toGridFloat(e);
      setUnderlayDrag({ startCol: p.col, startRow: p.row, xFt: underlay.xFt, yFt: underlay.yFt });
      onUnderlayDragStart?.();
      return;
    }
    // Hand (Pan) tool: dragging anywhere on the canvas pans the view. Handled
    // in the capture phase with stopPropagation so rooms/units/dimensions
    // beneath the pointer never steal the drag.
    if (mode === 'pan') {
      e.stopPropagation();
      try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
      const container = svgRef.current?.parentElement;
      setPanDrag({ startX: e.clientX, startY: e.clientY, scrollLeft: container?.scrollLeft ?? 0, scrollTop: container?.scrollTop ?? 0 });
      dragMoved.current = false;
      return;
    }
  };

  // Press on a room's resize handle: start a resize drag from that edge/corner.
  const onResizeHandleDown = (room, edge, e) => {
    e.stopPropagation();
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    setResizeDrag({ roomId: room.id, edge, orig: { col: room.col, row: room.row, w: room.w, h: room.h } });
    dragMoved.current = false;
    if (onRoomDragStart) onRoomDragStart();
  };

  // Grab a wall-by-wall polygon vertex handle so the user can drag that single
  // corner, reshaping the room while keeping every other vertex fixed.
  const onVertexHandleDown = (room, idx, e) => {
    e.stopPropagation();
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    // The room's shape when grabbed: every move is worked out from it, so a
    // cut-out made along the way doesn't compound on the next move.
    const basePts = (Array.isArray(room.polyPts) && room.polyPts.length >= 3 ? room.polyPts : getOutlinePoints(room))
      .map((q) => ({ col: q.col, row: q.row }));
    setVertexDrag({ roomId: room.id, idx, basePts });
    dragMoved.current = false;
    if (onRoomDragStart) onRoomDragStart();
  };

  // Grab a wall's midpoint (center edit point) in Edit Points mode so the
  // entire wall translates with the pointer, resizing the room along that side.
  const onWallHandleDown = (room, wallIdx, e) => {
    e.stopPropagation();
    try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
    const { col, row } = toGrid(e);
    // Where the wall started and where the pointer grabbed it: the wall
    // follows the pointer from there, so an off-grid wall can still land on
    // the grid or in line with another room's wall.
    const pts = Array.isArray(room.polyPts) && room.polyPts.length >= 3 ? room.polyPts : getOutlinePoints(room);
    const a0 = pts[wallIdx];
    const raw0 = toGridFloat(e);
    setWallDrag({ roomId: room.id, wallIdx, lastCol: col, lastRow: row, startCol: a0?.col, startRow: a0?.row, rawCol: raw0.col, rawRow: raw0.row });
    dragMoved.current = false;
    if (onRoomDragStart) onRoomDragStart();
  };

  // Pointer moves: update whichever drag or preview is in progress.
  const onPointerMove = (e) => {
    if (zoomBox) {
      const p = toGridFloat(e);
      setZoomBox((b) => (b ? { ...b, c1: p.col, r1: p.row } : b));
      return;
    }
    if (mode === 'calibrate' && !panDrag) { if (calA) setCalCursor(calPoint(e)); return; }
    if (openingBox) {
      if (!openingBox.captured && Math.hypot(e.clientX - openingBox.sx, e.clientY - openingBox.sy) >= 6) {
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
        openingBox.captured = true;
      }
      const p = toGridFloat(e);
      setOpeningBox((b) => (b ? { ...b, col: p.col, row: p.row, ex: e.clientX, ey: e.clientY } : b));
      return;
    }
    if (underlayDrag) {
      const p = toGridFloat(e);
      onMoveUnderlay?.(
        underlayDrag.xFt + (p.col - underlayDrag.startCol) * cellWidthFt,
        underlayDrag.yFt + (p.row - underlayDrag.startRow) * cellHeightFt,
      );
      return;
    }
    if (mode === 'wall') {
      const sp = wallPoint(e);
      if (sp.snapped !== 'angle' && sp.snapped !== 'axis') updateSnapHint(sp);
      setWallCursor({ col: sp.col, row: sp.row, angle: sp.angle });
      // Wall by Wall heading for an edge stretches the canvas too.
      if (wallPts.length) onDrawExtent?.({ minC: sp.col, minR: sp.row, maxC: sp.col, maxR: sp.row });
    }
    if (mode === 'angle-measure') {
      const cur = toGridFloat(e);
      const picking = !(angMeas?.l1 && angMeas?.l2);
      const hover = picking ? lineUnder(e) : null;
      setAngMeas((m) => ({ ...(m || {}), cur, hover }));
      if (angMeas?.l2) onDrawExtent?.({ minC: cur.col, minR: cur.row, maxC: cur.col, maxR: cur.row });
    }
    if (mode === 'boundary-dimension' && !freeDim) setFreeHover(dimPoint(e));
    if (mode === 'boundary-dimension' && freeDim) {
      const b = lockAxis(freeDim.a, dimPoint(e), e.shiftKey, e);
      setFreeDim({ a: freeDim.a, b });
      onDrawExtent?.({ minC: Math.min(freeDim.a.col, b.col), minR: Math.min(freeDim.a.row, b.row), maxC: Math.max(freeDim.a.col, b.col), maxR: Math.max(freeDim.a.row, b.row) });
    }
    if (panDrag) {
      // Scroll the canvas container so the content follows the pointer —
      // drag right moves the view right (scrollLeft decreases).
      const dx = e.clientX - panDrag.startX;
      const dy = e.clientY - panDrag.startY;
      const container = svgRef.current?.parentElement;
      if (container) {
        // Settings ▸ Movement speed: 1:1 at the middle setting.
        const k = moveSpeedFactor();
        container.scrollLeft = panDrag.scrollLeft - dx * k;
        container.scrollTop = panDrag.scrollTop - dy * k;
      }
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragMoved.current = true;
      return;
    }
    if (marquee) {
      const nm = toGridFloat(e);
      if (Math.abs(nm.col - marquee.startCol) > 0.001 || Math.abs(nm.row - marquee.startRow) > 0.001) dragMoved.current = true;
      setMarquee((m) => (m ? { ...m, ...nm } : m));
      return;
    }
    if (openingResize) {
      const { col, row } = toGridFloat(e);
      const room = rooms.find((r) => r.id === openingResize.roomId);
      const ends = room && wallEnds(room, openingResize.wallIdx);
      if (!ends) return;
      const { A, B } = ends;
      const Lg = Math.hypot(B.col - A.col, B.row - A.row) || 1;
      const ftPer = Math.hypot((B.col - A.col) * cellWidthFt, (B.row - A.row) * cellHeightFt) / Lg || 1;
      let sAt = ((col - A.col) * (B.col - A.col) + (row - A.row) * (B.row - A.row)) / Lg;
      sAt = Math.max(0, Math.min(Lg, sAt));
      // Close to a corner of the wall: right to it. Else whole inches.
      if (sAt * ftPer < 0.5) sAt = 0; else if ((Lg - sAt) * ftPer < 0.5) sAt = Lg;
      const f = openingResize.fixed;
      let len = Math.abs(sAt - f) * ftPer * 12;
      if (sAt !== 0 && sAt !== Lg) len = Math.round(len);
      len = Math.max(12, len);
      const dir = sAt >= f ? 1 : -1;
      const s2 = Math.max(0, Math.min(Lg, f + dir * (len / 12 / ftPer)));
      const width = Math.round(Math.abs(s2 - f) * ftPer * 12 * 100) / 100;
      const t = (f + s2) / 2 / Lg;
      const cur = (openings || []).find((o) => o.id === openingResize.id);
      if (cur && (Math.abs(cur.t - t) > 1e-4 || Math.abs((cur.width || 0) - width) > 0.01)) { dragMoved.current = true; onMoveOpening?.(openingResize.id, t, width); }
      return;
    }
    if (looseDrag) {
      const p = toGridFloat(e);
      const col = p.col - looseDrag.grabCol, row = p.row - looseDrag.grabRow;
      // Lock onto the nearest wall it can go on.
      const snap = wallSnapAt(looseDrag.width, col, row);
      dragMoved.current = true;
      setLooseDrag((ld) => ld && { ...ld, col, row, snap });
      return;
    }
    if (openingDrag) {
      const { col, row } = toGridFloat(e);
      const room = rooms.find((r) => r.id === openingDrag.roomId);
      if (!room) return;
      const ends = wallEnds(room, openingDrag.wallIdx);
      if (!ends) return;
      const { A, B } = ends;
      const dx = B.col - A.col, dy = B.row - A.row;
      const L2 = dx * dx + dy * dy || 1;
      let t = ((col - A.col) * dx + (row - A.row) * dy) / L2;
      const cur = (openings || []).find((o) => o.id === openingDrag.id);
      // Keep the whole of it on the wall.
      const LFt = Math.hypot(dx * cellWidthFt, dy * cellHeightFt) || 1;
      // Still by its own wall: slide along it. Pulled away from it: lock
      // onto another wall it can go on (turning to match), or come off into
      // open space; either happens on release.
      const rect = svgRef.current.getBoundingClientRect();
      const reach = Math.max(1.5 / (cellWidthFt || 1), 20 / (rect.width / gridCols || 1));
      const L = Math.sqrt(L2);
      const off = Math.abs((col - A.col) * dy - (row - A.row) * dx) / L;
      if (off < reach && t > -0.02 && t < 1.02) {
        const half = Math.min(0.5, ((cur?.width || 0) / 12 / LFt) / 2);
        t = Math.max(half, Math.min(1 - half, t));
        if (cur && Math.abs(t - cur.t) > 0.001) dragMoved.current = true;
        if (openingDrag.away) setOpeningDrag((od) => od && { ...od, away: null });
        onMoveOpening?.(openingDrag.id, t);
        return;
      }
      const snap = wallSnapAt(cur?.width, col, row, (sg) => sg.room.id === openingDrag.roomId && sg.wallIdx === openingDrag.wallIdx);
      dragMoved.current = true;
      setOpeningDrag((od) => od && { ...od, away: { col, row, snap } });
      return;
    }
    if (dimDrag) {
      const { col, row } = toGridFloat(e);
      const dCol = col - dimDrag.grabCol;
      const dRow = row - dimDrag.grabRow;
      if (Math.abs(dCol) > 0.01 || Math.abs(dRow) > 0.01) dragMoved.current = true;
      const o = dimDrag.orig;
      const clamp = (v, max) => Math.max(0, Math.min(max, v));
      // Constrain the drag to the perpendicular axis: a vertical dimension
      // (between two horizontal edges) only slides sideways so its endpoints
      // stay pinned to the edges it was measured between; a horizontal
      // dimension only slides up/down for the same reason.
      const isVert = Math.abs(o.x2 - o.x1) < 0.001 && Math.abs(o.y2 - o.y1) > 0.001;
      const isHorz = Math.abs(o.y2 - o.y1) < 0.001 && Math.abs(o.x2 - o.x1) > 0.001;
      // Snap the sliding dimension to endpoints of other dimensions: a vertical
      // dim slides sideways, so snap its x to another endpoint whose y matches
      // one of its ends; a horizontal dim slides up/down, so snap its y to
      // another endpoint whose x matches one of its ends.
      const otherEps = (dimensions || [])
        .filter((d) => d.id !== dimDrag.id)
        .flatMap((d) => [{ col: d.x1, row: d.y1 }, { col: d.x2, row: d.y2 }]);
      const snapR = 0.5;
      let nx1, ny1, nx2, ny2;
      if (isVert) {
        let x = clamp(o.x1 + dCol, gridCols);
        const matchEp = otherEps.find((p) =>
          (Math.abs(p.row - o.y1) < 0.001 || Math.abs(p.row - o.y2) < 0.001) &&
          Math.abs(p.col - x) < snapR
        );
        if (matchEp) x = matchEp.col;
        nx1 = x; nx2 = x; ny1 = o.y1; ny2 = o.y2;
      } else if (isHorz) {
        let y = clamp(o.y1 + dRow, gridRows);
        const matchEp = otherEps.find((p) =>
          (Math.abs(p.col - o.x1) < 0.001 || Math.abs(p.col - o.x2) < 0.001) &&
          Math.abs(p.row - y) < snapR
        );
        if (matchEp) y = matchEp.row;
        nx1 = o.x1; nx2 = o.x2; ny1 = y; ny2 = y;
      } else {
        nx1 = clamp(o.x1 + dCol, gridCols); ny1 = clamp(o.y1 + dRow, gridRows);
        nx2 = clamp(o.x2 + dCol, gridCols); ny2 = clamp(o.y2 + dRow, gridRows);
      }
      onMoveDimension?.(dimDrag.id, nx1, ny1, nx2, ny2);
      return;
    }
    if (bdEndpointDrag) {
      // Drag a free dimension's end anywhere: it snaps to other dimensions'
      // ends and room corners, turns in the angle-snap steps about its other
      // end (Shift: straight across or up and down; Alt: any angle).
      const o = bdEndpointDrag.orig;
      const fixed = bdEndpointDrag.which === 'a' ? { col: o.x2, row: o.y2 } : { col: o.x1, row: o.y1 };
      const p = lockAxis(fixed, dimPoint(e, bdEndpointDrag.id), e.shiftKey, e);
      if (Math.hypot(p.col - fixed.col, p.row - fixed.row) < 0.05) return;
      const [nx1, ny1, nx2, ny2] = bdEndpointDrag.which === 'a' ? [p.col, p.row, o.x2, o.y2] : [o.x1, o.y1, p.col, p.row];
      dragMoved.current = true;
      onMoveDimension?.(bdEndpointDrag.id, nx1, ny1, nx2, ny2);
      // Heading for an edge stretches the canvas, as when placing one.
      onDrawExtent?.({ minC: Math.min(nx1, nx2), minR: Math.min(ny1, ny2), maxC: Math.max(nx1, nx2), maxR: Math.max(ny1, ny2) });
      return;
    }
    if (boundaryEdit) {
      const { col, row } = toGrid(e);
      const pts = (floorBoundaries?.[activeFloorId] || [])[boundaryEdit.poly];
      if (!pts) return;
      const { i, kind } = boundaryEdit;
      let next = null;
      if (kind === 'v') {
        if (pts[i].col !== col || pts[i].row !== row) next = pts.map((q, j) => (j === i ? { col, row } : q));
      } else {
        // A wall moves straight out or in, both its ends together.
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const horiz = Math.abs(a.row - b.row) < 1e-6;
        const dC = horiz ? 0 : col - boundaryEdit.lastCol, dR = horiz ? row - boundaryEdit.lastRow : 0;
        if (dC || dR) next = pts.map((q, j) => (j === i || j === (i + 1) % pts.length ? { col: q.col + dC, row: q.row + dR } : q));
      }
      if (next) { dragMoved.current = true; onEditBoundary?.(boundaryEdit.poly, next); }
      setBoundaryEdit((be) => (be ? { ...be, lastCol: col, lastRow: row } : be));
      return;
    }
    if (wallDrag) {
      const { col, row } = toGrid(e);
      const room = rooms.find((r) => r.id === wallDrag.roomId);
      const pts = room && (Array.isArray(room.polyPts) && room.polyPts.length >= 3 ? room.polyPts : getOutlinePoints(room));
      const cur = pts?.[wallDrag.wallIdx];
      let dCol, dRow;
      if (cur && wallDrag.startCol != null) {
        // The wall's spot for this pointer position, on the snap grid (the
        // page then lines it up with walls within half a foot).
        const raw = toGridFloat(e);
        const onGrid = (v, step) => (snapToGrid && !e.altKey ? Math.round(v / step) * step : v);
        dCol = onGrid(wallDrag.startCol + raw.col - wallDrag.rawCol, snapStepC) - cur.col;
        dRow = onGrid(wallDrag.startRow + raw.row - wallDrag.rawRow, snapStepR) - cur.row;
      } else {
        dCol = col - wallDrag.lastCol;
        dRow = row - wallDrag.lastRow;
      }
      if (Math.abs(dCol) < 1e-9) dCol = 0;
      if (Math.abs(dRow) < 1e-9) dRow = 0;
      if (dCol !== 0 || dRow !== 0) dragMoved.current = true;
      if (onMoveWall && (dCol || dRow)) onMoveWall(wallDrag.roomId, wallDrag.wallIdx, dCol, dRow);
      setWallDrag((wd) => (wd ? { ...wd, lastCol: col, lastRow: row } : wd));
      return;
    }
    if (vertexDrag) {
      // While dragging, the room keeps its shape; only the corner point (and a
      // dashed preview) follows the pointer. The change is made on release.
      const { col, row } = toGrid(e);
      // Another room's corner is looked for at the pointer itself (not the
      // grid-snapped point), so corners off the grid are found too. The corner
      // the drag started on doesn't count: it is usually shared with the
      // other room, and grabbing it must not cut anything.
      const start = vertexDrag.basePts?.[vertexDrag.idx];
      let snap = findSnapCorner(toGridFloat(e), vertexDrag.roomId);
      if (snap && start && Math.hypot(snap.corner.col - start.col, snap.corner.row - start.row) < 1e-3) snap = null;
      let target;
      if (snap) {
        // Dropped here, the other room is cut out of this one: preview the
        // result when it leaves one piece.
        const innerPts = Array.isArray(snap.room.polyPts) && snap.room.polyPts.length >= 3 ? snap.room.polyPts : getOutlinePoints(snap.room);
        const pieces = subtractAll([vertexDrag.basePts], [innerPts]);
        target = { col: snap.corner.col, row: snap.corner.row, subtractRoomId: snap.room.id, preview: pieces.length === 1 ? pieces[0] : null };
      } else {
        // Otherwise the corner lines up with a nearby boundary or room wall.
        const sp = smartSnap(e, [vertexDrag.roomId]);
        target = {
          col: Math.max(0, Math.min(gridCols - 1, sp.snapped ? sp.col : col)),
          row: Math.max(0, Math.min(gridRows - 1, sp.snapped ? sp.row : row)),
        };
      }
      setVertexDrag((v) => (v ? { ...v, target } : v));
      dragMoved.current = true;
      return;
    }
    if (resizeDrag) {
      // Snap off: the edge goes exactly where it's dragged, no pull to walls.
      const free = !snapToGrid;
      const { col, row } = free ? toGridFloat(e) : toGrid(e);
      const o = resizeDrag.orig;
      const eHas = (d) => resizeDrag.edge.includes(d);
      // A dragged edge near a boundary or room wall lands on it.
      const sp = free ? { snapped: null } : smartSnap(e, [resizeDrag.roomId]);
      const thr = snapReach();
      const raw = toGridFloat(e);
      const snapX = sp.snapped && Math.abs(sp.col - raw.col) < thr ? sp.col : null;
      const snapY = sp.snapped && Math.abs(sp.row - raw.row) < thr ? sp.row : null;
      let left = eHas('w') ? (snapX ?? col) : o.col;
      let right = eHas('e') ? (snapX ?? col + 1) : o.col + o.w;
      let top = eHas('n') ? (snapY ?? row) : o.row;
      let bottom = eHas('s') ? (snapY ?? row + 1) : o.row + o.h;
      if (free) { if (eHas('e')) right = col; if (eHas('s')) bottom = row; }
      if (right - left < 1) { if (eHas('e')) right = left + 1; else left = right - 1; }
      if (bottom - top < 1) { if (eHas('s')) bottom = top + 1; else top = bottom - 1; }
      // Past the left/top edge is passed through: the page stretches the canvas.
      if (onResizeRoom) onResizeRoom(resizeDrag.roomId, left, top, right - left, bottom - top);
      // Report the live size so the toolbar's large W×H readout shows while
      // resizing a rect room — the same box that appears during creation.
      onDragSize?.({ wCells: right - left, hCells: bottom - top });
      dragMoved.current = true;
      return;
    }
    if (roomDrag) {
      const { col, row } = toGrid(e);
      const dCol = col - roomDrag.grabCol;
      const dRow = row - roomDrag.grabRow;
      if (dCol !== 0 || dRow !== 0) dragMoved.current = true;
      const groupIds = (selectedRoomIds && selectedRoomIds.includes(roomDrag.roomId) && selectedRoomIds.length > 1) ? selectedRoomIds : null;
      // Line the moved room's walls up with nearby walls. Rooms are stored at
      // their original spot during the drag math, so offset from there.
      const room0 = rooms.find((r) => r.id === roomDrag.roomId);
      const cur = room0 ? { col: room0.col - roomDrag.origCol, row: room0.row - roomDrag.origRow } : { col: 0, row: 0 };
      const al = alignMove(groupIds || [roomDrag.roomId], dCol - cur.col, dRow - cur.row);
      const fd = { col: al.dCol + cur.col, row: al.dRow + cur.row };
      if (groupIds && onMoveRooms) onMoveRooms(groupIds, roomDrag.roomId, roomDrag.origCol + fd.col, roomDrag.origRow + fd.row);
      else if (onMoveRoom) onMoveRoom(roomDrag.roomId, roomDrag.origCol + fd.col, roomDrag.origRow + fd.row);
      return;
    }
    if (!drag) {
      if (mode === 'draw') {
        const sp = drawPoint(e);
        updateSnapHint(sp);
        if (placeRoomSize) setPlaceAt({ col: sp.col, row: sp.row });
      }
      return;
    }
    const sp = drawPoint(e);
    updateSnapHint(sp);
    const snapped = { ...drag, col: sp.col, row: sp.row };
    setDrag(snapped);
    // A shape drawn toward an edge stretches the canvas as it goes.
    onDrawExtent?.({
      minC: Math.min(drag.startCol, sp.col), minR: Math.min(drag.startRow, sp.row),
      maxC: Math.max(drag.startCol, sp.col), maxR: Math.max(drag.startRow, sp.row),
    });
    // Report the live drag size so the toolbar can show a large readout.
    onDragSize?.({
      wCells: Math.abs(snapped.col - snapped.startCol),
      hCells: Math.abs(snapped.row - snapped.startRow),
    });
  };

  // The outside wall running furthest through a box, and how much of it is
  // inside (Liang–Barsky clip of each wall to the box).
  const wallInBox = (box) => {
    const c1 = Math.min(box.startCol, box.col), c2 = Math.max(box.startCol, box.col);
    const r1 = Math.min(box.startRow, box.row), r2 = Math.max(box.startRow, box.row);
    let best = null;
    outsideWalls.forEach((seg) => {
      const dx = seg.b.col - seg.a.col, dy = seg.b.row - seg.a.row;
      let t0 = 0, t1 = 1;
      const clip = (pp, qq) => {
        if (Math.abs(pp) < 1e-12) return qq >= 0;
        const r = qq / pp;
        if (pp < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
        else { if (r < t0) return false; if (r < t1) t1 = r; }
        return true;
      };
      if (!clip(-dx, seg.a.col - c1) || !clip(dx, c2 - seg.a.col) || !clip(-dy, seg.a.row - r1) || !clip(dy, r2 - seg.a.row)) return;
      if (t1 <= t0) return;
      const lenFt = Math.hypot(dx * cellWidthFt, dy * cellHeightFt) * (t1 - t0);
      if (!best || lenFt > best.lenFt) best = { seg, t0, t1, lenFt };
    });
    return best;
  };

  // Pointer released: finish whichever drag is in progress.
  const onPointerUp = (e) => {
    if (zoomBox) {
      const b = zoomBox;
      setZoomBox(null);
      justDraggedRoom.current = true;
      zoomToBox(b);
      return;
    }
    if (openingBox) {
      const b = openingBox;
      setOpeningBox(null);
      // A plain click (no real drag) is left to the wall's own click.
      if (Math.hypot(b.ex - b.sx, b.ey - b.sy) < 6) return;
      justBoxedOpening.current = true;
      const hit = wallInBox(b);
      if (!hit || hit.lenFt * 12 < 6) return;
      onAddOpening?.({
        roomId: hit.seg.room.id, wallIdx: hit.seg.wallIdx, t: (hit.t0 + hit.t1) / 2,
        type: activeOpening, width: Math.round(hit.lenFt * 12),
      });
      return;
    }
    if (underlayDrag) { setUnderlayDrag(null); return; }
    if (panDrag) {
      // A Ctrl press let go without moving: add/remove what was under it.
      if (!dragMoved.current && panDrag.toggle) {
        const { kind, id } = panDrag.toggle;
        if (kind === 'room') onToggleRoom?.(id);
        else onSelectOpening?.(id, false, true);
      }
      justPanned.current = true;
      setPanDrag(null);
      return;
    }
    if (freeDim) {
      const { a, b } = freeDim;
      // Let go where it was pressed: a click, so wait for the second click.
      const pr = freeDimPress.current;
      if (pr && !pr.armed && e && Math.hypot(e.clientX - pr.x, e.clientY - pr.y) < 6) {
        pr.armed = true;
        try { if (e) svgRef.current.releasePointerCapture(e.pointerId); } catch { /* not captured */ }
        return;
      }
      if (pr?.armed) return;
      freeDimPress.current = null;
      setFreeDim(null);
      if (Math.hypot(b.col - a.col, b.row - a.row) > 0.05) {
        onAddDimension?.({ x1: a.col, y1: a.row, x2: b.col, y2: b.row, boundary: true });
      }
      return;
    }
    if (marquee) {
      const c1 = Math.min(marquee.startCol, marquee.col);
      const c2 = Math.max(marquee.startCol, marquee.col);
      const r1 = Math.min(marquee.startRow, marquee.row);
      const r2 = Math.max(marquee.startRow, marquee.row);
      const hits = rooms.filter((rm) => {
        if (floorVisibleMap && floorVisibleMap[rm.floorId] === false) return false;
        return rm.col < c2 && rm.col + rm.w > c1 && rm.row < r2 && rm.row + rm.h > r1;
      }).map((rm) => rm.id);
      // The box also takes every dimension it crosses and every angle it
      // touches that is showing on the canvas, so all of it can be deleted at
      // once. (Any shown one counts, not only the active floor's: a drawing
      // opened from a file can hold dimensions from another floor, or from a
      // floor since removed, and those show too.)
      const notesShown = (fid) => !(fid && notationsVisibleMap && notationsVisibleMap[fid] === false);
      const onFloor = (fid) => notesShown(fid) && !(fid && floorVisibleMap && floorVisibleMap[fid] === false);
      const dimHits = (dimensions || [])
        .filter((d) => notesShown(d.floorId) && segIntersectsRect(d.x1, d.y1, d.x2, d.y2, c1, r1, c2, r2))
        .map((d) => d.id);
      const inBox = (p) => p.col >= c1 && p.col <= c2 && p.row >= r1 && p.row <= r2;
      const angHits = (angleDimensions || []).filter((ad) => {
        if (ad.v && ad.a && ad.b) {
          return onFloor(ad.floorId) && (segIntersectsRect(ad.v.col, ad.v.row, ad.a.col, ad.a.row, c1, r1, c2, r2)
            || segIntersectsRect(ad.v.col, ad.v.row, ad.b.col, ad.b.row, c1, r1, c2, r2));
        }
        const room = rooms.find((r) => r.id === ad.roomId);
        const p = room?.polyPts?.[ad.vertexIdx];
        return !!p && onFloor(room.floorId) && inBox(p);
      }).map((ad) => ad.id);
      const kinds = [hits.length, dimHits.length, angHits.length].filter(Boolean).length;
      if (kinds > 1 || angHits.length > 1) onSelectBox?.({ roomIds: hits, dimIds: dimHits, angleIds: angHits });
      else if (hits.length > 1) onSelectRooms?.(hits);
      else if (hits.length === 1) onSelectRoom(hits[0]);
      else if (dimHits.length) onSelectDimensions?.(dimHits);
      else if (angHits.length) onSelectAngleDimension?.(angHits[0]);
      else { onSelectRoom(null); onSelectDimension?.(null); onSelectOpening?.(null, false); }
      justMarquee.current = true;
      setMarquee(null);
      return;
    }
    if (openingResize) { if (dragMoved.current) justDraggedRoom.current = true; setOpeningResize(null); return; }
    if (looseDrag) {
      if (dragMoved.current) {
        justDraggedRoom.current = true;
        if (looseDrag.snap) onPlaceLoose?.(looseDrag.id, { roomId: looseDrag.snap.roomId, wallIdx: looseDrag.snap.wallIdx, t: looseDrag.snap.t });
        else onMoveLoose?.(looseDrag.id, looseDrag.col, looseDrag.row);
      }
      setLooseDrag(null);
      return;
    }
    if (openingDrag) {
      if (dragMoved.current) justDraggedRoom.current = true;
      const away = openingDrag.away;
      if (away?.snap) onRelocateOpening?.(openingDrag.id, { roomId: away.snap.roomId, wallIdx: away.snap.wallIdx, t: away.snap.t });
      else if (away) onDetachOpening?.(openingDrag.id, away.col, away.row);
      setOpeningDrag(null);
      return;
    }
    if (boundaryEdit) { justDraggedRoom.current = true; onBoundaryEditEnd?.(boundaryEdit.poly); setBoundaryEdit(null); return; }
    if (wallDrag) { justDraggedRoom.current = true; onWallDragEnd?.(wallDrag.roomId); setWallDrag(null); return; }
    if (vertexDrag) {
      justDraggedRoom.current = true;
      const t = vertexDrag.target;
      if (t) {
        onMovePolyVertex?.(vertexDrag.roomId, vertexDrag.idx, t.col, t.row,
          { basePts: vertexDrag.basePts, ...(t.subtractRoomId ? { subtractRoomId: t.subtractRoomId } : {}) });
      }
      setVertexDrag(null);
      return;
    }
    if (bdEndpointDrag) { setBdEndpointDrag(null); return; }
    if (dimDrag) { setDimDrag(null); return; }
    if (resizeDrag) { justDraggedRoom.current = true; setResizeDrag(null); onDragSize?.(null); return; }
    if (roomDrag) { justDraggedRoom.current = true; setRoomDrag(null); return; }
    if (!drag) return;
    const c1 = Math.min(drag.startCol, drag.col);
    const c2 = Math.max(drag.startCol, drag.col);
    const r1 = Math.min(drag.startRow, drag.row);
    const r2 = Math.max(drag.startRow, drag.row);
    onAddRoom({ col: c1, row: r1, w: c2 - c1, h: r2 - r1 });
    setDrag(null);
    setSnapHint(null);
    onDragSize?.(null);
  };

  // Click on the canvas: place points for the active tool, or clear the selection
  // on empty space (ignored straight after a drag or a selection).
  const onClick = (e) => {
    if (mode === 'calibrate' || mode === 'underlay-move' || mode === 'underlay-align') return;
    if (justDraggedRoom.current) { justDraggedRoom.current = false; return; }
    if (justSelectedDim.current) { justSelectedDim.current = false; return; }
    if (justSelectedOpening.current) { justSelectedOpening.current = false; return; }
    if (justSelectedLeftover.current) { justSelectedLeftover.current = false; return; }
    if (justBoxedOpening.current) { justBoxedOpening.current = false; return; }
    if (justMarquee.current) { justMarquee.current = false; return; }
    if (justPanned.current) { justPanned.current = false; return; }
    if (mode === 'draw') return;
    if (mode === 'pan') return;
    if (mode === 'wall') {
      const { col, row } = wallPoint(e);
      // Click near the first corner (within 9") to close the outline.
      if (wallPts.length >= 3) {
        const first = wallPts[0];
        if (Math.hypot((col - first.col) * cellWidthFt, (row - first.row) * cellHeightFt) < 0.75) {
          onAddWallRoom?.(wallPts);
          setWallPts([]);
          return;
        }
      }
      setWallPts((p) => [...p, { col, row }]);
      return;
    }
    if (mode === 'dimension') {
      // Dimension mode creates dimensions only by clicking wall edges (the
      // transparent wall-segment hit targets call onWallClick). Clicking empty
      // grid space just cancels any in-progress endpoint selection.
      setDimFirstPt(null);
      return;
    }
    if (mode === 'boundary-dimension' || mode === 'angle-measure') return;
    // In Edit Points the selected room lets clicks through (so rooms under it
    // can be picked); a click inside it keeps it selected.
    if (mode === 'edit-points' && selectedRoomId) {
      const sel = rooms.find((r) => r.id === selectedRoomId);
      const p = toGridFloat(e);
      if (sel && pointInPoly(p.col, p.row, getOutlinePoints(sel))) return;
    }
    // A click on empty canvas clears the selection.
    onSelectRoom(null); onSelectDimension?.(null); onSelectOpening?.(null, false);
  };

  // Collect every room wall segment (including angled/diagonal ones) so the
  // user can tap a wall to grab its nearest endpoint for dimensioning.
  const wallSegs = [];
  rooms.forEach((room) => {
    if (floorVisibleMap && floorVisibleMap[room.floorId] === false) return;
    // Inner boundaries (scan guides) aren't walls.
    if (room.guide) return;
    if (Array.isArray(room.polyPts) && room.polyPts.length >= 3) {
      room.polyPts.forEach((p, i) => {
        const q = room.polyPts[(i + 1) % room.polyPts.length];
        wallSegs.push({ roomId: room.id, a: p, b: q, aIdx: i, bIdx: (i + 1) % room.polyPts.length });
      });
      return;
    }
    const rects = room.parts && room.parts.length ? room.parts : [{ col: room.col, row: room.row, w: room.w, h: room.h }];
    rects.forEach((rc) => {
      wallSegs.push({ roomId: room.id, a: { col: rc.col, row: rc.row }, b: { col: rc.col + rc.w, row: rc.row } });
      wallSegs.push({ roomId: room.id, a: { col: rc.col + rc.w, row: rc.row }, b: { col: rc.col + rc.w, row: rc.row + rc.h } });
      wallSegs.push({ roomId: room.id, a: { col: rc.col + rc.w, row: rc.row + rc.h }, b: { col: rc.col, row: rc.row + rc.h } });
      wallSegs.push({ roomId: room.id, a: { col: rc.col, row: rc.row + rc.h }, b: { col: rc.col, row: rc.row } });
    });
  });

  wallSegsRef.current = wallSegs;

  // Tap a wall to grab its nearest endpoint; a second wall tap drops a vertical
  // or horizontal dimension between the two grabbed endpoints. The orientation
  // is chosen from the larger delta so an angled wall's endpoint can anchor a
  // clean vertical or horizontal measurement.
  // Edit angle: two walls of one room that share a corner. The second one
  // turns about that corner; the page asks for the angle.
  const near = (p, q) => Math.hypot(p.col - q.col, p.row - q.row) < 1e-3;
  // Edit angle: first click picks a wall, a second wall sharing a corner with
  // it opens the angle box (onPickCorner).
  const onAngleWallClick = (seg) => {
    const first = anglePick;
    if (!first || first.roomId !== seg.roomId || (near(first.a, seg.a) && near(first.b, seg.b))) { setAnglePick(seg); return; }
    let shared = null;
    for (const p of [first.a, first.b]) for (const q of [seg.a, seg.b]) if (!shared && near(p, q)) shared = p;
    if (!shared) { setAnglePick(seg); return; }
    const far = (sg) => (near(sg.a, shared) ? sg.b : sg.a);
    onPickCorner?.({ roomId: seg.roomId, shared, fixedFar: far(first), movingFar: far(seg) });
    setAnglePick(null);
  };
  // Click on a wall while measuring: start or finish a dimension at the
  // wall's nearer end.
  const onWallClick = (seg, e) => {
    const { col, row } = toGridFloat(e);
    const da = Math.hypot(col - seg.a.col, row - seg.a.row);
    const db = Math.hypot(col - seg.b.col, row - seg.b.row);
    const useA = da <= db;
    const pt = useA
      ? { col: seg.a.col, row: seg.a.row, roomId: seg.roomId, vertexIdx: seg.aIdx }
      : { col: seg.b.col, row: seg.b.row, roomId: seg.roomId, vertexIdx: seg.bIdx };
    if (!dimFirstPt) { setDimFirstPt(pt); return; }
    if (pt.col === dimFirstPt.col && pt.row === dimFirstPt.row) { setDimFirstPt(null); return; }
    const dCol = pt.col - dimFirstPt.col;
    const dRow = pt.row - dimFirstPt.row;
    // Remember which polygon vertex each measured endpoint came from so the
    // dimension can follow that vertex when it's dragged in Edit Points.
    const anchors = [
      { roomId: dimFirstPt.roomId, vertexIdx: dimFirstPt.vertexIdx },
      { roomId: pt.roomId, vertexIdx: pt.vertexIdx },
    ];
    // The whole house's extent on that floor (its outside boundary and every
    // room), so the dimension sits 2 grids outside the house on the side
    // being measured. It slides in and out from there (drag it in Select).
    const rs = [dimFirstPt.roomId, pt.roomId].map((id) => rooms.find((r) => r.id === id)).filter(Boolean);
    const floorId = rs[0]?.floorId;
    const extent = [
      ...(floorBoundaries?.[floorId] || []).flat(),
      ...rooms.filter((r) => r.floorId === floorId && !r.guide && r.visible !== false).flatMap((r) => getOutlinePoints(r) || []),
    ];
    if (!extent.length) rs.forEach((r) => extent.push({ col: r.col, row: r.row }, { col: r.col + r.w, row: r.row + r.h }));
    const minCol = Math.min(...extent.map((q) => q.col));
    const maxCol = Math.max(...extent.map((q) => q.col));
    const minRow = Math.min(...extent.map((q) => q.row));
    const maxRow = Math.max(...extent.map((q) => q.row));
    if (Math.abs(dCol) > Math.abs(dRow)) {
      // Horizontal dimension spanning the two endpoints' columns. Place it on
      // the side being dimensioned: above if the endpoints are near the top
      // edge, below if near the bottom edge.
      const avgRow = (dimFirstPt.row + pt.row) / 2;
      const onBottom = avgRow > (minRow + maxRow) / 2;
      let y = onBottom ? maxRow + 2 : minRow - 2;
      if (y < 0) y = maxRow + 2;
      onAddDimension?.({ x1: dimFirstPt.col, y1: y, x2: pt.col, y2: y, anchors });
    } else {
      // Vertical dimension spanning the two endpoints' rows. Place it on the
      // side being dimensioned: right if the endpoints are near the right
      // edge, left if near the left edge.
      const avgCol = (dimFirstPt.col + pt.col) / 2;
      const onRight = avgCol > (minCol + maxCol) / 2;
      let x = onRight ? maxCol + 2 : minCol - 2;
      if (x < 0) x = maxCol + 2;
      onAddDimension?.({ x1: x, y1: dimFirstPt.row, x2: x, y2: pt.row, anchors });
    }
    setDimFirstPt(null);
  };

  // Doors and open walls between two rooms are kept on both rooms. Of each
  // pair (same kind, centres within 1.5 ft, walls running the same way) only
  // one is drawn: the selected one if either is, else the first.
  const hiddenTwinIds = (() => {
    const out = new Set();
    const ds = (openings || []).filter((o) => o.type === 'door').map((o) => {
      const room = rooms.find((r) => r.id === o.roomId);
      const ends = room && wallEnds(room, o.wallIdx);
      if (!ends) return null;
      const { A, B } = ends;
      const L = Math.hypot(B.col - A.col, B.row - A.row) || 1;
      return {
        o, roomId: o.roomId, floorId: room.floorId,
        c: { col: A.col + o.t * (B.col - A.col), row: A.row + o.t * (B.row - A.row) },
        u: { x: (B.col - A.col) / L, y: (B.row - A.row) / L },
        open: o.doorType === 'opening',
      };
    }).filter(Boolean);
    const isSel = (o) => selectedOpeningId === o.id || selectedOpeningIds.includes(o.id);
    for (let i = 0; i < ds.length; i++) {
      const a = ds[i];
      if (out.has(a.o.id)) continue;
      for (let j = i + 1; j < ds.length; j++) {
        const b = ds[j];
        if (out.has(b.o.id) || b.roomId === a.roomId || b.floorId !== a.floorId || b.open !== a.open) continue;
        if (Math.abs(a.u.x * b.u.y - a.u.y * b.u.x) > 0.1) continue;
        if (Math.hypot((a.c.col - b.c.col) * cellWidthFt, (a.c.row - b.c.row) * cellHeightFt) >= 1.5) continue;
        out.add(isSel(b.o) && !isSel(a.o) ? a.o.id : b.o.id);
        break;
      }
    }
    return out;
  })();

  // Wall targets for window/door placement: windows go on outside walls (a
  // wall is "outside" when neither side of its midpoint is covered by another
  // room); doors on any wall, inside ones included. Computed only
  // while a window/door tool is active so the user sees exactly where an
  // opening can land.
  const wallTargets = (kind) => {
    // Is (col, row) inside another room on the same floor? (A room on the
    // floor above or below doesn't make a wall an inside wall.)
    const inOther = (col, row, self) => rooms.some((rm) => {
      if (rm.id === self.id) return false;
      if (rm.floorId && self.floorId && rm.floorId !== self.floorId) return false;
      if (floorVisibleMap && floorVisibleMap[rm.floorId] === false) return false;
      if (Array.isArray(rm.polyPts) && rm.polyPts.length >= 3) return pointInPoly(col, row, rm.polyPts);
      if (rm.parts && rm.parts.length > 1) return rm.parts.some((rc) => col >= rc.col && col < rc.col + rc.w && row >= rc.row && row < rc.row + rc.h);
      return col >= rm.col && col < rm.col + rm.w && row >= rm.row && row < rm.row + rm.h;
    });
    const segs = [];
    rooms.forEach((room) => {
      if (floorVisibleMap && floorVisibleMap[room.floorId] === false) return;
      let edges = [];
      if (Array.isArray(room.polyPts) && room.polyPts.length >= 3) {
        edges = room.polyPts.map((p, i) => ({ a: p, b: room.polyPts[(i + 1) % room.polyPts.length], wallIdx: i }));
      } else if (!room.parts || room.parts.length <= 1) {
        edges = [
          { a: { col: room.col, row: room.row }, b: { col: room.col + room.w, row: room.row }, wallIdx: 0 },
          { a: { col: room.col + room.w, row: room.row }, b: { col: room.col + room.w, row: room.row + room.h }, wallIdx: 1 },
          { a: { col: room.col + room.w, row: room.row + room.h }, b: { col: room.col, row: room.row + room.h }, wallIdx: 2 },
          { a: { col: room.col, row: room.row + room.h }, b: { col: room.col, row: room.row }, wallIdx: 3 },
        ];
      }
      edges.forEach((e) => {
        const mx = (e.a.col + e.b.col) / 2, my = (e.a.row + e.b.row) / 2;
        const dx = e.b.col - e.a.col, dy = e.b.row - e.a.row;
        const L = Math.hypot(dx, dy) || 1;
        const nx = -dy / L, ny = dx / L, off = 0.5;
        const out = !inOther(mx + nx * off, my + ny * off, room) && !inOther(mx - nx * off, my - ny * off, room);
        // Doors go on inside walls too (between two rooms).
        if (out || kind === 'door') segs.push({ room, ...e, interior: !out });
      });
    });
    return segs;
  };
  const outsideWalls = activeOpening ? wallTargets(activeOpening) : [];
  // While a loose window/door is dragged, the walls it can go on.
  const dragKind = looseDrag?.type || openingDrag?.type || null;
  // Recomputed only when a drag starts or the rooms change, not per move.
  const looseTargets = useMemo(
    () => (dragKind ? wallTargets(dragKind).filter((sg) => !activeFloorId || !sg.room.floorId || sg.room.floorId === activeFloorId) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [looseDrag?.id, openingDrag?.id, dragKind, rooms, activeFloorId],
  );
  // The spot on a wall a dragged window/door (widthIn wide) would lock onto
  // at (col, row): the nearest wall it can go on within about 1.5 ft or 20
  // screen pixels, skipping `skip(seg)`. Null when none is that close.
  const wallSnapAt = (widthIn, col, row, skip) => {
    const rect = svgRef.current.getBoundingClientRect();
    const cellPx = rect.width / gridCols || 1;
    const reach = Math.max(1.5 / (cellWidthFt || 1), 20 / cellPx);
    let snap = null, best = reach;
    looseTargets.forEach((sg) => {
      if (skip && skip(sg)) return;
      const dx = sg.b.col - sg.a.col, dy = sg.b.row - sg.a.row;
      const L2 = dx * dx + dy * dy;
      if (L2 < 1e-9) return;
      const LFt = Math.hypot(dx * cellWidthFt, dy * cellHeightFt) || 1;
      const half = ((widthIn || 36) / 12 / LFt) / 2;
      if (half >= 0.5) return; // wall too short for it
      let t = ((col - sg.a.col) * dx + (row - sg.a.row) * dy) / L2;
      if (t < -0.05 || t > 1.05) return;
      t = Math.max(half, Math.min(1 - half, t));
      const px = sg.a.col + t * dx, py = sg.a.row + t * dy;
      const d = Math.hypot(col - px, row - py);
      if (d < best) { best = d; snap = { roomId: sg.room.id, wallIdx: sg.wallIdx, t, a: sg.a, b: sg.b }; }
    });
    return snap;
  };

  // Boundary outlines preview in dark slate, rooms in the accent color.
  const wallInk = drawingBoundary ? '#334155' : 'hsl(var(--accent))';

  const previewRect = drag && mode === 'draw' && {
    x: Math.min(drag.startCol, drag.col) * CELL,
    y: Math.min(drag.startRow, drag.row) * CELL,
    w: Math.abs(drag.col - drag.startCol) * CELL,
    h: Math.abs(drag.row - drag.startRow) * CELL,
  };

  // ── Edge auto-pan ──────────────────────────────────────────────────────
  // While something is mid-gesture (scale line, wall-by-wall, dragging out a
  // room, moving the plan), holding the cursor near an edge of the scroll
  // area scrolls the canvas that way, faster the closer to (or past) the
  // edge, so the far end of a long dimension can be reached without the
  // scroll bars. The live preview is refreshed after each scroll step by
  // replaying the last pointer position through onPointerMove.
  const pointerMoveRef = useRef(null);
  pointerMoveRef.current = onPointerMove;
  const lastPointer = useRef(null);
  const autoPanActive = (mode === 'calibrate' && !!calA)
    || (mode === 'wall' && wallPts.length > 0)
    || (mode === 'draw' && !!drag)
    || !!underlayDrag || !!roomDrag || !!resizeDrag || !!vertexDrag || !!wallDrag
    || !!boundaryEdit || !!marquee || !!dimDrag || !!openingResize || !!openingDrag
    // Placing a dimension's far end, or stretching an end of one.
    || (mode === 'boundary-dimension' && !!freeDim) || !!bdEndpointDrag
    || (mode === 'angle-measure' && !!angMeas?.l2);
  useEffect(() => {
    if (!autoPanActive) return undefined;
    const svg = svgRef.current;
    const container = svg?.parentElement;
    if (!container) return undefined;
    const EDGE = 60;      // px from the edge where panning starts
    const MAX_STEP = 22;  // px per frame at (or beyond) the edge
    let raf = 0;
    lastPointer.current = null;
    const onMove = (e) => { lastPointer.current = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey, pointerId: e.pointerId }; };
    const speed = (dist) => (dist >= EDGE ? 0 : Math.round(MAX_STEP * Math.min(1, (EDGE - dist) / EDGE) ** 1.5) || 1);
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const p = lastPointer.current;
      if (!p) return;
      const box = container.getBoundingClientRect();
      // The part of the canvas actually on screen: the box can run past the
      // window's bottom, where the pointer can never reach its edge.
      const r = {
        left: Math.max(box.left, 0), top: Math.max(box.top, 0),
        right: Math.min(box.right, window.innerWidth), bottom: Math.min(box.bottom, window.innerHeight),
      };
      // Only pan while the pointer is near the canvas, not anywhere on screen.
      if (p.clientX < r.left - 200 || p.clientX > r.right + 200 || p.clientY < r.top - 200 || p.clientY > r.bottom + 200) return;
      let dx = 0, dy = 0;
      if (p.clientX < r.left + EDGE) dx = -speed(p.clientX - r.left);
      else if (p.clientX > r.right - EDGE) dx = speed(r.right - p.clientX);
      if (p.clientY < r.top + EDGE) dy = -speed(p.clientY - r.top);
      else if (p.clientY > r.bottom - EDGE) dy = speed(r.bottom - p.clientY);
      if (!dx && !dy) return;
      const beforeL = container.scrollLeft, beforeT = container.scrollTop;
      container.scrollLeft += dx;
      container.scrollTop += dy;
      // What the canvas couldn't take, the page does (the canvas box itself
      // may be partly off screen).
      const leftX = dx - (container.scrollLeft - beforeL), leftY = dy - (container.scrollTop - beforeT);
      const pageL = window.scrollX, pageT = window.scrollY;
      if (leftX || leftY) window.scrollBy(leftX, leftY);
      if (container.scrollLeft === beforeL && container.scrollTop === beforeT && window.scrollX === pageL && window.scrollY === pageT) return;
      const fake = { ...p, target: svg, currentTarget: svg, preventDefault() {}, stopPropagation() {} };
      try { pointerMoveRef.current?.(fake); } catch { /* preview refresh only */ }
    };
    window.addEventListener('pointermove', onMove);
    raf = requestAnimationFrame(tick);
    return () => { window.removeEventListener('pointermove', onMove); cancelAnimationFrame(raf); };
  }, [autoPanActive]);

  return (
    <svg
      ref={svgRef}
      data-cc-canvas=""
      viewBox={`0 0 ${gridCols * CELL} ${gridRows * CELL}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ touchAction: 'none', width: `${zoom * 100}%`, height: 'auto', aspectRatio: `${gridCols} / ${gridRows}`, overflowAnchor: 'none' }}
      className={`bg-card border rounded-lg shadow-inner select-none shrink-0 mx-auto ${
        panDrag ? 'cursor-grabbing' : ctrlHeld ? 'cursor-grab' : mode === 'zoom-window' ? 'cursor-zoom-in' : mode === 'underlay-move' ? 'cursor-move' : (mode === 'draw' || mode === 'wall' || mode === 'calibrate') ? 'cursor-crosshair' : (mode === 'dimension' || mode === 'boundary-dimension' || mode === 'angle-measure' || mode === 'edit-points' || activeOpening) ? 'cursor-dim-select' : (mode === 'pan' || spaceHeld) ? (panDrag ? 'cursor-grabbing' : 'cursor-grab') : (panDrag ? 'cursor-grabbing' : 'cursor-crosshair')
      }`}
      onPointerDownCapture={onSvgPointerDownCapture}
      onPointerMoveCapture={dropCornerHover}
      onPointerLeave={() => setHoverCorner(null)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onContextMenu={onPlanContextMenu}
      // If the browser cancels the pointer mid-drag, end the drag where it is
      // rather than leave it stuck to the mouse.
      onPointerCancel={onPointerUp}
      onClick={onClick}
    >
      <defs>
        <pattern id="cc-leftover" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="8" height="8" fill="#94a3b8" fillOpacity="0.08" />
          <line x1="0" y1="0" x2="0" y2="8" stroke="#94a3b8" strokeWidth="1" strokeOpacity={0.35} />
        </pattern>
      </defs>
      {/* The floor's plan; not while the floor is turned off in the Floor Manager. */}
      {underlay && underlay.visible && underlay.src && floorVisibleMap?.[activeFloorId] !== false && (
        <image
          href={underlay.src}
          x={(underlay.xFt / cellWidthFt) * CELL}
          y={(underlay.yFt / cellHeightFt) * CELL}
          width={((underlay.widthPx * underlay.ftPerPx) / cellWidthFt) * CELL}
          height={((underlay.heightPx * underlay.ftPerPx * (underlay.yScale || 1)) / cellHeightFt) * CELL}
          opacity={underlay.opacity}
          preserveAspectRatio="none"
          pointerEvents="none"
          style={{ cursor: mode === 'underlay-move' ? 'move' : undefined }}
        />
      )}
      {gridOn && (
        <g pointerEvents="none" opacity={gridOpacity / 100}>
          {/* A screen pixel wide at any zoom; every 5th line darker. */}
          {Array.from({ length: gridCols + 1 }, (_, i) => (
            <line key={`v${i}`} x1={i * CELL} y1={0} x2={i * CELL} y2={gridRows * CELL}
              stroke={i % 5 ? 'hsl(var(--border))' : '#94a3b8'} strokeOpacity={i % 5 ? 1 : 0.7} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {Array.from({ length: gridRows + 1 }, (_, j) => (
            <line key={`h${j}`} x1={0} y1={j * CELL} x2={gridCols * CELL} y2={j * CELL}
              stroke={j % 5 ? 'hsl(var(--border))' : '#94a3b8'} strokeOpacity={j % 5 ? 1 : 0.7} strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
        </g>
      )}

      {/* Lined up with another wall while stretching: a guide along it. */}
      {alignGuides.map((g, i) => (g.horiz
        ? <line key={`ag-${i}`} x1={0} x2={gridCols * CELL} y1={g.at * CELL} y2={g.at * CELL} stroke="#d946ef" strokeWidth={1.5} strokeDasharray="6 4" pointerEvents="none" />
        : <line key={`ag-${i}`} y1={0} y2={gridRows * CELL} x1={g.at * CELL} x2={g.at * CELL} stroke="#d946ef" strokeWidth={1.5} strokeDasharray="6 4" pointerEvents="none" />))}

      {/* Floor boundary: the traced outline (dashed) and the space not yet
          taken by a room (hatched, with its area). Rooms paint on top. */}
      {Object.entries(floorBoundaries || {}).map(([fid, outlines]) => {
        if (floorVisibleMap && floorVisibleMap[fid] === false) return null;
        const onActive = !activeFloorId || fid === activeFloorId;
        const pieces = leftoverByFloor?.[fid] || [];
        const clickable = onActive && mode === 'select' && !activeOpening;
        return (
          <g key={`bnd-${fid}`} opacity={onActive ? 1 : 0.3} data-floor-id={fid}>
            {pieces.map((pts, idx) => {
              const sel = selectedLeftover && selectedLeftover.floorId === fid && selectedLeftover.idx === idx;
              const lp = leftoverLabelPoint(pts);
              const areaFt = leftoverArea(pts) * cellWidthFt * cellHeightFt;
              return (
                <g key={`lo-${idx}`}>
                  <polygon
                    points={pts.map((q) => `${q.col * CELL},${q.row * CELL}`).join(' ')}
                    fill={sel ? 'rgba(217,119,6,0.22)' : 'url(#cc-leftover)'}
                    stroke={sel ? '#d97706' : 'none'} strokeWidth={sel ? 2 : 0}
                    pointerEvents={clickable ? 'all' : 'none'}
                    style={{ cursor: clickable ? 'pointer' : undefined }}
                    onPointerDown={clickable ? (ev) => { ev.stopPropagation(); justSelectedLeftover.current = true; onSelectLeftover?.(fid, idx); } : undefined}
                  />
                  {areaFt >= 4 && (
                    <text x={lp.col * CELL} y={lp.row * CELL} fontSize={11} fontWeight={600} textAnchor="middle" dominantBaseline="central"
                      fill={sel ? '#92400e' : '#64748b'} stroke="white" strokeWidth={3} paintOrder="stroke" pointerEvents="none">
                      {`Unassigned · ${Math.round(areaFt)} sq ft`}
                    </text>
                  )}
                </g>
              );
            })}
            {/* Once rooms cover the whole boundary its outline has done its
                job and goes away, except while the Boundary tools are open. */}
            {/* Shown again (orange) for a moment when a room is stopped by it. */}
            {(pieces.some((q) => leftoverArea(q) * cellWidthFt * cellHeightFt >= 2) || editBoundary || boundaryStopFloorId === fid) && (outlines || []).map((pts, i) => (
              <polygon key={`bo-${i}`} points={pts.map((q) => `${q.col * CELL},${q.row * CELL}`).join(' ')}
                fill="none" stroke={boundaryStopFloorId === fid ? '#ea580c' : '#334155'} strokeWidth={boundaryStopFloorId === fid ? 3.5 : 2.5}
                strokeDasharray="10 5" strokeLinejoin="round" pointerEvents="none" />
            ))}
            {/* Each straight side's length, while the outline shows on the
                floor being worked on: click one to type the exact length. */}
            {onActive && (pieces.some((q) => leftoverArea(q) * cellWidthFt * cellHeightFt >= 2) || editBoundary) && (outlines || []).map((pts, pi) => pts.map((a, i) => {
              const b = pts[(i + 1) % pts.length];
              const horiz = Math.abs(a.row - b.row) < 1e-6, vert = Math.abs(a.col - b.col) < 1e-6;
              if (!horiz && !vert) return null;
              const lenFt = horiz ? Math.abs(b.col - a.col) * cellWidthFt : Math.abs(b.row - a.row) * cellHeightFt;
              if (lenFt < 2) return null;
              const mc = (a.col + b.col) / 2, mr = (a.row + b.row) / 2;
              // Outside the outline: whichever side of the wall isn't inside it.
              const off = 26 / CELL;
              const nx = horiz ? 0 : 1, ny = horiz ? 1 : 0;
              const outSign = pointInPoly(mc + nx * off, mr + ny * off, pts) ? -1 : 1;
              const x = (mc + nx * off * outSign) * CELL, y = (mr + ny * off * outSign) * CELL;
              const editing = sideLenEdit && sideLenEdit.poly === pi && sideLenEdit.i === i;
              const label = fmtFeet(lenFt);
              if (editing) {
                const commit = () => {
                  const ft = parseFtIn(sideLenEdit.text);
                  const rescale = !!onRescaleBoundarySide && sideLenEdit.rescale !== false;
                  setSideLenEdit(null);
                  if (!ft) return;
                  if (rescale) onRescaleBoundarySide(pi, i, ft);
                  else setBoundarySideLength(pi, i, ft);
                };
                return (
                  <foreignObject key={`bl-${pi}-${i}`} data-no-print="1" x={x - 85} y={y - 15} width={170} height={onRescaleBoundarySide ? 58 : 30}>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}
                      onPointerDown={(e) => e.stopPropagation()}
                      // Clicking the tick box must not close the editor.
                      onMouseDown={(e) => { if (e.target.tagName !== 'INPUT' || e.target.type === 'checkbox') e.preventDefault(); }}>
                    <input
                      autoFocus
                      value={sideLenEdit.text}
                      onChange={(e) => setSideLenEdit({ ...sideLenEdit, text: e.target.value })}
                      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); if (e.key === 'Escape') setSideLenEdit(null); }}
                      onBlur={() => setSideLenEdit(null)}
                      onPointerDown={(e) => e.stopPropagation()}
                      onFocus={(e) => e.target.select()}
                      title={`Exact length, e.g. 40 or 40'-0" or 24.6 (24'-6")`}
                      style={{ width: 96, height: 30, fontSize: 14, fontWeight: 600, textAlign: 'center', border: '2px solid #ea580c', borderRadius: 4, background: '#fff' }}
                    />
                    {onRescaleBoundarySide && (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, background: '#fff', border: '1px solid #cbd5e1', borderRadius: 4, padding: '1px 6px', whiteSpace: 'nowrap' }}
                        title="Grow or shrink the plan (and the whole outline) so this wall measures what you type: fixes the plan's scale too">
                        <input type="checkbox" checked={sideLenEdit.rescale !== false}
                          onChange={(e) => setSideLenEdit({ ...sideLenEdit, rescale: e.target.checked })} />
                        Rescale plan too
                      </label>
                    )}
                    </div>
                  </foreignObject>
                );
              }
              const w = label.length * 8 + 14;
              return (
                <g key={`bl-${pi}-${i}`} data-no-print="1" style={{ cursor: 'text' }} pointerEvents="all"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); setSideLenEdit({ poly: pi, i, text: label }); }}>
                  <title>Click to type the exact length of this wall</title>
                  <rect x={x - w / 2} y={y - 12} width={w} height={24} rx={4} fill="#fff" stroke="#334155" strokeWidth={1.5} />
                  <text x={x} y={y} fontSize={13} fontWeight={700} textAnchor="middle" dominantBaseline="central" fill="#0f172a">{label}</text>
                </g>
              );
            }))}
          </g>
        );
      })}

      {/* Render the active floor's rooms first (behind) and other floors'
          rooms last (on top) so faded rooms on visible non-active floors are
          always clickable — otherwise the active floor's rooms paint on top
          and intercept every click over a stacked footprint. */}
      {/* Within a floor, larger rooms go underneath and smaller ones on top, so
          a closet inside a big room can still be clicked. In Edit Points the
          selected room goes on top so its corner handles can be grabbed (its
          body lets clicks through to the rooms below). */}
      {[...rooms].sort((a, b) => {
        const fl = (a.floorId === activeFloorId ? 0 : 1) - (b.floorId === activeFloorId ? 0 : 1);
        if (fl) return fl;
        if (mode === 'edit-points') {
          const sa = a.id === selectedRoomId ? 1 : 0, sb = b.id === selectedRoomId ? 1 : 0;
          if (sa !== sb) return sa - sb;
        }
        return roomFootprintAreaFt(b, 1, 1) - roomFootprintAreaFt(a, 1, 1);
      }).map((room) => {
        const selected = selectedRoomId === room.id || (selectedRoomIds?.includes(room.id) ?? false);
        // Its stretch handles show in Select, and in Auto Room, Auto Stairs and
        // Auto Outline for the room just made (the only one selected there), so
        // it can be adjusted before the next click makes the next room.
        const stretchable = selected && (mode === 'select'
          || (mode === 'draw' && (drawTarget === 'auto' || drawTarget === 'auto-stairs') && selectedRoomId === room.id)
          // Auto Outline: the room just made, until the next outline starts.
          || (mode === 'wall' && drawTarget === 'auto-outline' && !wallPts.length && selectedRoomId === room.id));
        // Use the floor's assigned color for the room fill & stroke so each
        // floor reads as its own layer; selection still uses the accent color
        // for the outline so a selected room is obvious even when faded.
        const fl = floors.find((f) => f.id === room.floorId);
        const fc = fl?.color || null;
        // An unconditioned room (or one on an unconditioned floor) has no fill.
        const uncond = !!(room.unconditioned || fl?.unconditioned);
        const baseFill = fc || 'hsl(var(--secondary))';
        // An open-to-below area and an unconditioned room are solid white,
        // whatever their shape (the outline still shows the selection).
        const white = room.openToBelow || uncond;
        const fillColor = white ? '#ffffff' : room.guide ? '#fb923c' : baseFill;
        const fillOpacity = white ? 1 : (selected ? 0.3 : 0.1);
        // An inner boundary (a guide for Auto Scan): an orange dashed outline.
        const guide = !!room.guide;
        // Walls: dark and a steady thickness on screen at any zoom, so they
        // stand out over the plan.
        const strokeColor = selected ? 'hsl(var(--accent))' : guide ? '#ea580c' : darkWall(fc);
        const strokeW = selected ? 3.5 : 2.5;
        const dash = guide ? '10 6' : undefined;
        const hasParts = Array.isArray(room.parts) && room.parts.length > 1;
        const hasPoly = Array.isArray(room.polyPts) && room.polyPts.length >= 3;
        const labelCenter = hasPoly
          ? polyCentroid(room.polyPts)
          : hasParts
            ? unionCentroid(room.parts)
            : { x: room.col + room.w / 2, y: room.row + room.h / 2 };
        // Room name / info text size (twice the original 13), kept within the room.
        // Capped at about 11" of real size (not a fixed size in grid cells),
        // so names read the same with small grid squares as with 1' ones.
        const labelSize = Math.min(0.93 * CELL / (Math.min(cellWidthFt, cellHeightFt) || 1), room.w * CELL / 6, room.h * CELL / 3);
        const floorVisible = floorVisibleMap ? floorVisibleMap[room.floorId] !== false : true;
        const roomVisible = room.visible !== false;
        if (!floorVisible || !roomVisible) return null;
        const onActiveFloor = !activeFloorId || room.floorId === activeFloorId;
        // The floor's NOTATIONS box off: only the room's name shows inside it.
        const notesOn = !(notationsVisibleMap && notationsVisibleMap[room.floorId] === false);
        return (
          <g
            key={room.id}
            opacity={onActiveFloor || selected ? 1 : 0.3}
            pointerEvents={(mode === 'edit-points' && room.id === selectedRoomId) || (mode === 'draw' || mode === 'calibrate' || mode === 'underlay-move' || mode === 'underlay-align' || mode === 'dimension' || mode === 'angle-edit' || mode === 'boundary-dimension' || mode === 'angle-measure' || mode === 'wall' || (!onActiveFloor && mode !== 'select' && mode !== 'edit-points')) ? 'none' : 'auto'}
            style={{ cursor: mode === 'select' ? (roomDrag ? 'grabbing' : 'grab') : (mode === 'edit-points' || mode === 'pan') ? undefined : 'pointer' }}
            data-room-id={room.id}
            data-floor-id={room.floorId}
            data-selected={selected ? 'true' : undefined}
            onPointerDown={(e) => onRoomPointerDown(room, e)}
            onContextMenu={mode === 'select' ? (e) => {
              e.preventDefault();
              e.stopPropagation();
              // Preserve the active multi-selection (primary or Ctrl-added) when
              // right-clicking one of its rooms.
              const allSel = new Set([selectedRoomId, ...(selectedRoomIds || [])].filter(Boolean));
              const inGroup = allSel.has(room.id) && allSel.size > 1;
              if (!inGroup) onSelectRoom(room.id);
              onRoomContextMenu?.(room, e);
            } : undefined}
            onClick={(e) => {
              if (justDraggedRoom.current) { e.stopPropagation(); justDraggedRoom.current = false; return; }
              if (mode === 'select') {
                e.stopPropagation();
                if (e.metaKey || e.ctrlKey) onToggleRoom?.(room.id);
                else onSelectRoom(room.id);
              } else if (mode === 'edit-points') {
                e.stopPropagation();
                onSelectRoom(room.id);
              }
            }}
          >
            {hasPoly ? (
              <path
                d={polyPath(room.polyPts, CELL)}
                fill={fillColor}
                fillOpacity={fillOpacity}
                stroke={strokeColor}
                strokeWidth={strokeW}
                vectorEffect="non-scaling-stroke"
                strokeDasharray={dash}
                strokeLinejoin="miter"
              />
            ) : hasParts ? (
              <path
                d={unionOutlinePaths(room.parts, CELL).join(' ')}
                fill={fillColor}
                fillOpacity={fillOpacity}
                stroke={strokeColor}
                strokeWidth={strokeW}
                vectorEffect="non-scaling-stroke"
                strokeDasharray={dash}
                strokeLinejoin="miter"
                fillRule="evenodd"
              />
            ) : (
              <rect
                x={room.col * CELL} y={room.row * CELL}
                width={room.w * CELL} height={room.h * CELL}
                fill={fillColor}
                fillOpacity={fillOpacity}
                stroke={strokeColor}
                strokeWidth={strokeW}
                vectorEffect="non-scaling-stroke"
                strokeDasharray={dash}
              />
            )}
            {room.stairs && !hasParts && (() => {
              // Stairway: tread lines every 12", across the short side (the
              // stairs run along the long side), clipped to the room's shape.
              const pts = hasPoly ? room.polyPts : [
                { col: room.col, row: room.row }, { col: room.col + room.w, row: room.row },
                { col: room.col + room.w, row: room.row + room.h }, { col: room.col, row: room.row + room.h },
              ];
              const cs = pts.map((p) => p.col), rs = pts.map((p) => p.row);
              const c0 = Math.min(...cs), c1 = Math.max(...cs), r0 = Math.min(...rs), r1 = Math.max(...rs);
              const runsAcross = (c1 - c0) * cellWidthFt >= (r1 - r0) * cellHeightFt;
              const stepC = 1 / cellWidthFt, stepR = 1 / cellHeightFt;
              const lines = [];
              if (runsAcross) for (let c = c0 + stepC; c < c1 - 1e-6; c += stepC) lines.push([c, r0, c, r1]);
              else for (let r = r0 + stepR; r < r1 - 1e-6; r += stepR) lines.push([c0, r, c1, r]);
              const clipId = `stair-clip-${room.id}`;
              return (
                <g pointerEvents="none">
                  <clipPath id={clipId}><path d={polyPath(pts, CELL)} /></clipPath>
                  <g clipPath={`url(#${clipId})`}>
                    {lines.map(([xa, ya, xb, yb], i) => (
                      <line key={i} x1={xa * CELL} y1={ya * CELL} x2={xb * CELL} y2={yb * CELL}
                        stroke={strokeColor} strokeWidth={1.25} strokeOpacity={0.85} />
                    ))}
                  </g>
                </g>
              );
            })()}
            {room.openToBelow && (() => {
              // Open to below: an X corner to corner and a small note, the
              // usual plan symbol for an opening in the floor. No name.
              const pts = hasPoly ? room.polyPts : hasParts
                ? room.parts.flatMap((q) => [{ col: q.col, row: q.row }, { col: q.col + q.w, row: q.row + q.h }])
                : [
                  { col: room.col, row: room.row }, { col: room.col + room.w, row: room.row },
                  { col: room.col + room.w, row: room.row + room.h }, { col: room.col, row: room.row + room.h },
                ];
              const cs = pts.map((p) => p.col), rs = pts.map((p) => p.row);
              const c0 = Math.min(...cs) * CELL, c1 = Math.max(...cs) * CELL, r0 = Math.min(...rs) * CELL, r1 = Math.max(...rs) * CELL;
              const clipId = `otb-clip-${room.id}`;
              const fs = Math.max(9, Math.min(16, (c1 - c0) / 9, (r1 - r0) / 4));
              return (
                <g pointerEvents="none">
                  <clipPath id={clipId}>
                    {hasParts && !hasPoly
                      ? <path d={unionOutlinePaths(room.parts, CELL).join(' ')} clipRule="evenodd" />
                      : <path d={polyPath(pts, CELL)} />}
                  </clipPath>
                  <g clipPath={`url(#${clipId})`} stroke={strokeColor} strokeWidth={1.25} strokeOpacity={0.8}>
                    <line x1={c0} y1={r0} x2={c1} y2={r1} />
                    <line x1={c1} y1={r0} x2={c0} y2={r1} />
                  </g>
                  <text x={labelCenter.x * CELL} y={labelCenter.y * CELL} textAnchor="middle" dominantBaseline="central"
                    fontSize={fs} fontWeight={700} fill="hsl(var(--muted-foreground))" stroke="white" strokeWidth={3} paintOrder="stroke">
                    OPEN TO BELOW
                  </text>
                </g>
              );
            })()}
            {room.openToBelow ? null : editingRoom?.id === room.id ? (
              // Twice the size of the room's name while it's being typed.
              <RoomLabelEditor
                label={room.label}
                fontSize={Math.max(14, labelSize * 2)}
                x={labelCenter.x * CELL - Math.max(Math.max(14, labelSize * 2) * 5, room.w * CELL / 2)}
                y={labelCenter.y * CELL - Math.max(14, labelSize * 2) * 0.9}
                width={Math.max(Math.max(14, labelSize * 2) * 10, room.w * CELL)}
                height={Math.max(14, labelSize * 2) * 1.8}
                onRename={(value) => onRenameRoom?.(room.id, value)}
                onDone={() => setEditingRoom(null)}
              />
            ) : (
              (() => {
                // The name, and under it (View ▸ Room info) the area. Click it
                // to rename.
                const fmt = (n) => Math.round(n).toLocaleString('en-US');
                // Each line can be turned off under View ▸ Room info.
                const on = (k) => notesOn && roomInfo[k] !== false;
                const details = [
                  ...(on('area') ? [`${fmt(roomFootprintAreaFt(room, cellWidthFt, cellHeightFt))} sq ft`] : []),
                  ...(uncond && notesOn ? ['Unconditioned'] : []),
                ];
                const lines = details.length;
                const LH = 1.3;
                // Shrink the whole block to fit a short room.
                const want = labelSize * LH + lines * labelSize * 0.85 * LH;
                // ...and a narrow one: the longest line must fit across it.
                const longest = Math.max(String(room.label || '').length, ...details.map((d) => d.length * 0.85), 1);
                const wide = longest * labelSize * 0.6;
                const k = Math.min(1, (room.h * CELL * 0.85) / want, (room.w * CELL * 0.9) / wide);
                const nameSize = labelSize * k, detSize = labelSize * 0.85 * k;
                const top = labelCenter.y * CELL - (nameSize * LH + lines * detSize * LH) / 2;
                return (
                  <text
                    x={labelCenter.x * CELL}
                    y={top}
                    textAnchor="middle"
                    dominantBaseline="hanging"
                    fill="hsl(var(--foreground))"
                    style={{ cursor: 'text' }}
                    pointerEvents="all"
                    // Ctrl/Cmd+click on a label selects the room like a click
                    // on its body (a small room is mostly label); a plain
                    // click renames it.
                    data-room-id={room.id}
                    onPointerDown={(e) => { if (!(e.ctrlKey || e.metaKey)) e.stopPropagation(); }}
                    onClick={(e) => { if (e.ctrlKey || e.metaKey) return; e.stopPropagation(); setEditingRoom({ id: room.id }); }}
                  >
                    <tspan x={labelCenter.x * CELL} fontSize={nameSize} fontWeight={700}>{room.label}</tspan>
                    {details.map((d, i) => (
                      <tspan key={i} x={labelCenter.x * CELL} dy={i === 0 ? nameSize * LH : detSize * LH} fontSize={detSize} fontWeight={500}
                        fill="hsl(var(--muted-foreground))">{d}</tspan>
                    ))}
                  </text>
                );
              })()
            )}

            {/* Middle of each straight wall: drag to stretch the room, moving
                that whole wall in or out. Angled walls keep their angle badge
                there instead, and walls too short to hold a square skip it. */}
            {selected && hasPoly && stretchable && room.polyPts.map((a, i) => {
              const b = room.polyPts[(i + 1) % room.polyPts.length];
              const horiz = Math.abs(a.row - b.row) < 1e-6, vert = Math.abs(a.col - b.col) < 1e-6;
              if (!horiz && !vert) return null;
              if (Math.hypot(b.col - a.col, b.row - a.row) * CELL < 44) return null;
              const mx = ((a.col + b.col) / 2) * CELL, my = ((a.row + b.row) / 2) * CELL;
              return (
                <rect
                  key={`wh-${i}`}
                  x={mx - 9} y={my - 9} width={18} height={18} rx={2}
                  fill="white" stroke="hsl(var(--accent))" strokeWidth={2}
                  style={{ cursor: horiz ? 'ns-resize' : 'ew-resize' }}
                  pointerEvents="all"
                  onPointerDown={(e) => onWallHandleDown(room, i, e)}
                />
              );
            })}
            {selected && hasPoly && stretchable && room.polyPts.map((p, i) => (
              <rect
                key={`vh-${i}`}
                x={p.col * CELL - 9} y={p.row * CELL - 9} width={18} height={18} rx={2}
                fill="white" stroke="hsl(var(--accent))" strokeWidth={2}
                className="cursor-handle-circle"
                pointerEvents="all"
                {...cornerHover(room, p.col, p.row)}
                onPointerDown={(e) => onVertexHandleDown(room, i, e)}
              />
            ))}
            {/* Wall angle badges: always shown on polygon rooms in Select and
                Edit Points modes so angles remain visible after deselecting and
                re-selecting. In Edit Points they're read-only so they don't
                fight the handles. */}
            {notesOn && hasPoly && (mode === 'select' || mode === 'edit-points') && room.polyPts.map((p, i) => {
              const a = p;
              const b = room.polyPts[(i + 1) % room.polyPts.length];
              const mid = { col: (a.col + b.col) / 2, row: (a.row + b.row) / 2 };
              // Screen-clockwise wall direction: atan2(rowDelta, colDelta) so a
              // horizontal wall reads 0° and a vertical (downward) wall 90°.
              const ang = (Math.atan2(b.row - a.row, b.col - a.col) * 180) / Math.PI;
              // A wall's orientation is direction-agnostic (up vs down the same
              // wall is the same angle), so normalize to 0..180: horizontal = 0,
              // vertical = 90.
              let norm = ((Math.round(ang) % 360) + 360) % 360;
              if (norm >= 180) norm -= 180;
              const clickable = mode === 'select';
              // Skip the angle badge for plain horizontal (0°) and vertical (90°)
              // walls — only angled walls need an angle annotation.
              if (norm === 0 || norm === 90) return null;
              return (
                <g key={`wa-${i}`}>
                  <rect
                    x={mid.col * CELL - 15} y={mid.row * CELL - 8} width={30} height={16} rx={3}
                    fill="hsl(var(--card))" stroke="hsl(var(--accent))" strokeWidth={1}
                    style={{ cursor: clickable ? 'pointer' : 'default' }}
                    pointerEvents={clickable ? 'all' : 'none'}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={clickable ? (e) => { e.stopPropagation(); onEditWallAngle?.(room, i, norm); } : undefined}
                  />
                  <text
                    x={mid.col * CELL} y={mid.row * CELL + 1}
                    fontSize={9} fontWeight={700} textAnchor="middle" dominantBaseline="central"
                    fill="hsl(var(--accent))" pointerEvents="none"
                  >
                    {norm}°
                  </text>
                </g>
              );
            })}
            {selected && mode === 'edit-points' && (() => {
              const pts = getOutlinePoints(room);
              if (!pts || pts.length < 2) return null;
              return (
                <g pointerEvents="all">
                  {pts.map((p, i) => {
                    const next = pts[(i + 1) % pts.length];
                    const mid = { col: (p.col + next.col) / 2, row: (p.row + next.row) / 2 };
                    return (
                      <g key={`ep-${i}`}>
                        <circle
                           cx={mid.col * CELL} cy={mid.row * CELL} r={9}
                           fill="hsl(var(--accent))" stroke="hsl(var(--card))" strokeWidth={1.5}
                           className="cursor-handle-circle"
                           onPointerDown={(e) => onWallHandleDown(room, i, e)}
                         />
                         <rect
                           x={p.col * CELL - 9} y={p.row * CELL - 9} width={18} height={18} rx={2}
                           fill="hsl(var(--card))" stroke="hsl(var(--accent))" strokeWidth={2}
                           className="cursor-handle-circle"
                           {...cornerHover(room, p.col, p.row)}
                           onPointerDown={(e) => onVertexHandleDown(room, i, e)}
                         />
                      </g>
                    );
                  })}
                </g>
              );
            })()}
            {selected && !hasPoly && stretchable && (() => {
              const L = room.col * CELL, T = room.row * CELL, R = (room.col + room.w) * CELL, B = (room.row + room.h) * CELL, MX = (L + R) / 2, MY = (T + B) / 2;
              const handles = [
                { edge: 'n', x: MX, y: T, c: 'ns-resize' },
                { edge: 's', x: MX, y: B, c: 'ns-resize' },
                { edge: 'w', x: L, y: MY, c: 'ew-resize' },
                { edge: 'e', x: R, y: MY, c: 'ew-resize' },
                { edge: 'nw', x: L, y: T, c: 'nwse-resize' },
                { edge: 'ne', x: R, y: T, c: 'nesw-resize' },
                { edge: 'sw', x: L, y: B, c: 'nesw-resize' },
                { edge: 'se', x: R, y: B, c: 'nwse-resize' },
              ];
              return handles.map((h) => (
                <rect
                  key={h.edge}
                  x={h.x - 10} y={h.y - 10} width={20} height={20} rx={3}
                  fill="white" stroke="hsl(var(--accent))" strokeWidth={2}
                  style={{ cursor: h.c }}
                  pointerEvents="all"
                  {...(h.edge.length === 2 ? cornerHover(room, h.x / CELL, h.y / CELL) : {})}
                  onPointerDown={(e) => onResizeHandleDown(room, h.edge, e)}
                />
              ));
            })()}
          </g>
        );
      })}

      {/* Exterior wall targets for window/door placement. Shown only while a
          window/door tool is active; click a highlighted wall to drop the
          opening where the cursor sits along it. */}
      {activeOpening && outsideWalls.map((seg, i) => {
        const x1 = seg.a.col * CELL, y1 = seg.a.row * CELL, x2 = seg.b.col * CELL, y2 = seg.b.row * CELL;
        return (
          <line
            key={`ow-${i}`}
            x1={x1} y1={y1} x2={x2} y2={y2}
            stroke="hsl(var(--accent))" strokeWidth={9} strokeOpacity={0.22}
            pointerEvents="all" className="cursor-dim-select"
            onClick={(e) => {
              e.stopPropagation();
              if (justBoxedOpening.current) { justBoxedOpening.current = false; return; }
              const { col, row } = toGridFloat(e);
              const dx = seg.b.col - seg.a.col, dy = seg.b.row - seg.a.row;
              const L2 = dx * dx + dy * dy || 1;
              let t = ((col - seg.a.col) * dx + (row - seg.a.row) * dy) / L2;
              t = Math.max(0.15, Math.min(0.85, t));
              onAddOpening?.({ roomId: seg.room.id, wallIdx: seg.wallIdx, t, type: activeOpening });
            }}
          />
        );
      })}

      {/* Pasted windows/doors waiting to go on a wall: drawn just outside the
          building; drag one onto a wall to place it. The wall it will go on
          shows green while dragging. */}
      {[
        ...looseOpenings.filter((lo) => !activeFloorId || !lo.floorId || lo.floorId === activeFloorId),
        // A placed one being dragged off its wall: drawn where it would go.
        ...(openingDrag?.away ? [{ id: `drag-${openingDrag.id}`, type: openingDrag.type, width: openingDrag.width, col: openingDrag.away.col, row: openingDrag.away.row, ghostOf: openingDrag.id }] : []),
      ].map((lo) => {
        const dragging = looseDrag?.id === lo.id;
        const col = dragging ? looseDrag.col : lo.col, row = dragging ? looseDrag.row : lo.row;
        const snap = dragging ? looseDrag.snap : (lo.ghostOf ? openingDrag.away.snap : null);
        const lenPx = Math.max(12, ((lo.width || 36) / 12 / (cellWidthFt || 1)) * CELL);
        const th = Math.max(8, (0.5 / (cellWidthFt || 1)) * CELL);
        const sel = selectedLooseId === lo.id;
        const ink = snap ? '#16a34a' : (sel ? 'hsl(var(--accent))' : '#0f172a');
        // Placed on a wall: lie along it; loose: horizontal.
        let cx = col * CELL, cy = row * CELL, ang = 0;
        if (snap) {
          cx = (snap.a.col + snap.t * (snap.b.col - snap.a.col)) * CELL;
          cy = (snap.a.row + snap.t * (snap.b.row - snap.a.row)) * CELL;
          ang = Math.atan2(snap.b.row - snap.a.row, snap.b.col - snap.a.col) * 180 / Math.PI;
        }
        const label = `${lo.type === 'door' ? 'Door' : 'Window'} ${fmtFeet((lo.width || 36) / 12)}`;
        return (
          <g key={lo.id} data-loose-id={lo.ghostOf ? undefined : lo.id} pointerEvents={lo.ghostOf ? 'none' : undefined}>
            {snap && (
              <line x1={snap.a.col * CELL} y1={snap.a.row * CELL} x2={snap.b.col * CELL} y2={snap.b.row * CELL}
                stroke="#16a34a" strokeWidth={6} strokeOpacity={0.35} pointerEvents="none" />
            )}
            <g transform={`translate(${cx} ${cy}) rotate(${ang})`}
              style={{ cursor: dragging ? 'grabbing' : 'grab' }}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (e.button !== 0) return;
                e.preventDefault();
                onSelectLoose?.(lo.id);
                try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
                const p = toGridFloat(e);
                dragMoved.current = false;
                setLooseDrag({ id: lo.id, type: lo.type, width: lo.width, col: lo.col, row: lo.row, grabCol: p.col - lo.col, grabRow: p.row - lo.row, snap: null });
              }}
            >
              <rect x={-lenPx / 2 - 4} y={-th / 2 - 4} width={lenPx + 8} height={th + 8} fill="transparent" />
              <rect x={-lenPx / 2} y={-th / 2} width={lenPx} height={th}
                fill="#fff" stroke={ink} strokeWidth={2} strokeDasharray={snap ? undefined : '5 3'} />
              {lo.type === 'door' ? (
                // Door leaf standing open and its swing.
                <path d={`M ${-lenPx / 2} ${-th / 2} L ${-lenPx / 2} ${-th / 2 - lenPx} A ${lenPx} ${lenPx} 0 0 1 ${lenPx / 2} ${-th / 2}`}
                  fill="none" stroke={ink} strokeWidth={1.5} opacity={0.7} pointerEvents="none" />
              ) : (
                <line x1={-lenPx / 2} y1={0} x2={lenPx / 2} y2={0} stroke={ink} strokeWidth={1.5} pointerEvents="none" />
              )}
            </g>
            {!snap && !lo.ghostOf && (
              <text x={col * CELL} y={row * CELL - th / 2 - 8} textAnchor="middle" fontSize={12} fontWeight={600}
                fill={ink} pointerEvents="none"
                style={{ paintOrder: 'stroke', stroke: '#fff', strokeWidth: 3, strokeLinejoin: 'round' }}>
                {label} — drag onto a wall
              </text>
            )}
          </g>
        );
      })}

      {/* Box being dragged around a window/door, and the stretch of wall it
          will become. */}
      {openingBox && (() => {
        const x = Math.min(openingBox.startCol, openingBox.col) * CELL, y = Math.min(openingBox.startRow, openingBox.row) * CELL;
        const w = Math.abs(openingBox.col - openingBox.startCol) * CELL, h = Math.abs(openingBox.row - openingBox.startRow) * CELL;
        const hit = wallInBox(openingBox);
        const pa = hit && { col: hit.seg.a.col + hit.t0 * (hit.seg.b.col - hit.seg.a.col), row: hit.seg.a.row + hit.t0 * (hit.seg.b.row - hit.seg.a.row) };
        const pb = hit && { col: hit.seg.a.col + hit.t1 * (hit.seg.b.col - hit.seg.a.col), row: hit.seg.a.row + hit.t1 * (hit.seg.b.row - hit.seg.a.row) };
        const inches = hit ? Math.round(hit.lenFt * 12) : 0;
        return (
          <g pointerEvents="none">
            <rect x={x} y={y} width={w} height={h} fill="rgba(249,115,22,0.08)" stroke="#f97316" strokeWidth={1.5} strokeDasharray="5 3" />
            {hit && (
              <>
                <line x1={pa.col * CELL} y1={pa.row * CELL} x2={pb.col * CELL} y2={pb.row * CELL} stroke="#f97316" strokeWidth={6} strokeLinecap="butt" />
                <text x={(pa.col + pb.col) / 2 * CELL} y={(pa.row + pb.row) / 2 * CELL - 12} fontSize={12} fontWeight={700} textAnchor="middle"
                  fill="#c2410c" stroke="white" strokeWidth={3} paintOrder="stroke">
                  {`${Math.floor(inches / 12)}' ${inches % 12}"`}
                </text>
              </>
            )}
          </g>
        );
      })()}

      {/* Placed windows & doors along their wall. A window renders as a break
          in the wall (white insert + two thin parallel lines); a door keeps a
          swing arc. Width/height are stored properties, not visual. Click to
          select, drag to move along the wall, double-click to edit, Delete to
          remove. */}
      {(openings || []).map((op) => {
        const room = rooms.find((r) => r.id === op.roomId);
        if (!room) return null;
        // A door or open wall between two rooms is kept on each room; draw it
        // once (the pair moves, changes and deletes together).
        if (hiddenTwinIds.has(op.id)) return null;
        if (floorVisibleMap && floorVisibleMap[room.floorId] === false) return null;
        const ends = wallEnds(room, op.wallIdx);
        if (!ends) return null;
        const { A, B } = ends;
        const dx = B.col - A.col, dy = B.row - A.row;
        const L = Math.hypot(dx, dy) || 1;
        const ux = dx / L, uy = dy / L;
        const px = -uy, py = ux;
        const cx = A.col + op.t * (B.col - A.col);
        const cy = A.row + op.t * (B.row - A.row);
        const sel = selectedOpeningId === op.id || selectedOpeningIds.includes(op.id);
        // Windows bright yellow (they stand out on the dark walls), doors
        // brown-orange, selected bright orange; drawn a steady thickness on
        // screen at any zoom.
        const stroke = sel ? '#f97316' : op.type === 'window' ? '#facc15' : '#b45309';
        const interactive = mode === 'select';
        if (op.type === 'window') {
          // Wall-break symbol sized to the window's width: at 12" per cell a
          // 36" window spans 3 cells along the wall. Perpendicular extent is
          // fixed (wall thickness); height is a stored property only.
          const isHorzWall = Math.abs(dy) < 0.001;
          const alongFt = isHorzWall ? cellWidthFt : cellHeightFt;
          const alongCells = alongFt > 0 ? (op.width / 12) / alongFt : 2;
          const halfAlong = Math.max(0.5, alongCells / 2);
          const halfPerp = 4 / CELL;
          const corner = (al, pp) => ({ x: cx + al * ux + pp * px, y: cy + al * uy + pp * py });
          const c1 = corner(-halfAlong, -halfPerp), c2 = corner(halfAlong, -halfPerp);
          const c3 = corner(halfAlong, halfPerp), c4 = corner(-halfAlong, halfPerp);
          const X = (p) => p.x * CELL, Y = (p) => p.y * CELL;
          return (
            <g key={op.id} data-opening-id={op.id} data-floor-id={room.floorId} pointerEvents={interactive ? 'all' : 'none'} className={interactive ? 'cursor-dim-select' : ''}
              onPointerDown={interactive ? (e) => onOpeningPointerDown(op, e) : undefined}
              onClick={interactive ? (e) => { e.stopPropagation(); if (e.metaKey || e.ctrlKey) return; onSelectOpening?.(op.id, false, false); } : undefined}
              onDoubleClick={interactive ? (e) => { e.stopPropagation(); onSelectOpening?.(op.id, true); } : undefined}
              onContextMenu={interactive ? (e) => { e.preventDefault(); e.stopPropagation(); onSelectOpening?.(op.id, true); } : undefined}
            >
              <polygon points={`${X(c1)},${Y(c1)} ${X(c2)},${Y(c2)} ${X(c3)},${Y(c3)} ${X(c4)},${Y(c4)}`}
                fill="hsl(var(--card))" stroke="none" />
              <line x1={X(c1)} y1={Y(c1)} x2={X(c2)} y2={Y(c2)} stroke={stroke} strokeWidth={sel ? 3.0 : 2.5} vectorEffect="non-scaling-stroke" />
              <line x1={X(c4)} y1={Y(c4)} x2={X(c3)} y2={Y(c3)} stroke={stroke} strokeWidth={sel ? 3.0 : 2.5} vectorEffect="non-scaling-stroke" />
              {sel && interactive && openingEndHandles(op, corner(-halfAlong, 0), corner(halfAlong, 0), X, Y)}
            </g>
          );
        }
        // Door: architectural plan symbol — a wall break with a perpendicular
        // door leaf and a quarter-circle swing arc. Single doors have one
        // leaf; double doors have two mirroring leaves hinged at each jamb.
        // Width spans the opening (3' single / 6' double); the 7' height is a
        // stored property, not drawn.
        const dIsHorz = Math.abs(dy) < 0.001;
        const dAlongFt = dIsHorz ? cellWidthFt : cellHeightFt;
        const dAlong = dAlongFt > 0 ? (op.width / 12) / dAlongFt : 3;
        const dHalf = Math.max(0.5, dAlong / 2);
        // Swing orientation is screen-absolute: "Top/Bottom" = the vertical
        // screen axis, "Left/Right" = the horizontal screen axis. On a
        // horizontal wall, Left/Right picks the hinge end and Top/Bottom picks
        // the open side; on a vertical wall the roles swap. The leaf always
        // stays perpendicular to the wall. Grid coords map linearly to screen
        // (col→x, row→y), so the sign comparisons are screen-true.
        const swing = op.swing || 'bottom-right';
        const onWallP = (al) => ({ x: cx + al * ux, y: cy + al * uy });
        const perpP = (al, pp) => ({ x: cx + al * ux + pp * px, y: cy + al * uy + pp * py });
        const dX = (p) => p.x * CELL, dY = (p) => p.y * CELL;
        const isHorz = Math.abs(dx) >= Math.abs(dy);
        const perpDir = isHorz
          ? (swing.includes('top') ? -1 : 1) * Math.sign(py || 1)
          : (swing.includes('left') ? -1 : 1) * Math.sign(px || 1);
        // Quarter-arc sweep flag from the cross product of the two radius
        // vectors (center→from, center→to) so the arc bulges the right way for
        // any quadrant.
        const arcSweep = (center, from, to) => {
          const ax = from.x - center.x, ay = from.y - center.y;
          const bx = to.x - center.x, by = to.y - center.y;
          return ax * by - ay * bx < 0 ? 0 : 1;
        };
        let doorContent;
        if (op.doorType === 'opening') {
          // Wall opening: the wall is simply open, a gap with a short jamb
          // line at each side, no door.
          const g1 = onWallP(-dHalf), g2 = onWallP(dHalf);
          const j1a = perpP(-dHalf, 0.25), j1b = perpP(-dHalf, -0.25), j2a = perpP(dHalf, 0.25), j2b = perpP(dHalf, -0.25);
          doorContent = (
            <>
              <line x1={dX(g1)} y1={dY(g1)} x2={dX(g2)} y2={dY(g2)} stroke="hsl(var(--card))" strokeWidth={6} />
              <line x1={dX(g1)} y1={dY(g1)} x2={dX(g2)} y2={dY(g2)} stroke={stroke} strokeWidth={sel ? 2.5 : 2.0} vectorEffect="non-scaling-stroke" strokeDasharray="4 3" />
              <line x1={dX(j1a)} y1={dY(j1a)} x2={dX(j1b)} y2={dY(j1b)} stroke={stroke} strokeWidth={sel ? 3.5 : 3.0} vectorEffect="non-scaling-stroke" />
              <line x1={dX(j2a)} y1={dY(j2a)} x2={dX(j2b)} y2={dY(j2b)} stroke={stroke} strokeWidth={sel ? 3.5 : 3.0} vectorEffect="non-scaling-stroke" />
            </>
          );
        } else if (op.doorType === 'garage') {
          // Garage door: a single straight line spanning the opening along the
          // wall (no swing arc). Width/height (default 8' x 9') are takeoff
          // data only.
          const g1 = onWallP(-dHalf), g2 = onWallP(dHalf);
          doorContent = (
            <>
              <line x1={dX(g1)} y1={dY(g1)} x2={dX(g2)} y2={dY(g2)} stroke="hsl(var(--card))" strokeWidth={6} />
              <line x1={dX(g1)} y1={dY(g1)} x2={dX(g2)} y2={dY(g2)} stroke={stroke} strokeWidth={sel ? 3.5 : 3.0} vectorEffect="non-scaling-stroke" />
            </>
          );
        } else if (op.doorType === 'double') {
          // Two leaves hinged at the jambs, both opening to the same side; each
          // leaf is half the opening and arcs run from the center to each tip.
          const leftHinge = onWallP(-dHalf);
          const rightHinge = onWallP(dHalf);
          const center = onWallP(0);
          const leftTip = perpP(-dHalf, perpDir * dHalf);
          const rightTip = perpP(dHalf, perpDir * dHalf);
          const halfR = dHalf * CELL;
          doorContent = (
            <>
              <line x1={dX(leftHinge)} y1={dY(leftHinge)} x2={dX(rightHinge)} y2={dY(rightHinge)} stroke="hsl(var(--card))" strokeWidth={6} />
              <path d={`M ${dX(center)} ${dY(center)} A ${halfR} ${halfR} 0 0 ${arcSweep(leftHinge, center, leftTip)} ${dX(leftTip)} ${dY(leftTip)}`}
                fill="none" stroke={stroke} strokeWidth={sel ? 2.5 : 2.0} vectorEffect="non-scaling-stroke" />
              <path d={`M ${dX(center)} ${dY(center)} A ${halfR} ${halfR} 0 0 ${arcSweep(rightHinge, center, rightTip)} ${dX(rightTip)} ${dY(rightTip)}`}
                fill="none" stroke={stroke} strokeWidth={sel ? 2.5 : 2.0} vectorEffect="non-scaling-stroke" />
              <line x1={dX(leftHinge)} y1={dY(leftHinge)} x2={dX(leftTip)} y2={dY(leftTip)} stroke={stroke} strokeWidth={sel ? 3.0 : 2.5} vectorEffect="non-scaling-stroke" />
              <line x1={dX(rightHinge)} y1={dY(rightHinge)} x2={dX(rightTip)} y2={dY(rightTip)} stroke={stroke} strokeWidth={sel ? 3.0 : 2.5} vectorEffect="non-scaling-stroke" />
            </>
          );
        } else if (op.doorType === 'sliding') {
          // Sliding door: two panels that overlap at the center on slightly
          // offset parallel tracks, giving a "jogged" appearance at the
          // meeting stile. The jog is a fixed visual offset (independent of
          // the configured width/height) so the symbol keeps its character
          // at any door size.
          const jog = 3 / CELL;
          const lp1 = perpP(-dHalf, -jog), lp2 = perpP(0, -jog);
          const rp1 = perpP(0, jog), rp2 = perpP(dHalf, jog);
          doorContent = (
            <>
              <line x1={dX(onWallP(-dHalf))} y1={dY(onWallP(-dHalf))} x2={dX(onWallP(dHalf))} y2={dY(onWallP(dHalf))} stroke="hsl(var(--card))" strokeWidth={6} />
              <line x1={dX(lp1)} y1={dY(lp1)} x2={dX(lp2)} y2={dY(lp2)} stroke={stroke} strokeWidth={sel ? 3.0 : 2.5} vectorEffect="non-scaling-stroke" />
              <line x1={dX(rp1)} y1={dY(rp1)} x2={dX(rp2)} y2={dY(rp2)} stroke={stroke} strokeWidth={sel ? 3.0 : 2.5} vectorEffect="non-scaling-stroke" />
            </>
          );
        } else {
          const hingeAl = isHorz
            ? (swing.includes('left') ? -1 : 1) * Math.sign(ux || 1) * dHalf
            : (swing.includes('top') ? -1 : 1) * Math.sign(uy || 1) * dHalf;
          const dHinge = onWallP(hingeAl);
          const dFree = onWallP(-hingeAl);
          const dTip = perpP(hingeAl, perpDir * dAlong);
          const dR = dAlong * CELL;
          doorContent = (
            <>
              <line x1={dX(dFree)} y1={dY(dFree)} x2={dX(dHinge)} y2={dY(dHinge)} stroke="hsl(var(--card))" strokeWidth={6} />
              <path d={`M ${dX(dFree)} ${dY(dFree)} A ${dR} ${dR} 0 0 ${arcSweep(dHinge, dFree, dTip)} ${dX(dTip)} ${dY(dTip)}`}
                fill="none" stroke={stroke} strokeWidth={sel ? 2.5 : 2.0} vectorEffect="non-scaling-stroke" />
              <line x1={dX(dHinge)} y1={dY(dHinge)} x2={dX(dTip)} y2={dY(dTip)} stroke={stroke} strokeWidth={sel ? 3.0 : 2.5} vectorEffect="non-scaling-stroke" />
            </>
          );
        }
        return (
          <g key={op.id} data-opening-id={op.id} data-floor-id={room.floorId} pointerEvents={interactive ? 'all' : 'none'} className={interactive ? 'cursor-dim-select' : ''}
            onPointerDown={interactive ? (e) => onOpeningPointerDown(op, e) : undefined}
            onClick={interactive ? (e) => { e.stopPropagation(); if (e.metaKey || e.ctrlKey) return; onSelectOpening?.(op.id, false, false); } : undefined}
            onDoubleClick={interactive ? (e) => { e.stopPropagation(); onSelectOpening?.(op.id, true); } : undefined}
            onContextMenu={interactive ? (e) => { e.preventDefault(); e.stopPropagation(); onOpeningContextMenu?.(op, e); } : undefined}
          >
            {doorContent}
            {sel && interactive && openingEndHandles(op, onWallP(-dHalf), onWallP(dHalf), dX, dY)}
          </g>
        );
      })}

      {mode === 'angle-edit' && anglePick && (
        <line x1={anglePick.a.col * CELL} y1={anglePick.a.row * CELL} x2={anglePick.b.col * CELL} y2={anglePick.b.row * CELL}
          stroke="#d946ef" strokeWidth={5} strokeLinecap="round" pointerEvents="none" />
      )}
      {/* Wall segments: tap one to grab its nearest endpoint, then tap another
          wall to drop a vertical/horizontal dimension between the two points.
          Includes angled/diagonal walls, not just axis-aligned ones. */}
      {(mode === 'dimension' || mode === 'angle-edit') && wallSegs.map((seg, i) => {
        const x1 = seg.a.col * CELL, y1 = seg.a.row * CELL, x2 = seg.b.col * CELL, y2 = seg.b.row * CELL;
        const isHover = dimHoverSeg === i;
        return (
          <g key={`ws-${i}`}>
            <line
              x1={x1} y1={y1} x2={x2} y2={y2}
              stroke="transparent" strokeWidth={14}
              pointerEvents="all"
              className="cursor-dim-select"
              onPointerEnter={() => setDimHoverSeg(i)}
              onPointerLeave={() => setDimHoverSeg((cur) => (cur === i ? null : cur))}
              onClick={(e) => { e.stopPropagation(); if (mode === 'angle-edit') onAngleWallClick(seg); else onWallClick(seg, e); }}
            />
            {isHover && (
              <line
                x1={x1} y1={y1} x2={x2} y2={y2}
                stroke="hsl(var(--destructive))" strokeWidth={4} strokeOpacity={0.7}
                pointerEvents="none"
              />
            )}
          </g>
        );
      })}
      {mode === 'dimension' && dimFirstPt && (
        <circle
          cx={dimFirstPt.col * CELL} cy={dimFirstPt.row * CELL} r={7}
          fill="#22c55e" stroke="white" strokeWidth={2} pointerEvents="none"
        />
      )}


      {/* Live large length readout while dragging a boundary dimension
          endpoint in Select mode — same card style as the placement preview,
          positioned at the moving endpoint so it follows the stretch. */}
      {bdEndpointDrag && (() => {
        const d = (dimensions || []).find((x) => x.id === bdEndpointDrag.id);
        if (!d) return null;
        const movingCol = bdEndpointDrag.which === 'a' ? d.x1 : d.x2;
        const movingRow = bdEndpointDrag.which === 'a' ? d.y1 : d.y2;
        const lenFt = Math.hypot((d.x2 - d.x1) * cellWidthFt, (d.y2 - d.y1) * cellHeightFt);
        const ang = ((Math.atan2(-(d.y2 - d.y1) * cellHeightFt, (d.x2 - d.x1) * cellWidthFt) * 180 / Math.PI) % 180 + 180) % 180;
        const off = Math.min(Math.abs(ang), Math.abs(ang - 90), Math.abs(ang - 180));
        const label = off < 0.05 ? fmtFeet(lenFt) : `${fmtFeet(lenFt)} · ${Math.round(ang * 10) / 10}°`;
        return <DistanceReadoutCard x={movingCol * CELL} y={Math.max(28, movingRow * CELL - 28)} label={label} />;
      })()}

      {/* Free dimension tool: every dimension end as a dot (the snap points),
          and a green ring where the pointer has locked onto one. */}
      {/* Angle tool: the line under the pointer, the lines picked, and the arc
          following the pointer once both are picked. */}
      {mode === 'angle-measure' && angMeas && (() => {
        const { l1, l2, hover, cur } = angMeas;
        const seg = (l, key, w, op) => l && <line key={key} x1={l.a.col * CELL} y1={l.a.row * CELL} x2={l.b.col * CELL} y2={l.b.row * CELL}
          stroke="hsl(var(--accent))" strokeWidth={w} strokeOpacity={op} strokeLinecap="round" />;
        const sec = l1 && l2 && cur ? angleSector(l1, l2, cur) : null;
        return (
          <g pointerEvents="none">
            {seg(hover, 'hv', DIM_STROKE * 2.2, 0.35)}
            {seg(l1, 'l1', DIM_STROKE * 1.6, 0.9)}
            {seg(l2, 'l2', DIM_STROKE * 1.6, 0.9)}
            {sec && angleMark(sec.v, sec.a, sec.b, { preview: true, rCells: sec.r, ext: [l1, l2] })}
          </g>
        );
      })()}

      {mode === 'boundary-dimension' && (() => {
        const ring = freeDim ? [freeDim.a, freeDim.b].filter((q) => q.end) : (freeHover?.end ? [freeHover] : []);
        return (
          <g pointerEvents="none">
            {dimEnds().map((q, i) => (
              <circle key={`de-${i}`} cx={q.col * CELL} cy={q.row * CELL} r={6} fill="hsl(var(--accent))" fillOpacity={0.9} />
            ))}
            {ring.map((q, i) => (
              <circle key={`dr-${i}`} cx={q.col * CELL} cy={q.row * CELL} r={16} fill="none" stroke="#16a34a" strokeWidth={4} />
            ))}
          </g>
        );
      })()}

      {/* Free dimension being dragged out, with its length. */}
      {freeDim && (() => {
        const { a, b: end } = freeDim;
        if (Math.hypot(end.col - a.col, end.row - a.row) < 0.05) return null;
        const px1 = a.col * CELL, py1 = a.row * CELL, px2 = end.col * CELL, py2 = end.row * CELL;
        const dx = px2 - px1, dy = py2 - py1, len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len, ny = dx / len;
        const lenFt = Math.hypot((end.col - a.col) * cellWidthFt, (end.row - a.row) * cellHeightFt);
        return (
          <g pointerEvents="none">
            <line x1={px1} y1={py1} x2={px2} y2={py2} stroke="hsl(var(--accent))" strokeWidth={DIM_STROKE} strokeDasharray="18 9" />
            {/* Arrowheads only: inside on a long one, outside pointing in on a short one. */}
            {(() => {
              const ux = dx / len, uy = dy / len;
              const inside = len > 4 * DIM_ARROW_LEN;
              const k0 = inside ? 1 : -1;
              return [[px1, py1, k0], [px2, py2, -k0]].map(([ex, ey, k], i) => (
                <g key={`fa-${i}`}>
                  <polygon fill="hsl(var(--accent))"
                    points={`${ex},${ey} ${ex + k * ux * DIM_ARROW_LEN + nx * DIM_ARROW_HALF},${ey + k * uy * DIM_ARROW_LEN + ny * DIM_ARROW_HALF} ${ex + k * ux * DIM_ARROW_LEN - nx * DIM_ARROW_HALF},${ey + k * uy * DIM_ARROW_LEN - ny * DIM_ARROW_HALF}`} />
                  {!inside && <line x1={ex} y1={ey} x2={ex + k * ux * (DIM_ARROW_LEN + 24)} y2={ey + k * uy * (DIM_ARROW_LEN + 24)} stroke="hsl(var(--accent))" strokeWidth={DIM_STROKE} />}
                </g>
              ));
            })()}
            <DistanceReadoutCard x={px2} y={Math.max(28, py2 - 28)} label={(() => {
              // Not straight across or up and down: its angle too, from
              // horizontal (0-180, up counted positive), to a tenth of a degree.
              const ang = ((Math.atan2(-(end.row - a.row) * cellHeightFt, (end.col - a.col) * cellWidthFt) * 180 / Math.PI) % 180 + 180) % 180;
              const off = Math.min(Math.abs(ang), Math.abs(ang - 90), Math.abs(ang - 180));
              return off < 0.05 ? fmtFeet(lenFt) : `${fmtFeet(lenFt)} · ${(Math.round(ang * 10) / 10)}°`;
            })()} />
          </g>
        );
      })()}

      {/* Vertex hotspots in Dimension mode: click any polygon vertex to drop an
          angle dimension measuring the interior angle at that corner. Shown
          for every visible polygon room so a dimension can be created without
          first selecting the room (rooms aren't selectable in Dimension mode). */}
      {mode === 'dimension' && rooms.flatMap((room) => {
        if (!Array.isArray(room.polyPts) || room.polyPts.length < 3) return [];
        if (floorVisibleMap && floorVisibleMap[room.floorId] === false) return [];
        return room.polyPts.map((p, i) => (
          <circle
            key={`vh-${room.id}-${i}`}
            cx={p.col * CELL} cy={p.row * CELL} r={9}
            fill="hsl(var(--accent))" fillOpacity={0.25}
            stroke="hsl(var(--accent))" strokeWidth={1.5}
            pointerEvents="all"
            className="cursor-dim-select"
            onClick={(e) => { e.stopPropagation(); onAddAngleDimension?.({ roomId: room.id, vertexIdx: i }); }}
          />
        ));
      })}

      {/* Angle dimensions: interior angle arc at a polygon vertex. */}
      {(angleDimensions || []).map((ad) => {
        // Measured angle (Measure > Angle): a corner and a point on each side.
        if (ad.v && ad.a && ad.b) {
          if (ad.floorId && floorVisibleMap && floorVisibleMap[ad.floorId] === false) return null;
          if (ad.floorId && notationsVisibleMap && notationsVisibleMap[ad.floorId] === false) return null;
          const selected = selectedAngleDimensionId === ad.id || selectedAngleDimensionIds.includes(ad.id);
          return (
            <g key={ad.id} data-floor-id={ad.floorId || undefined}
               style={{ cursor: 'pointer' }}
               pointerEvents={mode === 'angle-measure' || mode === 'boundary-dimension' ? 'none' : 'all'}
               onPointerDown={(e) => e.stopPropagation()}
               onClick={(e) => { e.stopPropagation(); onSelectAngleDimension?.(ad.id); }}>
              {angleMark(ad.v, ad.a, ad.b, { selected, rCells: ad.r || null, ext: ad.r ? [ad.l1, ad.l2] : null })}
            </g>
          );
        }
        const room = rooms.find((r) => r.id === ad.roomId);
        if (!room || !Array.isArray(room.polyPts) || room.polyPts.length < 3) return null;
        if (floorVisibleMap && floorVisibleMap[room.floorId] === false) return null;
        // Hide angle notations when this floor's NOTATIONS toggle is off.
        if (notationsVisibleMap && room.floorId && notationsVisibleMap[room.floorId] === false) return null;
        const pts = room.polyPts;
        const n = pts.length;
        const i = ((ad.vertexIdx % n) + n) % n;
        const cur = pts[i];
        const prev = pts[(i - 1 + n) % n];
        const next = pts[(i + 1) % n];
        const cx = cur.col * CELL, cy = cur.row * CELL;
        // Screen-clockwise wall direction: atan2(rowDelta, colDelta) in degrees,
        // normalized 0..360 — horizontal wall = 0/180, vertical (downward) = 90.
        const angOf = (dy, dx) => {
          let a = (Math.atan2(dy, dx) * 180) / Math.PI;
          if (a < 0) a += 360;
          return a;
        };
        const aIn = angOf(cur.row - prev.row, cur.col - prev.col);
        const aOut = angOf(next.row - cur.row, next.col - cur.col);
        // Clockwise turn from the incoming wall to the outgoing wall; the
        // interior angle = 180 - turn (mapped to 0..360 so concave corners read
        // as reflex angles instead of their exterior).
        let turn = aOut - aIn; if (turn < 0) turn += 360;
        let interior = 180 - turn; if (interior < 0) interior += 360;
        const deg = Math.round(interior);
        const r = 22;
        // Arc inside the corner: from the reverse-incoming wall (toward prev)
        // to the outgoing wall (toward next), counter-clockwise on screen so it
        // subtends the interior angle.
        const startA = ((aIn + 180) % 360) * Math.PI / 180;
        const endA = (aOut % 360) * Math.PI / 180;
        const sx = cx + r * Math.cos(startA), sy = cy + r * Math.sin(startA);
        const ex = cx + r * Math.cos(endA), ey = cy + r * Math.sin(endA);
        const largeArc = interior > 180 ? 1 : 0;
        const sweep = 0;
        const selected = selectedAngleDimensionId === ad.id || selectedAngleDimensionIds.includes(ad.id);
        const stroke = selected ? 'hsl(var(--accent))' : DIM_COLOR;
        const bisA = (((aIn + 180) - interior / 2 + 360) % 360) * Math.PI / 180;
        const tx = cx + (r + 36) * Math.cos(bisA);
        const ty = cy + (r + 36) * Math.sin(bisA);
        return (
          <g
            key={ad.id}
            data-floor-id={room.floorId}
            style={{ cursor: 'pointer' }}
            pointerEvents="all"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); onSelectAngleDimension?.(ad.id); }}
          >
            <path d={`M ${sx} ${sy} A ${r} ${r} 0 ${largeArc} ${sweep} ${ex} ${ey}`}
                  fill="none" stroke={stroke} strokeWidth={DIM_STROKE} pointerEvents="none" />
            <text x={tx} y={ty} fontSize={DIM_FONT} fontWeight={600} textAnchor="middle" dominantBaseline="central"
                  fill={selected ? 'hsl(var(--accent))' : 'hsl(var(--foreground))'}
                  style={{ paintOrder: 'stroke', stroke: 'hsl(var(--card))', strokeWidth: 8, strokeLinejoin: 'round' }}
                  pointerEvents="none">{deg}°</text>
          </g>
        );
      })}

      {/* Dimensions: tap to select (Select mode), drag to move, Delete to remove. */}
      {(dimensions || []).map((d) => {
        // Hide linear notations when this floor's NOTATIONS toggle is off.
        if (notationsVisibleMap && d.floorId && notationsVisibleMap[d.floorId] === false) return null;
        const px1 = d.x1 * CELL, py1 = d.y1 * CELL, px2 = d.x2 * CELL, py2 = d.y2 * CELL;
        const dx = px2 - px1, dy = py2 - py1;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len, uy = dy / len;
        const nx = -uy, ny = ux;
        const cap = DIM_CAP;
        const midX = (px1 + px2) / 2, midY = (py1 + py2) / 2;
        const selected = selectedDimensionId === d.id || (selectedDimensionIds?.includes(d.id) ?? false);
        const stroke = selected ? 'hsl(var(--accent))' : DIM_COLOR;
        const distCells = Math.hypot(d.x2 - d.x1, d.y2 - d.y1);
        // A vertical dimension (between two horizontal edges) measures in rows,
        // so it uses the cell height; a horizontal one measures in cols → width.
        const isVert = Math.abs(d.x2 - d.x1) < 0.001;
        const cellFt = isVert ? cellHeightFt : cellWidthFt;
        return (
          <g key={d.id} data-floor-id={d.floorId || undefined}>
            {/* Invisible wide hit-target so the dimension is directly clickable
                and draggable. Rendered on top of rooms (dimensions paint later),
                so it reliably wins the hit-test instead of the proximity hack. */}
            {/* (Not while the Dimension tool is on: clicks there place points,
                often right on another dimension; a box selects instead.) */}
            <line x1={px1} y1={py1} x2={px2} y2={py2} stroke="transparent" strokeWidth={18}
              pointerEvents={mode === 'boundary-dimension' || mode === 'angle-measure' ? 'none' : 'all'} className="cursor-dim-select"
              onPointerDown={(e) => onDimensionPointerDown(d, e)} />
            <line x1={px1} y1={py1} x2={px2} y2={py2} stroke={stroke} strokeWidth={DIM_STROKE} pointerEvents="none" />
            {/* End ticks on room dimensions; free dimensions have arrowheads. */}
            {!d.boundary && (
              <>
                <line x1={px1 + nx * cap} y1={py1 + ny * cap} x2={px1 - nx * cap} y2={py1 - ny * cap} stroke={stroke} strokeWidth={DIM_STROKE} pointerEvents="none" />
                <line x1={px2 + nx * cap} y1={py2 + ny * cap} x2={px2 - nx * cap} y2={py2 - ny * cap} stroke={stroke} strokeWidth={DIM_STROKE} pointerEvents="none" />
              </>
            )}
            {/* Free dimensions: an arrowhead at each end. On a long dimension they
                sit inside pointing out; on a short one they sit outside pointing in, each with a short
                tail line (the usual drafting style), so no end gets a bar. */}
            {d.boundary && (() => {
              const inside = len > 4 * DIM_ARROW_LEN;
              const k = inside ? 1 : -1; // +1: base toward the middle; -1: base outside
              const tail = DIM_ARROW_LEN + 24;
              return [[px1, py1, k], [px2, py2, -k]].map(([ex, ey, kk], i) => (
                <g key={`ar-${i}`} pointerEvents="none">
                  <polygon fill={stroke}
                    points={`${ex},${ey} ${ex + kk * ux * DIM_ARROW_LEN + nx * DIM_ARROW_HALF},${ey + kk * uy * DIM_ARROW_LEN + ny * DIM_ARROW_HALF} ${ex + kk * ux * DIM_ARROW_LEN - nx * DIM_ARROW_HALF},${ey + kk * uy * DIM_ARROW_LEN - ny * DIM_ARROW_HALF}`} />
                  {!inside && (
                    <line x1={ex} y1={ey} x2={ex + kk * ux * tail} y2={ey + kk * uy * tail} stroke={stroke} strokeWidth={DIM_STROKE} />
                  )}
                </g>
              ));
            })()}
            <text
              x={midX} y={midY} fontSize={DIM_FONT} fontWeight={600} textAnchor="middle" dominantBaseline="central"
              fill={selected ? 'hsl(var(--accent))' : 'hsl(var(--foreground))'}
              style={{ paintOrder: 'stroke', stroke: 'hsl(var(--card))', strokeWidth: 8, strokeLinejoin: 'round' }}
              pointerEvents="none"
            >
              {fmtDist(distCells, cellFt)}
            </text>
          </g>
        );
      })}

      {/* End handles of the selected free dimension(s) only, drawn after every
          dimension so they sit on top: where two dimensions share an end, the
          handle you grab always belongs to the one you selected. */}
      {mode === 'select' && (dimensions || []).map((d) => {
        if (!d.boundary) return null;
        if (!(selectedDimensionId === d.id || (selectedDimensionIds?.includes(d.id) ?? false))) return null;
        if (notationsVisibleMap && d.floorId && notationsVisibleMap[d.floorId] === false) return null;
        return ['a', 'b'].map((which) => (
          <circle
            key={`bdep-${d.id}-${which}`}
            data-floor-id={d.floorId || undefined}
            cx={(which === 'a' ? d.x1 : d.x2) * CELL} cy={(which === 'a' ? d.y1 : d.y2) * CELL} r={6}
            fill="hsl(var(--card))" stroke="hsl(var(--accent))" strokeWidth={2}
            style={{ cursor: 'move' }}
            pointerEvents="all"
            onPointerDown={(e) => onBoundaryEndpointDown(d, which, e)}
          />
        ));
      })}

      {/* Typed-size room: its outline follows the pointer until clicked. */}
      {placeRoomSize && placeAt && mode === 'draw' && (
        <rect pointerEvents="none" x={placeAt.col * CELL} y={placeAt.row * CELL}
          width={placeRoomSize.w * CELL} height={placeRoomSize.h * CELL}
          fill="hsl(var(--accent) / 0.12)" stroke="hsl(var(--accent))" strokeWidth={2} strokeDasharray="4 2" />
      )}

      {previewRect && (
        <g pointerEvents="none">
          <rect x={previewRect.x} y={previewRect.y} width={previewRect.w} height={previewRect.h} fill={drawingBoundary ? 'rgba(51,65,85,0.08)' : 'hsl(var(--accent) / 0.15)'} stroke={drawingBoundary ? '#334155' : 'hsl(var(--accent))'} strokeWidth={drawingBoundary ? 2.5 : 2} strokeDasharray={drawingBoundary ? '10 5' : '4 2'} />
          <text
            x={previewRect.x + previewRect.w / 2}
            y={Math.max(14, previewRect.y - 6)}
            fontSize={12} fontWeight={600} textAnchor="middle"
            fill="hsl(var(--accent))"
            style={{ paintOrder: 'stroke', stroke: 'hsl(var(--card))', strokeWidth: 3, strokeLinejoin: 'round' }}
          >
            {fmtDist(previewRect.w / CELL, cellWidthFt)} × {fmtDist(previewRect.h / CELL, cellHeightFt)}
          </text>
        </g>
      )}

      {/* Live room size while dragging any edit-point handle (vertex or wall
          midpoint in Edit Points) or a resize handle (Select). Shows the
          overall bounding-box W×H above the room so it updates as the corner
          moves — same readout style as the draw-mode preview. */}
      {(() => {
        const activeId = vertexDrag?.roomId || wallDrag?.roomId || resizeDrag?.roomId;
        if (!activeId) return null;
        const room = rooms.find((r) => r.id === activeId);
        if (!room) return null;
        let minCol, maxCol, minRow, maxRow;
        if (Array.isArray(room.polyPts) && room.polyPts.length >= 3) {
          minCol = Math.min(...room.polyPts.map((p) => p.col));
          maxCol = Math.max(...room.polyPts.map((p) => p.col));
          minRow = Math.min(...room.polyPts.map((p) => p.row));
          maxRow = Math.max(...room.polyPts.map((p) => p.row));
        } else {
          minCol = room.col; maxCol = room.col + room.w;
          minRow = room.row; maxRow = room.row + room.h;
        }
        const wCells = Math.abs(maxCol - minCol);
        const hCells = Math.abs(maxRow - minRow);
        const px = Math.min(minCol, maxCol) * CELL;
        const py = Math.min(minRow, maxRow) * CELL;
        const pw = wCells * CELL;
        return (
          <g pointerEvents="none">
            <rect
              x={Math.min(minCol, maxCol) * CELL} y={Math.min(minRow, maxRow) * CELL}
              width={wCells * CELL} height={hCells * CELL}
              fill="none" stroke="hsl(var(--accent))" strokeWidth={1.5} strokeDasharray="4 2"
            />
            <text
              x={px + pw / 2}
              y={Math.max(14, py - 6)}
              fontSize={12} fontWeight={600} textAnchor="middle"
              fill="hsl(var(--accent))"
              style={{ paintOrder: 'stroke', stroke: 'hsl(var(--card))', strokeWidth: 3, strokeLinejoin: 'round' }}
            >
              {fmtDist(wCells, cellWidthFt)} × {fmtDist(hCells, cellHeightFt)}
            </text>
          </g>
        );
      })()}

      {marquee && (() => {
        const mx = Math.min(marquee.startCol, marquee.col) * CELL;
        const my = Math.min(marquee.startRow, marquee.row) * CELL;
        const mw = Math.abs(marquee.col - marquee.startCol) * CELL;
        const mh = Math.abs(marquee.row - marquee.startRow) * CELL;
        return (
          <rect x={mx} y={my} width={mw} height={mh} fill="hsl(var(--accent) / 0.12)" stroke="hsl(var(--accent))" strokeWidth={1.5} strokeDasharray="4 2" pointerEvents="none" />
        );
      })()}

      {/* Wall-by-wall overlay: clicked vertices, connecting segments, and a
          rubber-band line to the cursor. Click the first vertex to close. */}
      {mode === 'wall' && wallPts.length > 0 && (
        <g pointerEvents="none">
          {/* Phantom alignment guides: when the cursor's column or row lines up
              with a previously placed wall vertex, project a dashed guide through
              that vertex so the user can snap the next segment parallel to it. */}
          {wallCursor && wallPts.map((p, i) => {
            const eps = 0.15;
            const guides = [];
            if (Math.abs(wallCursor.col - p.col) < eps) {
              guides.push(
                <line key={`wag-v-${i}`} x1={p.col * CELL} y1={0} x2={p.col * CELL} y2={gridRows * CELL}
                  stroke={wallInk} strokeWidth={1} strokeDasharray="3 3" opacity={0.6} />
              );
            }
            if (Math.abs(wallCursor.row - p.row) < eps) {
              guides.push(
                <line key={`wag-h-${i}`} x1={0} y1={p.row * CELL} x2={gridCols * CELL} y2={p.row * CELL}
                  stroke={wallInk} strokeWidth={1} strokeDasharray="3 3" opacity={0.6} />
              );
            }
            return guides;
          })}
          {wallPts.slice(1).map((p, i) => (
            <line
              key={`wl-${i}`}
              x1={wallPts[i].col * CELL} y1={wallPts[i].row * CELL}
              x2={p.col * CELL} y2={p.row * CELL}
              stroke={wallInk} strokeWidth={2}
            />
          ))}
          {wallCursor && (
            <line
              x1={wallPts[wallPts.length - 1].col * CELL} y1={wallPts[wallPts.length - 1].row * CELL}
              x2={wallCursor.col * CELL} y2={wallCursor.row * CELL}
              stroke={wallInk} strokeWidth={2} strokeDasharray="4 2"
            />
          )}
          {/* Locked to an angle: say which, with the wall's length. */}
          {wallCursor && wallCursor.angle != null && wallCursor.angle % 90 !== 0 && (() => {
            const last = wallPts[wallPts.length - 1];
            const lenFt = Math.hypot((wallCursor.col - last.col) * cellWidthFt, (wallCursor.row - last.row) * cellHeightFt);
            const x = wallCursor.col * CELL + 14, y = wallCursor.row * CELL - 14;
            const text = `${wallCursor.angle}° · ${fmtFeet(lenFt)}`;
            return (
              <g>
                <rect x={x - 4} y={y - 15} width={text.length * 8 + 8} height={21} rx={4} fill="#d946ef" />
                <text x={x} y={y} fontSize={14} fontWeight={700} fill="#fff">{text}</text>
              </g>
            );
          })()}
          {wallPts.length >= 3 && wallCursor && (() => {
            const f = wallPts[0];
            return Math.hypot(wallCursor.col - f.col, wallCursor.row - f.row) < 0.5 ? (
              <line
                x1={wallPts[wallPts.length - 1].col * CELL} y1={wallPts[wallPts.length - 1].row * CELL}
                x2={f.col * CELL} y2={f.row * CELL}
                stroke={wallInk} strokeWidth={2}
              />
            ) : null;
          })()}
          {wallPts.map((p, i) => (
            <circle
              key={`wp-${i}`} cx={p.col * CELL} cy={p.row * CELL} r={i === 0 ? 5.5 : 4.5}
              fill={i === 0 ? wallInk : 'hsl(var(--card))'}
              stroke={wallInk} strokeWidth={2}
            />
          ))}
        </g>
      )}

      {/* On an upper floor: the floor below's outline as a dashed guide, so it's
          easy to see whether this floor lines up with it. */}
      {/* Not while either floor is turned off in the Floor Manager. */}
      {floorBelowId && floorVisibleMap?.[floorBelowId] !== false && floorVisibleMap?.[activeFloorId] !== false && (() => {
        const segs = guideSegs;
        if (!segs.length) return null;
        const top = segs.reduce((m, [p]) => (p.row < m.row || (p.row === m.row && p.col < m.col) ? p : m), segs[0][0]);
        const belowName = floors[refFloorIdx]?.name || 'Floor below';
        return (
          <g pointerEvents="none">
            {segs.map(([p, q], i) => (
              <line key={`below-${i}`} x1={p.col * CELL} y1={p.row * CELL} x2={q.col * CELL} y2={q.row * CELL}
                stroke="#0f172a" strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="6 4" />
            ))}
            {/* Its corners: the snap points for this floor's boundary and walls. */}
            {(() => {
              const seen = new Set();
              return segs.flatMap(([p, q]) => [p, q]).filter((pt) => {
                const k = `${Math.round(pt.col * 100)},${Math.round(pt.row * 100)}`;
                if (seen.has(k)) return false;
                seen.add(k);
                return true;
              }).map((pt, i) => (
                <circle key={`bc-${i}`} cx={pt.col * CELL} cy={pt.row * CELL} r={3} fill="#0f172a" fillOpacity={0.55} />
              ));
            })()}
            {/* Where this floor's outside line sits exactly on the floor below's. */}
            {matchSegs.map(([p, q], i) => (
              <line key={`m-${i}`} x1={p.col * CELL} y1={p.row * CELL} x2={q.col * CELL} y2={q.row * CELL}
                stroke="#16a34a" strokeWidth={4} strokeOpacity={0.8} strokeLinecap="round" />
            ))}
            <text x={top.col * CELL + 4} y={top.row * CELL - 5} fontSize={10} fill="#475569"
              stroke="white" strokeWidth={3} paintOrder="stroke">{`${belowName} outline (guide) · green = lines up`}</text>
          </g>
        );
      })()}

      {/* Align plan to floor below: the clicked points (red on this floor's
          plan, green on the floor below) and the move between each pair. */}
      {mode === 'underlay-align' && alignPts.length > 0 && (
        <g pointerEvents="none">
          {alignPts.map((q, i) => (
            <g key={`al-${i}`}>
              {i % 2 === 1 && (
                <line x1={alignPts[i - 1].col * CELL} y1={alignPts[i - 1].row * CELL} x2={q.col * CELL} y2={q.row * CELL}
                  stroke="#475569" strokeWidth={1.5} strokeDasharray="4 3" />
              )}
              <circle cx={q.col * CELL} cy={q.row * CELL} r={6} fill="none" stroke={i % 2 ? '#16a34a' : '#dc2626'} strokeWidth={2.5} />
            </g>
          ))}
        </g>
      )}

      {mode === 'calibrate' && calA && calCursor && (() => {
        const x1 = calA.col * CELL, y1 = calA.row * CELL;
        const x2 = calCursor.col * CELL, y2 = calCursor.row * CELL;
        const lenFt = Math.hypot((calCursor.col - calA.col) * cellWidthFt, (calCursor.row - calA.row) * cellHeightFt);
        return (
          <g pointerEvents="none">
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#dc2626" strokeWidth={2} strokeDasharray="6 4" />
            <circle cx={x1} cy={y1} r={4} fill="#dc2626" />
            <circle cx={x2} cy={y2} r={4} fill="none" stroke="#dc2626" strokeWidth={2} />
            <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 8} fontSize={12} fontWeight={700} textAnchor="middle" fill="#dc2626" stroke="white" strokeWidth={3} paintOrder="stroke">
              {fmtDist(lenFt, 1)}
            </text>
          </g>
        );
      })()}

      {/* Room size beside a hovered corner handle: width × length and area. */}
      {hoverCorner && !vertexDrag && !resizeDrag && (() => {
        const room = rooms.find((r) => r.id === hoverCorner.roomId);
        if (!room) return null;
        const pts = getOutlinePoints(room);
        const xs = pts.map((q) => q.col), ys = pts.map((q) => q.row);
        const wFt = (Math.max(...xs) - Math.min(...xs)) * cellWidthFt;
        const hFt = (Math.max(...ys) - Math.min(...ys)) * cellHeightFt;
        const area = Math.round(roomFootprintAreaFt(room, cellWidthFt, cellHeightFt));
        const text = `${fmtFeet(wFt)} × ${fmtFeet(hFt)} · ${area.toLocaleString('en-US')} sq ft`;
        const x = hoverCorner.col * CELL + 14, y = hoverCorner.row * CELL - 14;
        const w = text.length * 6.6 + 12;
        return (
          <g pointerEvents="none">
            <rect x={x} y={y - 14} width={w} height={20} rx={4} fill="#0f172a" fillOpacity={0.85} />
            <text x={x + 6} y={y} fontSize={12} fontWeight={600} fill="white">{text}</text>
          </g>
        );
      })()}

      {/* Corner drag preview: the point, dashed lines from its neighbours, and
          (over another room's corner) the cut-out result in green. */}
      {vertexDrag?.target && vertexDrag.basePts && (() => {
        const t = vertexDrag.target;
        const pts = vertexDrag.basePts;
        const n = pts.length;
        const prev = pts[(vertexDrag.idx - 1 + n) % n], next = pts[(vertexDrag.idx + 1) % n];
        return (
          <g pointerEvents="none">
            {t.preview ? (
              <polygon points={t.preview.map((q) => `${q.col * CELL},${q.row * CELL}`).join(' ')}
                fill="rgba(22,163,74,0.12)" stroke="#16a34a" strokeWidth={2.5} strokeDasharray="8 4" />
            ) : (
              <polyline points={[prev, t, next].map((q) => `${q.col * CELL},${q.row * CELL}`).join(' ')}
                fill="none" stroke="hsl(var(--accent))" strokeWidth={1.5} strokeDasharray="5 4" />
            )}
            <rect x={t.col * CELL - 7} y={t.row * CELL - 7} width={14} height={14} rx={2}
              fill={t.subtractRoomId ? '#16a34a' : 'hsl(var(--card))'} stroke={t.subtractRoomId ? '#15803d' : 'hsl(var(--accent))'} strokeWidth={2} />
          </g>
        );
      })()}

      {snapHint && (mode === 'draw' || mode === 'wall') && (
        <g pointerEvents="none">
          {snapHint.snapped === 'corner'
            ? <rect x={snapHint.col * CELL - 6} y={snapHint.row * CELL - 6} width={12} height={12} fill="none" stroke="#16a34a" strokeWidth={2} />
            : <circle cx={snapHint.col * CELL} cy={snapHint.row * CELL} r={5} fill="none" stroke="#16a34a" strokeWidth={2} />}
          {snapHint.below && (
            <text x={snapHint.col * CELL + 10} y={snapHint.row * CELL - 8} fontSize={11} fontWeight={600} fill="#15803d"
              stroke="white" strokeWidth={3} paintOrder="stroke">
              {`${floors[refFloorIdx]?.name || 'Floor below'} ${snapHint.snapped === 'corner' ? 'corner' : 'wall'}`}
            </text>
          )}
        </g>
      )}


      {/* Boundary edit squares (while the Boundary tools are open): drag a
          corner to move it, or the middle of a straight side to stretch it. */}
      {editBoundary && floorVisibleMap?.[activeFloorId] !== false && (floorBoundaries?.[activeFloorId] || []).map((pts, pi) => (
        <g key={`be-${pi}`}>
          {pts.map((a, i) => {
            const b = pts[(i + 1) % pts.length];
            const horiz = Math.abs(a.row - b.row) < 1e-6, vert = Math.abs(a.col - b.col) < 1e-6;
            if (!horiz && !vert) return null;
            if (Math.hypot(b.col - a.col, b.row - a.row) * CELL < 44) return null;
            const mx = ((a.col + b.col) / 2) * CELL, my = ((a.row + b.row) / 2) * CELL;
            return (
              <rect key={`bw-${i}`} x={mx - 9} y={my - 9} width={18} height={18} rx={2}
                fill="white" stroke="#334155" strokeWidth={2}
                style={{ cursor: horiz ? 'ns-resize' : 'ew-resize' }} pointerEvents="all"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
                  const { col, row } = toGrid(e);
                  onBoundaryEditStart?.();
                  setBoundaryEdit({ poly: pi, i, kind: 'w', lastCol: col, lastRow: row });
                }} />
            );
          })}
          {pts.map((q, i) => (
            <rect key={`bv-${i}`} x={q.col * CELL - 9} y={q.row * CELL - 9} width={18} height={18} rx={2}
              fill="#334155" stroke="white" strokeWidth={2}
              style={{ cursor: 'move' }} pointerEvents="all"
              onPointerDown={(e) => {
                e.stopPropagation();
                try { svgRef.current.setPointerCapture(e.pointerId); } catch { /* non-real pointer */ }
                onBoundaryEditStart?.();
                setBoundaryEdit({ poly: pi, i, kind: 'v', lastCol: q.col, lastRow: q.row });
              }} />
          ))}
        </g>
      ))}

      {/* Zoom window: the box being dragged. */}
      {mode === 'zoom-window' && zoomBox && (
        <rect x={Math.min(zoomBox.c0, zoomBox.c1) * CELL} y={Math.min(zoomBox.r0, zoomBox.r1) * CELL}
          width={Math.abs(zoomBox.c1 - zoomBox.c0) * CELL} height={Math.abs(zoomBox.r1 - zoomBox.r0) * CELL}
          fill="rgba(59,130,246,0.08)" stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" pointerEvents="none" />
      )}
    </svg>
  );
}