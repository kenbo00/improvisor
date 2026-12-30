/**
 * Improvisor: the floor-plan drawing page. Holds the drawing state (floors,
 * rooms, openings, dimensions, plan underlay), undo/redo, file open/save
 * and the DXF export.
 */
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import CanvasScroller from '@/components/draw/CanvasScroller';
import PlanQuickActions from '@/components/draw/PlanQuickActions';
import { History, FilePlus, FolderOpen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/use-toast';
import DrawToolbar from '@/components/draw/DrawToolbar';
import { TAGLINE } from '@/components/draw/About';
import DrawCanvas from '@/components/draw/DrawCanvas';
import LayerManager from '@/components/draw/LayerManager';
import WallAngleDialog from '@/components/draw/WallAngleDialog';
import CornerAngleDialog from '@/components/draw/CornerAngleDialog';
import { interiorAngle, setCornerAngle } from '@/lib/cornerAngle';
import OpeningEditDialog from '@/components/draw/OpeningEditDialog';
import OpeningContextMenu from '@/components/draw/OpeningContextMenu';
import { getOutlinePoints } from '@/components/draw/unionOutline';
import { subtractAll, cleanPolygon, joinTouching, polygonArea, rectanglePieces, mergeThinRectangles, roomPolygons, snapEdgesToWalls } from '@/lib/polygonOps';
import SimpleModal from '@/components/draw/SimpleModal';

import ToolCard from '@/components/draw/ToolCard';
import CalibrateDialog from '@/components/draw/CalibrateDialog';
import PagePickerDialog from '@/components/draw/PagePickerDialog';
import { autoRoomsFromUnderlay, autoBoundaryFromUnderlay, pdfPageText, pickRoomName, snapOutlinesToWalls, measureOpeningInBox } from '@/lib/autoRooms';
import { pointInPoly } from '@/components/draw/roomGeometry';
import { loadPdfJs, renderPlanFile, openPdf, releaseUnderlay, isPdfFile, listPdfPages, releaseThumbs, initialPlacement, calibrateUnderlay, applyPaperScale, gridToFit, parseFtIn, fmtFeet, maxGridCells } from '@/lib/planUnderlay';
import { serializeDrawing, parseDrawing, readDrawingText, suggestDrawingFileName, pickDrawingSaveHandle, writeDrawingToHandle, downloadDrawing, pickDrawingToOpen, saveRecovery, clearRecovery, readDrawingFromHandle, newDocId, listRecentFiles, noteRecentFile, forgetRecentFile } from '@/lib/drawingFile';
import { FLOOR_COLOR_PALETTE } from '@/components/draw/FloorColorPicker';
import { buildFloorDxf, dxfOrigin } from '@/lib/dxfExport';
import { roomFootprintAreaFt } from '@/lib/geometry';
import { roomEdges, moveDimWithRoom, moveDimWithResize, reanchorDimensions, selectedRoomsConnected, simplifyCollinearPts, gridSettingsKey, loadGridSettings, stairRun } from '@/lib/drawingHelpers';

let roomSeq = 1;
let dimSeq = 1;
const DEFAULT_GRID = 100;
// A fresh canvas covers this many feet each way, whatever the cell size.
const DEFAULT_CANVAS_FT = 100;
let floorSeq = 1;



// A drawing's job details: name, customer and the job's address (street,
// city, state, ZIP).
const PROJECT_KEYS = ['name', 'customer', 'address', 'city', 'state', 'zip'];
// The job details from a form or file, every field a string (missing ones blank).
const projectFields = (p = {}) => Object.fromEntries(PROJECT_KEYS.map((k) => [k, p?.[k] || '']));

// A closed loop among dimensions that join end to end: { pts, ids } (the
// corner points in order and the dimensions in the loop), or null.
function findDimLoop(dims) {
  // Points within a thousandth of a cell count as the same corner.
  const key = (c, r) => `${Math.round(c * 1000)},${Math.round(r * 1000)}`;
  const nodes = new Map();
  // One node per corner; each dimension adds an edge between its two ends.
  const addNode = (c, r) => {
    const k = key(c, r);
    if (!nodes.has(k)) nodes.set(k, { pt: { col: c, row: r }, edges: [] });
    return k;
  };
  dims.forEach((d) => {
    const ka = addNode(d.x1, d.y1), kb = addNode(d.x2, d.y2);
    if (ka === kb) return;
    nodes.get(ka).edges.push({ to: kb, id: d.id });
    nodes.get(kb).edges.push({ to: ka, id: d.id });
  });
  // Find a closed loop: a depth-first search that meets a point it has
  // already reached by another dimension, then traces both paths back.
  let loop = null;
  const parent = new Map(); // node -> { from, id } it was reached by
  const depth = new Map();
  for (const [root] of nodes) {
    if (loop) break;
    if (depth.has(root)) continue;
    depth.set(root, 0); parent.set(root, null);
    const stack = [root];
    while (stack.length && !loop) {
      const cur = stack.pop();
      for (const ed of nodes.get(cur).edges) {
        if (parent.get(cur) && parent.get(cur).id === ed.id) continue;
        if (!depth.has(ed.to)) {
          depth.set(ed.to, depth.get(cur) + 1); parent.set(ed.to, { from: cur, id: ed.id });
          stack.push(ed.to);
        } else {
          // Two routes meet: walk both up to their common point.
          let a = cur, b = ed.to;
          const left = [a], right = [b], ids = [ed.id];
          while (a !== b) {
            if (depth.get(a) >= depth.get(b)) { ids.push(parent.get(a).id); a = parent.get(a).from; left.push(a); }
            else { ids.push(parent.get(b).id); b = parent.get(b).from; right.push(b); }
          }
          const keys = [...left, ...right.slice(0, -1).reverse()];
          if (keys.length >= 3) loop = { pts: keys.map((k) => nodes.get(k).pt), ids };
          break;
        }
      }
    }
  }
  return loop;
}

// Whether moving or stretching a room stops at the walls of the other rooms on
// its floor. Off for now: rooms move and stretch freely (the floor boundary
// still stops them).
const ROOMS_STOP_ROOMS = false;

// Room fields from older drawings that this app doesn't use (equipment and
// heat-loss settings): dropped when a drawing is opened.
const OLD_ROOM_FIELDS = new Set([
  'indoorUnits', 'indoorUnitId', 'indoorModel', 'infiltration', 'internal', 'indoorDesignTemp',
  'conditionedBasement', 'unconditionedBasement', 'duct', 'ducts', 'zoneId', 'systemId',
  'ceilingHeight', 'block', 'vaultRatio', 'vaultRise', 'vaultExtraWall',
]);

// The whole drawing page: holds every piece of the drawing in state and passes
// it to the toolbar, the tool row, the canvas and the Floor Manager.
export default function Takeoff() {
  const uid = 'guest';
  // Grid settings are a personal preference persisted per user, so each
  // user's snap resolution, grid size, and scale stick across sessions and
  // projects (they never change unless the user changes them).
  const savedGrid = useMemo(() => loadGridSettings(uid), [uid]);
  // The program opens on Draw ▸ Room.
  const [mode, setMode] = useState('select');
  const [rooms, setRooms] = useState([]);
  const [selectedRoomId, setSelectedRoomId] = useState(null);
  const [selectedRoomIds, setSelectedRoomIds] = useState([]);
  const [dimensions, setDimensions] = useState([]);
  const [selectedDimensionId, setSelectedDimensionId] = useState(null);
  // Multi-selected boundary dimensions (marquee in Boundary Dimension mode),
  // used by "Convert Selected to Room" to trace their outline into a room.
  const [selectedDimensionIds, setSelectedDimensionIds] = useState([]);
  // Angle dimensions annotate the interior angle at a polygon vertex; their
  // value is derived live from the room's polygon, so they only store which
  // vertex they attach to.
  const [angleDimensions, setAngleDimensions] = useState([]);
  // Floor boundary: the traced outline of each floor ({ [floorId]: [pts…] }).
  // The leftover (outline minus the rooms drawn on that floor) is worked out
  // live, so moving, resizing, deleting or undoing a room gives space back.
  const [floorBoundaries, setFloorBoundaries] = useState({});
  // What the Room / Wall by Wall tools are drawing: a room or the boundary.
  const [drawTarget, setDrawTarget] = useState('room');
  // A clicked leftover piece ({ floorId, idx }), for Make room / Delete.
  const [selectedLeftover, setSelectedLeftover] = useState(null);
  // A new room drawn on top of existing rooms: ask whether to cut it out of
  // them ({ newId, hostIds }). "Don't ask again" is remembered per browser.
  const [subtractPrompt, setSubtractPrompt] = useState(null);
  const [autoSubtract, setAutoSubtract] = useState(() => {
    try { return localStorage.getItem('improvisor.autoSubtract') === '1'; } catch { return false; }
  });
  const [selectedAngleDimensionId, setSelectedAngleDimensionId] = useState(null);
  // Angles picked by a Select box (several at once).
  const [selectedAngleDimensionIds, setSelectedAngleDimensionIds] = useState([]);
  // The grid starts at 6" cells, snapping to 6" (unless this user saved their own).
  const [cellWidthFt, setCellWidthFt] = useState(savedGrid?.cellWidthFt ?? 0.5);
  const [cellHeightFt, setCellHeightFt] = useState(savedGrid?.cellHeightFt ?? 0.5);
  // Snap resolution is independent of the visual grid; persisted per user so a
  // chosen snap (e.g. 6") sticks across sessions and projects.
  const [snapWidthFt, setSnapWidthFt] = useState(savedGrid?.snapWidthFt ?? 0.5);
  const [snapHeightFt, setSnapHeightFt] = useState(savedGrid?.snapHeightFt ?? 0.5);
  // A fresh canvas is 100 × 100; it grows when a plan needs more room, and an
  // opened drawing brings its own size.
  // (100 ft across at the starting cell size.)
  const [gridCols, setGridCols] = useState(() => Math.max(DEFAULT_GRID, Math.ceil(DEFAULT_CANVAS_FT / (savedGrid?.cellWidthFt ?? 0.5))));
  const [gridRows, setGridRows] = useState(() => Math.max(DEFAULT_GRID, Math.ceil(DEFAULT_CANVAS_FT / (savedGrid?.cellHeightFt ?? 0.5))));
  const [snapToGrid, setSnapToGrid] = useState(savedGrid?.snapToGrid ?? true);
  const [gridOn, setGridOn] = useState(savedGrid?.gridOn ?? true);
  const [zoom, setZoom] = useState(1);
  // Bumped when a file is opened, so the canvas fits the whole drawing.
  const [fitRequest, setFitRequest] = useState(0);
  // Floors act as layers: every room belongs to exactly one floor. The active
  // floor is where new rooms are placed; non-active floors render faded.
  const [floors, setFloors] = useState([
    { id: `floor-${floorSeq++}`, name: 'FIRST FLOOR', expanded: true, visible: true, notationsVisible: true, color: FLOOR_COLOR_PALETTE[0] },
  ]);
  const [activeFloorId, setActiveFloorId] = useState(() => `floor-1`);
  // Whether room labels show the area under the name (View ▸ Room info). The
  // name always shows. Remembered on this computer.
  const [roomInfo, setRoomInfo] = useState(() => {
    const all = { area: true };
    try {
      const saved = JSON.parse(localStorage.getItem('improvisor.roomInfo') || 'null');
      if (saved && typeof saved === 'object') return { ...all, area: saved.area !== false };
    } catch { /* storage unavailable */ }
    return all;
  });
  useEffect(() => { try { localStorage.setItem('improvisor.roomInfo', JSON.stringify(roomInfo)); } catch { /* storage unavailable */ } }, [roomInfo]);
  // The Floor Manager pinned on the right: shown unless hidden under View
  // (the canvas then takes its room). Remembered in this browser.
  const [floorPanel, setFloorPanel] = useState(() => {
    try { return localStorage.getItem('improvisor.floorPanel') !== 'off'; } catch { return true; }
  });
  useEffect(() => { try { localStorage.setItem('improvisor.floorPanel', floorPanel ? 'on' : 'off'); } catch { /* storage unavailable */ } }, [floorPanel]);
  // Active window/door opening type being placed (null = none). When set, the
  // canvas highlights exterior walls and drops an opening on click.
  const [activeOpening, setActiveOpening] = useState(null);
  // Placed windows & doors on walls. Each opening attaches to a room + wall
  // index with a position t (0..1) along the wall and a length/width in cells.
  const [openings, setOpenings] = useState([]);
  const [selectedOpeningId, setSelectedOpeningId] = useState(null);
  // Windows/doors added with Ctrl+click (selectedOpeningId is the plain-click one).
  const [selectedOpeningIds, setSelectedOpeningIds] = useState([]);
  // Opening being edited in the size dialog (set right after placement or on
  // double-click of an existing opening).
  const [openingEdit, setOpeningEdit] = useState(null);
  // Right-click context menu for a door: swing orientation + size + delete.
  const [openingContextMenu, setOpeningContextMenu] = useState(null);
  // Right-click "Room Properties" popup: { room, x, y } | null.
  // Clipboard for copy/paste of openings. Holds the full property set of the
  // last copied opening so a paste preserves width, height,
  // door type, swing, etc.
  const [openingClipboard, setOpeningClipboard] = useState(null);
  // Pasted windows/doors not on a wall yet (Ctrl+V puts the copy just outside
  // the building, to be dragged onto a wall). Not saved with the drawing.
  const [looseOpenings, setLooseOpenings] = useState([]);
  const [selectedLooseId, setSelectedLooseId] = useState(null);
  // Selecting anything else lets go of a loose window/door (so Delete acts
  // on the new selection).
  // Clipboard for copy/paste of rooms. Holds the copied room plus its
  // construction frames and wall openings so a paste is a true duplicate.
  // `offset` advances with each paste so repeated Ctrl+V pastes cascade
  // instead of stacking on top of each other.
  const [roomClipboard, setRoomClipboard] = useState(null);
  // Which clipboard the last Ctrl+C targeted ('room' | 'opening') so Ctrl+V
  // pastes the most recently copied thing.
  const [lastCopyKind, setLastCopyKind] = useState(null);
  // Counts new projects and opened files (panels reset their view on it).
  const [fileSeq, setFileSeq] = useState(0);
  // Live room-creation drag size (cells) reported by the canvas so the toolbar
  // can show a large W×H readout while drawing a new room.
  const [dragSize, setDragSize] = useState(null);
  const { toast } = useToast();

  // ── Plan underlay (one per floor) ─────────────────────────────────────────
  // A print / sketch / photo shown faintly under the grid so rooms can be
  // traced at scale. Kept out of undo history; the source File is held in a
  // ref so another page of the same PDF can be rendered on demand.
  const [underlays, setUnderlays] = useState({});
  // Which plan file each floor was traced from ({ [floorId]: { name, page } }).
  // Kept (and saved) even after the plan is removed from view, so Project
  // details can still say which PDF the drawing came from.
  const [planLog, setPlanLog] = useState({});
  // Job timer: active minutes spent on this drawing (the tab showing and some
  // mouse or key use in the last 2 minutes), from the first plan or room on.
  // Saved with the drawing. A
  // ref, not state, so its ticking doesn't redraw the page or mark it unsaved.
  const jobTimeRef = useRef({ activeMs: 0 });
  const lastInputRef = useRef(Date.now());
  const jobStartedRef = useRef(false);
  const underlayFiles = useRef({});
  const [underlayBusy, setUnderlayBusy] = useState(false);
  const [underlayError, setUnderlayError] = useState(null);
  const [autoBusy, setAutoBusy] = useState(false);
  const [calPending, setCalPending] = useState(null);
  // What Scale measures: 'x' sets the sheet's scale (both ways); 'y' only
  // stretches it up and down (for a scanned sheet not quite even).
  const calAxisRef = useRef('x');
  // Page picker for multi-page PDFs: { file, pages, pageCount, loading }.
  const [pagePicker, setPagePicker] = useState(null);
  const pickerToken = useRef(0);
  // Thumbnails already read for a PDF, so "Choose page…" opens instantly.
  const thumbCache = useRef(new Map());
  const underlaysRef = useRef(underlays);
  underlaysRef.current = underlays;
  useEffect(() => () => { Object.values(underlaysRef.current).forEach(releaseUnderlay); }, []);
  useEffect(() => {
    if (mode !== 'calibrate' && mode !== 'underlay-move' && mode !== 'underlay-align') return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setMode('select'); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode]);

  // Set (or clear) one floor's plan underlay, releasing the old image's memory
  // when it is replaced.
  const setFloorUnderlay = useCallback((floorId, next) => {
    setUnderlays((prev) => {
      const old = prev[floorId];
      const value = typeof next === 'function' ? next(old) : next;
      if (old && old.src !== value?.src) releaseUnderlay(old);
      const n = { ...prev };
      if (value) n[floorId] = value; else delete n[floorId];
      return n;
    });
  }, []);
  // Wall being angle-edited: { roomId, wallIdx, angle, label } | null
  const [wallAngleEdit, setWallAngleEdit] = useState(null);
  // Edit angle: the corner picked (two walls of a room), while its angle is typed.
  const [cornerEdit, setCornerEdit] = useState(null);
  useEffect(() => {
    if (mode === 'angle-measure') toast({ title: 'Angle', description: 'Click a line, then the line it meets, then click in the corner where you want the angle. Esc starts over.' });
    if (mode === 'angle-edit') toast({ title: 'Edit angle', description: 'Click a wall, then the wall it meets at the corner. The second wall turns to the angle you type.' });
  }, [mode, toast]);
  // History stacks hold drawing snapshots for undo/redo.
  const [history, setHistory] = useState({ past: [], future: [] });

  // Records the current canvas state so a later mutation can be undone.
  // `extra` adds fields to this one step (Auto Boundary keeps the plan's place,
  // the grid size and the tool, so its Undo puts all of them back).
  const commit = useCallback((extra = null) => {
    setHistory((h) => ({
      past: [...h.past, { rooms, dimensions, angleDimensions, floors, openings, floorBoundaries, ...(extra || {}) }].slice(-50),
      future: [],
    }));
  }, [rooms, dimensions, angleDimensions, floors, openings, floorBoundaries]);



  // Persist the user's grid settings so they survive reloads and aren't reset
  // by opening a different project. Each user keeps their own snap/grid/scale.
  useEffect(() => {
    try {
      localStorage.setItem(gridSettingsKey(uid), JSON.stringify({
        cellWidthFt, cellHeightFt, snapWidthFt, snapHeightFt,
        gridCols, gridRows, snapToGrid, gridOn,
      }));
    } catch { /* storage unavailable */ }
  }, [uid, cellWidthFt, cellHeightFt, snapWidthFt, snapHeightFt, gridCols, gridRows, snapToGrid, gridOn]);


  // ── Floor boundary ──────────────────────────────────────────────────────
  // Leftover space per floor: the outline minus every room on that floor.
  const leftoverByFloor = useMemo(() => {
    const out = {};
    Object.entries(floorBoundaries).forEach(([fid, polys]) => {
      if (!Array.isArray(polys) || !polys.length) return;
      const cutters = rooms.filter((r) => r.floorId === fid).flatMap((r) => roomPolygons(r, getOutlinePoints));
      // Never let this hold up the page: stop after 150 ms with what's done.
      try { out[fid] = subtractAll(polys, cutters, performance.now() + 150); } catch { out[fid] = polys; }
    });
    return out;
  }, [floorBoundaries, rooms]);
  // A clicked leftover piece goes stale as soon as the rooms change.
  useEffect(() => { setSelectedLeftover(null); }, [leftoverByFloor]);
  // Leaving the drawing tools puts them back to drawing rooms.
  useEffect(() => { if (mode !== 'draw' && mode !== 'wall') setDrawTarget('room'); }, [mode]);

  // Once a boundary is set, the canvas is the boundary plus 25 squares all
  // round: everything (plans, boundaries, on every floor) shifts so the
  // boundaries sit 25 squares in, and the view zooms to them. Only while
  // nothing else is drawn yet, so nothing moves under the rooms.
  const [pendingCenter, setPendingCenter] = useState(false);
  // Store a floor's boundary. While nothing else is drawn, the grid is resized
  // to the boundary plus a margin and the view re-centres on it.
  const setBoundaryAndFit = (floorId, outline) => {
    const next = { ...floorBoundaries, [floorId]: [outline] };
    if (rooms.length || dimensions.length || angleDimensions.length) {
      setFloorBoundaries(next);
      return;
    }
    const all = Object.values(next).flat(2).filter((q) => q && Number.isFinite(q.col));
    if (!all.length) { setFloorBoundaries(next); return; }
    const M = 25;
    const minC = Math.min(...all.map((q) => q.col)), maxC = Math.max(...all.map((q) => q.col));
    const minR = Math.min(...all.map((q) => q.row)), maxR = Math.max(...all.map((q) => q.row));
    const dC = M - Math.floor(minC), dR = M - Math.floor(minR);
    const cols = Math.min(maxGridCells(cellWidthFt), Math.ceil(maxC + dC) + M), rows = Math.min(maxGridCells(cellHeightFt), Math.ceil(maxR + dR) + M);
    const mv = (q) => ({ ...q, col: q.col + dC, row: q.row + dR });
    setFloorBoundaries(Object.fromEntries(Object.entries(next).map(([fid, polys]) => [fid, (polys || []).map((poly) => poly.map(mv))])));
    setUnderlays((prev) => Object.fromEntries(Object.entries(prev).map(([fid, u]) => [fid, u ? { ...u, xFt: u.xFt + dC * cellWidthFt, yFt: u.yFt + dR * cellHeightFt } : u])));
    setGridCols(cols);
    setGridRows(rows);
    setPendingCenter(true);
  };
  useEffect(() => {
    if (!pendingCenter) return undefined;
    const t = setTimeout(() => { setPendingCenter(false); centerViewRef.current?.(); }, 60);
    return () => clearTimeout(t);
  }, [pendingCenter]);
  const centerViewRef = useRef(null);

  // Finish a traced boundary outline (one undo step) and go back to drawing rooms.
  const setBoundaryOutline = (pts) => {
    const clean = cleanPolygon(pts);
    if (clean.length < 3) return;
    commit();
    setBoundaryAndFit(activeFloorId, clean);
    // Next step: Auto Room (with a plan); otherwise just select.
    setDrawTarget(underlays[activeFloorId]?.src ? 'auto' : 'room');
    setSelectedLeftover(null);
    setMode(underlays[activeFloorId]?.src ? 'draw' : 'select');
    setToolCategory('draw');
  };
  // Remove the active floor's boundary (undoable).
  const removeBoundary = () => {
    if (!floorBoundaries[activeFloorId]) return;
    commit();
    setFloorBoundaries((prev) => { const n = { ...prev }; delete n[activeFloorId]; return n; });
    setSelectedLeftover(null);
  };
  // Cut a leftover piece out of the boundary (space that isn't part of the
  // house, like a porch traced by mistake).
  const removeLeftoverPiece = () => {
    if (!selectedLeftover) return;
    const piece = leftoverByFloor[selectedLeftover.floorId]?.[selectedLeftover.idx];
    if (!piece) return;
    commit();
    setFloorBoundaries((prev) => {
      const left = subtractAll(prev[selectedLeftover.floorId] || [], [piece]);
      const n = { ...prev };
      if (left.length) n[selectedLeftover.floorId] = left; else delete n[selectedLeftover.floorId];
      return n;
    });
    setSelectedLeftover(null);
  };
  // Turn leftover space into rooms: the clicked piece, or every piece on the
  // active floor when none is clicked (e.g. the hallway that's left at the end).
  const leftoverToRooms = () => {
    const pieces = leftoverByFloor[activeFloorId] || [];
    const chosen = selectedLeftover && selectedLeftover.floorId === activeFloorId
      ? [pieces[selectedLeftover.idx]].filter(Boolean)
      : pieces;
    if (!chosen.length) return;
    commit();
    const created = chosen.map((pts, i) => {
      const cols = pts.map((q) => q.col), rowsArr = pts.map((q) => q.row);
      const minCol = Math.min(...cols), minRow = Math.min(...rowsArr);
      return {
        id: `room-${roomSeq++}`, col: minCol, row: minRow,
        w: Math.max(...cols) - minCol, h: Math.max(...rowsArr) - minRow,
        label: `Room ${rooms.length + i + 1}`,
        polyPts: pts.map((q) => ({ col: q.col, row: q.row })),
        dimWOffset: -1.5, dimHOffset: -1.5, floorId: activeFloorId,
      };
    });
    setRooms((prev) => [...prev, ...created]);
    setSelectedLeftover(null);
    setSelectedRoomId(created[created.length - 1].id);
    setSelectedRoomIds([]);
  };
  // Auto Room: the person drags a box around one room on the plan; the room
  // is read from the plan inside it (walls, doors closed) and added. It takes
  // its space out of the boundary like any drawn room.
  // A room's walls as corner points, in the order openings index them (rect:
  // top, right, bottom, left). Combined rooms (several parts) have none.
  const roomWallPts = (r) => (r.polyPts?.length >= 3 ? r.polyPts
    : r.parts?.length > 1 ? null
      : [{ col: r.col, row: r.row }, { col: r.col + r.w, row: r.row }, { col: r.col + r.w, row: r.row + r.h }, { col: r.col, row: r.row + r.h }]);

  // The floor's plan as the reading tools get it: a PDF carries its file and
  // page, so they read the plan from its own lines (sharp on any computer).
  const planOf = (floorId) => {
    const u = underlays[floorId];
    const file = underlayFiles.current[floorId];
    return u && file && isPdfFile(file) && u.ptsPerPx ? { ...u, pdf: { file, page: u.page, ptsPerPx: u.ptsPerPx, open: openPdf } } : u;
  };
  // Auto Boundary: a click on the plan (inside the building or outside it)
  // finds the building's outside outline. It stays open in the Boundary tools so its
  // corners and sides can be adjusted straight away.
  const autoBoundaryAt = async (point) => {
    const floorId = activeFloorId;
    const u = underlays[floorId];
    if (!u?.src || autoBusy) return;
    setAutoBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30)); // let the busy state paint
      const file = underlayFiles.current[floorId];
      const text = file && isPdfFile(file) && u.ptsPerPx ? await pdfPageText(file, u.page, u.ptsPerPx, loadPdfJs) : [];
      const pts = await autoBoundaryFromUnderlay({ underlay: planOf(floorId), grid: { cellWidthFt, cellHeightFt }, point, text });
      const clean = pts ? cleanPolygon(pts) : [];
      if (clean.length < 3) {
        toast({ title: 'No outline found there', description: 'Click inside the building or just outside its walls, on the plan. Or use Boundary Box or Boundary Walls.' });
        return;
      }
      commit({ view: viewNow(), tool: { category: 'boundary', target: 'auto-boundary', mode: 'draw' } });
      setBoundaryAndFit(floorId, clean);
      setSelectedLeftover(null);
      // Stay in Outline, on Edit Boundary, so the boundary can be adjusted
      // and inner boxes added; Next goes on to Rooms.
      setDrawTarget('room');
      setMode('select');
      toast({ title: 'Boundary set', description: 'Drag its corners or sides to adjust it, add Inner Boxes for tricky rooms if you like, then Next: Rooms.' });
    } catch (err) {
      toast({ title: 'Auto Boundary failed', description: err?.message || 'Could not read the plan.', variant: 'destructive' });
    } finally {
      setAutoBusy(false);
    }
  };

  // Turn one room read from the plan (f: { pts, name, windows }) into a room
  // and its windows and doors. roomsNow / openingsNow: what's drawn so far
  // (an inside door goes on the neighbouring room too); taken: room names
  // already used (updated). Returns { room, wins } without changing state.
  const placeAutoRoom = (f, floorId, { stairs = false, roomsNow, openingsNow, taken }) => {
    const cols = f.pts.map((q) => q.col), rowsArr = f.pts.map((q) => q.row);
    const minCol = Math.min(...cols), minRow = Math.min(...rowsArr);
    const id = `room-${roomSeq++}`;
    let label = (stairs ? 'Stairs' : f.name) || `Room ${roomsNow.length + 1}`;
    const base = stairs ? 'Stairs' : f.name;
    for (let n = 2; base && taken.has(label); n++) label = `${base} ${n}`;
    taken.add(label);
    const room = {
      id, col: minCol, row: minRow,
      w: Math.max(...cols) - minCol, h: Math.max(...rowsArr) - minRow,
      label,
      polyPts: f.pts, dimWOffset: -1.5, dimHOffset: -1.5, floorId,
      ...(stairs ? { stairs: true } : {}),
    };
    // Rooms only: windows and doors are added in their own step (Windows &
    // Doors), one click each with Auto Openings, which reads each one up close.
    void openingsNow;
    return { room, wins: [] };
  };
  // Windows, doors and open walls read from the plan (windows: [{ kind, at,
  // widthIn, … }]) as openings on room `id` (outline pts). An open wall goes
  // on the room beside it too. Where the room (or that one) already has an
  // opening of the same kind at that spot, none is added. Returns the new
  // openings without changing state.
  const openingsOnto = (id, pts, windows, floorId, roomsNow, openingsNow) => {
    const wins = [];
    // Wall length (inches) of side i of an outline.
    const sideIn = (poly, i) => { const A = poly[i], B = poly[(i + 1) % poly.length]; return Math.hypot((B.col - A.col) * cellWidthFt, (B.row - A.row) * cellHeightFt) * 12; };
    // Is there already an opening of this type on that room near that spot?
    const taken = (roomId, poly, hit, type, widthIn) => [...openingsNow, ...wins].some((o) => o.roomId === roomId && o.type === type
      && o.wallIdx === hit.wallIdx && Math.abs(o.t - hit.t) * sideIn(poly, hit.wallIdx) < ((o.width || 0) + widthIn) / 2);
    for (const wi of windows) {
      let best = null, bestD = 1.25 / Math.min(cellWidthFt, cellHeightFt);
      pts.forEach((A, i) => {
        const B = pts[(i + 1) % pts.length];
        const horiz = Math.abs(A.row - B.row) < 1e-6, vert = Math.abs(A.col - B.col) < 1e-6;
        if (wi.horiz ? !horiz : !vert) return;
        const d = wi.horiz ? Math.abs(A.row - wi.at.row) : Math.abs(A.col - wi.at.col);
        const t = wi.horiz ? (wi.at.col - A.col) / (B.col - A.col) : (wi.at.row - A.row) / (B.row - A.row);
        if (t <= 0 || t >= 1 || d >= bestD) return;
        bestD = d; best = { wallIdx: i, t };
      });
      if (!best) continue;
      if (taken(id, pts, best, wi.kind === 'window' ? 'window' : 'door', wi.widthIn)) continue;
      if (wi.kind === 'opening' || (wi.kind === 'door' && wi.interior)) {
        // An open wall, or a door, between this room and one already drawn:
        // on both rooms (it's the same opening seen from each side). A door
        // there is inside the house, swinging as the plan shows.
        const props = wi.kind === 'opening'
          ? { doorType: 'opening', height: 84, swing: 'bottom-right' }
          : { doorType: wi.doorType || (wi.widthIn >= 60 ? 'double' : 'single'), height: wi.heightIn || 80, swing: wi.swing || 'bottom-right', interior: true };
        wins.push({ id: `op-${dimSeq++}`, type: 'door', roomId: id, wallIdx: best.wallIdx, t: best.t, width: wi.widthIn, ...props });
        for (const r of roomsNow) {
          if (r.id === id || r.floorId !== floorId || r.visible === false) continue;
          const rp = getOutlinePoints(r);
          if (!rp || rp.length < 3) continue;
          let hit = null, hitD = 0.75 / Math.min(cellWidthFt, cellHeightFt);
          rp.forEach((A, i) => {
            const B = rp[(i + 1) % rp.length];
            const horiz = Math.abs(A.row - B.row) < 1e-6, vert = Math.abs(A.col - B.col) < 1e-6;
            if (wi.horiz ? !horiz : !vert) return;
            const d = wi.horiz ? Math.abs(A.row - wi.at.row) : Math.abs(A.col - wi.at.col);
            const t = wi.horiz ? (wi.at.col - A.col) / (B.col - A.col) : (wi.at.row - A.row) / (B.row - A.row);
            if (t <= 0 || t >= 1 || d >= hitD) return;
            hitD = d; hit = { wallIdx: i, t };
          });
          // Not where that room already has a door or opening.
          if (hit && !taken(r.id, rp, hit, 'door', wi.widthIn)) {
            wins.push({ id: `op-${dimSeq++}`, type: 'door', roomId: r.id, wallIdx: hit.wallIdx, t: hit.t, width: wi.widthIn, ...props });
          }
        }
      } else if (wi.kind === 'door') {
        wins.push({
          id: `op-${dimSeq++}`, type: 'door', roomId: id, wallIdx: best.wallIdx, t: best.t,
          width: wi.widthIn, height: wi.heightIn || 80, swing: wi.swing || 'bottom-right',
          doorType: wi.doorType || (wi.sliding ? 'sliding' : wi.widthIn >= 60 ? 'double' : 'single'),
        });
      } else {
        wins.push({
          id: `op-${dimSeq++}`, type: 'window', roomId: id, wallIdx: best.wallIdx, t: best.t,
          width: wi.widthIn, height: wi.heightIn || 48,
        });
      }
    }
    return wins;
  };

  // Auto Room: read a room's walls, doors and windows from the plan inside a box
  // (or from a clicked point, out to the walls) and add it as a room.
  const autoRoomInBox = async (box, point = null, stairs = false, outline = null) => {
    const floorId = activeFloorId;
    const u = underlays[floorId];
    if (!u?.src || autoBusy) return;
    if (point && !floorBoundaries[floorId]) {
      toast({ title: 'Set the boundary first', description: 'Clicking a room fills it out to its walls inside the boundary. Trace the boundary (Boundary), or drag a box around the room instead.' });
      return;
    }
    if (point && !(floorBoundaries[floorId] || []).some((poly) => pointInPoly(point.col, point.row, poly))) {
      toast({ title: 'Click inside the boundary', description: 'Rooms are made inside the boundary you set.' });
      return;
    }
    if (point && rooms.some((r) => r.floorId === floorId && r.visible !== false && roomPolygons(r, getOutlinePoints).some((poly) => pointInPoly(point.col, point.row, poly)))) {
      toast({ title: 'That’s already a room', description: 'Click inside an area that isn’t a room yet, or select the room to change it.' });
      return;
    }
    setAutoBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30)); // let the busy state paint
      const file = underlayFiles.current[floorId];
      const text = file && isPdfFile(file) && u.ptsPerPx ? await pdfPageText(file, u.page, u.ptsPerPx, loadPdfJs) : [];
      const existing = rooms.filter((r) => r.floorId === floorId && r.visible !== false).flatMap((r) => roomPolygons(r, getOutlinePoints));
      const found = await autoRoomsFromUnderlay({
        underlay: planOf(floorId), boundary: floorBoundaries[floorId] || null, existing, box, point, outline, text,
        // Half-foot steps: fine enough for rooms, coarse enough for clean edges.
        grid: { cellWidthFt, cellHeightFt, stepFt: 0.5 },
      });
      const f = found[0] && { ...found[0], pts: fitAroundExisting(snapToWalls(found[0].pts, 1), floorId).pts };
      // A stairway is one straight run: drop any spill into the hall past its door.
      if (f && f.pts && stairs && point) f.pts = stairRun(f.pts, point);
      if (!f || !f.pts) {
        toast({ title: 'No room found there', description: point ? 'Click inside a room on the plan, away from walls and fixtures, or drag a box around it.' : 'Drag the box around the room’s walls on the plan, or draw it with Room or Wall by Wall.' });
        return;
      }
      commit();
      const { room, wins } = placeAutoRoom(f, floorId, { stairs, roomsNow: rooms, openingsNow: openings, taken: new Set(rooms.map((r) => r.label)) });
      const id = room.id;
      setRooms((prev) => [...prev, room]);
      if (wins.length) setOpenings((prev) => [...prev, ...wins]);
      setSelectedLeftover(null);
      setSelectedRoomId(id); setSelectedRoomIds([]);
    } catch (err) {
      toast({ title: 'Auto Room failed', description: err?.message || 'Could not read the plan.', variant: 'destructive' });
    } finally {
      setAutoBusy(false);
    }
  };
  // The part of an outline that lies inside the floor's boundary, as one or
  // more outlines ([] when it's all outside). Slivers under half a square
  // foot past the boundary (a wall face drawn a hair outside it) don't count.
  const insideBoundary = (pts, floorId) => {
    const bnd = floorBoundaries[floorId];
    if (!bnd?.length) return [pts];
    try {
      const half = 0.5 / (cellWidthFt * cellHeightFt);
      const outside = subtractAll([pts], bnd).filter((q) => polygonArea(q) >= half);
      if (!outside.length) return [pts];
      return subtractAll([pts], outside).map(cleanPolygon).filter((q) => q.length >= 3 && polygonArea(q) >= half);
    } catch {
      return [pts];
    }
  };
  // Auto Scan: read every room inside the boundary at once (the rooms already
  // drawn are left as they are) and add them all as one Undo step. The new
  // rooms come out selected, so they stand out and Delete clears them.
  const autoScan = async () => {
    const floorId = activeFloorId;
    const u = underlays[floorId];
    if (!u?.src || autoBusy) return;
    if (!floorBoundaries[floorId]?.length) {
      toast({ title: 'Set the boundary first', description: 'Auto Scan looks for rooms inside the boundary. Use Auto Boundary (Boundary tools), then scan.' });
      return;
    }
    setAutoBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30)); // let the busy state paint
      const file = underlayFiles.current[floorId];
      const text = file && isPdfFile(file) && u.ptsPerPx ? await pdfPageText(file, u.page, u.ptsPerPx, loadPdfJs) : [];
      // Inner boundaries traced on this floor (a few rooms, as guides): each
      // side moved onto the nearest wall on the plan, so a rough trace lands
      // on the real walls, and onto the outside boundary where it's close.
      const guides = rooms.filter((r) => r.floorId === floorId && r.guide);
      let gPts = guides.map((r) => ({ id: r.id, pts: getOutlinePoints(r) })).filter((g) => g.pts?.length >= 3);
      if (gPts.length) {
        const onWalls = await snapOutlinesToWalls({ underlay: planOf(floorId), grid: { cellWidthFt, cellHeightFt }, polys: gPts.map((g) => g.pts) });
        const bnd = floorBoundaries[floorId] || [];
        // (An outside wall with a big window in it is mostly glass: the
        // boundary, on its outer face, is what a side near it goes to.)
        gPts = gPts.map((g, k) => ({ ...g, pts: snapEdgesToWalls(onWalls[k], bnd, 2.5 / Math.min(cellWidthFt, cellHeightFt)) }));
        // Never past the outside boundary (a line beyond the outside wall
        // isn't this room's wall): the part inside it, the biggest piece.
        gPts = gPts.map((g) => {
          const inside = insideBoundary(g.pts, floorId).sort((a, b) => polygonArea(b) - polygonArea(a));
          return { ...g, pts: inside[0] || g.pts };
        });
      }
      // The scan reads the rest of the floor around them.
      const gIds = new Set(gPts.map((g) => g.id));
      const existing = [
        ...rooms.filter((r) => r.floorId === floorId && r.visible !== false && !gIds.has(r.id)).flatMap((r) => roomPolygons(r, getOutlinePoints)),
        ...gPts.map((g) => g.pts),
      ];
      const found = await autoRoomsFromUnderlay({
        underlay: planOf(floorId), boundary: floorBoundaries[floorId], existing, text,
        grid: { cellWidthFt, cellHeightFt, stepFt: 0.5 },
      });
      // Rooms come out as rectangles only: an L or odd shape is split into
      // rectangles, which are easy to stretch and Combine. Scraps (under
      // 10 sq ft, or under 2' wide, like a vanity nook) are left out.
      const cellSqFt = cellWidthFt * cellHeightFt;
      const usable = found
        .map((f) => f?.pts && { ...f, pts: fitAroundExisting(snapToWalls(f.pts, 1), floorId).pts })
        .filter((f) => f?.pts?.length >= 3)
        // Nothing outside the boundary: a room reaching past it is cut back
        // to it, and one wholly outside is dropped.
        .flatMap((f) => insideBoundary(f.pts, floorId).map((pts) => ({ ...f, pts })))
        .flatMap((f) => rectanglePieces(f.pts, 10 / cellSqFt)
          // The room's name goes on its biggest piece.
          .map((pts, i) => ({ ...f, pts, name: i === 0 ? f.name : '' })))
        .filter((f) => {
          const wFt = (f.pts[1].col - f.pts[0].col) * cellWidthFt, hFt = (f.pts[2].row - f.pts[1].row) * cellHeightFt;
          return Math.min(wFt, hFt) >= 2;
        });
      // A strip under 3'-6" across (the floor along a counter, the counter
      // itself) lying along a whole side of the rectangle beside it is part
      // of that room: they become one rectangle.
      const joinPieces = (a, b) => {
        const wins = [...(a.windows || [])];
        for (const wi of b.windows || []) if (!wins.some((q) => Math.hypot(q.x - wi.x, q.y - wi.y) < 0.5)) wins.push(wi);
        return { ...a, name: a.name || b.name, windows: wins };
      };
      // Rooms only: windows and doors are added afterwards, one click each
      // with Auto Openings, which reads each one up close (more reliable than
      // reading the whole floor at once).
      for (const f of usable) f.windows = [];
      const scanned = mergeThinRectangles(usable, { col: 3.5 / cellWidthFt, row: 3.5 / cellHeightFt }, joinPieces,
        { col: 0.5 / cellWidthFt, row: 0.5 / cellHeightFt },
        { col: 0.2 / cellWidthFt, row: 0.2 / cellHeightFt },
        // Never across a wall (a counter line or no line at all is fine).
        (a, b) => !found.wallAlong?.(a, b));
      // Boxes only: two pieces with no wall between them (counter lines or
      // nothing) that make one rectangle together become one box. The rest
      // stay boxes to stretch and Combine.
      {
        const merged = mergeThinRectangles(scanned, { col: Infinity, row: Infinity }, joinPieces,
          { col: 0.5 / cellWidthFt, row: 0.5 / cellHeightFt },
          { col: 0.2 / cellWidthFt, row: 0.2 / cellHeightFt },
          (a, b) => !found.wallAlong?.(a, b));
        scanned.length = 0;
        scanned.push(...merged);
      }
      if (!scanned.length && !gPts.length) {
        toast({ title: 'No rooms found', description: 'Nothing room-shaped turned up inside the boundary. Click rooms one at a time with Auto Room instead.' });
        return;
      }
      commit();
      let roomsNow = rooms;
      let openingsNow = openings;
      const taken = new Set(rooms.map((r) => r.label));
      const added = [];
      for (const f of scanned) {
        const { room, wins } = placeAutoRoom(f, floorId, { roomsNow, openingsNow, taken });
        roomsNow = [...roomsNow, room];
        openingsNow = [...openingsNow, ...wins];
        added.push(room.id);
      }
      if (gPts.length) {
        // Each inner boundary becomes its room, as moved onto the walls,
        // named from the plan's label inside it, with the windows and doors
        // on its walls.
        // (Windows and doors come afterwards, with Auto Openings.)
        const gWins = [];
        const items = text.map((t) => ({ ...t, size: t.size * u.ftPerPx, x: u.xFt + t.x * u.ftPerPx, y: u.yFt + t.y * u.ftPerPx * (u.yScale || 1) }));
        for (const g of gPts) {
          const name = pickRoomName(items.filter((t) => pointInPoly(t.x / cellWidthFt, t.y / cellHeightFt, g.pts)));
          let label = name || `Room ${roomsNow.filter((r) => !r.guide).length + 1}`;
          for (let n = 2; taken.has(label); n++) label = `${name || 'Room'} ${n}`;
          taken.add(label);
          const gc = g.pts.map((q) => q.col), gr = g.pts.map((q) => q.row);
          const shape = { col: Math.min(...gc), row: Math.min(...gr), w: Math.max(...gc) - Math.min(...gc), h: Math.max(...gr) - Math.min(...gr) };
          roomsNow = roomsNow.map((r) => (r.id === g.id
            ? { ...r, ...shape, polyPts: isRect(g.pts) ? undefined : g.pts, parts: undefined, guide: undefined, label }
            : r));
          const wins = openingsOnto(g.id, g.pts, gWins.find((x) => x.id === g.id)?.windows || [], floorId, roomsNow, openingsNow);
          openingsNow = [...openingsNow, ...wins];
          added.push(g.id);
        }
      }
      // Floor inside the boundary that's still no room (under a stair, a gap
      // between pieces): filled with boxes too, so nothing is left over.
      // A piece that lines up with a box beside it (no wall between) makes
      // that box bigger instead, so it stays one full box; otherwise it's a box
      // of its own. Slivers (under 1'-6" across or 4 sq ft) stay out.
      try {
        const cellSqFt2 = cellWidthFt * cellHeightFt;
        const taken2 = roomsNow.filter((r) => r.floorId === floorId && r.visible !== false).flatMap((r) => roomPolygons(r, getOutlinePoints));
        const left = subtractAll(floorBoundaries[floorId], taken2).map(cleanPolygon).filter((q) => q.length >= 3);
        const tc = 0.5 / cellWidthFt, tr = 0.5 / cellHeightFt, uc = 0.2 / cellWidthFt, ur = 0.2 / cellHeightFt;
        const boxOf = (pts) => {
          if (pts.length !== 4 || !pts.every((q, n) => { const o = pts[(n + 1) % 4]; return Math.abs(q.col - o.col) < 1e-9 || Math.abs(q.row - o.row) < 1e-9; })) return null;
          const cs = pts.map((q) => q.col), rs = pts.map((q) => q.row);
          return { c0: Math.min(...cs), c1: Math.max(...cs), r0: Math.min(...rs), r1: Math.max(...rs) };
        };
        const near = (x, y, t) => Math.abs(x - y) <= t;
        for (const piece of left) {
          for (const pts of rectanglePieces(piece, 4 / cellSqFt2)) {
            const P = boxOf(pts);
            const wFt = (P.c1 - P.c0) * cellWidthFt, hFt = (P.r1 - P.r0) * cellHeightFt;
            // The box beside it on a whole side, with no wall between.
            let grew = false;
            for (const r of roomsNow) {
              if (r.floorId !== floorId || r.visible === false || r.guide) continue;
              const rp = getOutlinePoints(r);
              const R = rp && boxOf(rp);
              if (!R) continue;
              let seg = null, nb = null;
              if (near(P.c0, R.c0, tc) && near(P.c1, R.c1, tc) && (near(P.r0, R.r1, ur) || near(P.r1, R.r0, ur))) {
                const rr = near(P.r0, R.r1, ur) ? R.r1 : R.r0;
                seg = [{ col: R.c0, row: rr }, { col: R.c1, row: rr }];
                nb = { c0: R.c0, c1: R.c1, r0: Math.min(R.r0, P.r0), r1: Math.max(R.r1, P.r1) };
              } else if (near(P.r0, R.r0, tr) && near(P.r1, R.r1, tr) && (near(P.c0, R.c1, uc) || near(P.c1, R.c0, uc))) {
                const cc = near(P.c0, R.c1, uc) ? R.c1 : R.c0;
                seg = [{ col: cc, row: R.r0 }, { col: cc, row: R.r1 }];
                nb = { c0: Math.min(R.c0, P.c0), c1: Math.max(R.c1, P.c1), r0: R.r0, r1: R.r1 };
              }
              if (!seg || found.wallAlong?.(seg[0], seg[1])) continue;
              const newPts = [{ col: nb.c0, row: nb.r0 }, { col: nb.c1, row: nb.r0 }, { col: nb.c1, row: nb.r1 }, { col: nb.c0, row: nb.r1 }];
              const next = { ...r, col: nb.c0, row: nb.r0, w: nb.c1 - nb.c0, h: nb.r1 - nb.r0, polyPts: newPts, parts: undefined };
              roomsNow = roomsNow.map((x) => (x.id === r.id ? next : x));
              // Its windows and doors stay where they are on the plan.
              openingsNow = reanchorOpenings(openingsNow, [{ roomId: r.id, oldPts: rp }], roomsNow, true);
              grew = true;
              break;
            }
            if (grew || Math.min(wFt, hFt) < 1.5) continue;
            const { room } = placeAutoRoom({ pts, name: '', windows: [] }, floorId, { roomsNow, openingsNow, taken });
            roomsNow = [...roomsNow, room];
            added.push(room.id);
          }
        }
      } catch {
        // Leftover filling is a bonus.
      }
      setRooms(roomsNow);
      setOpenings(openingsNow);
      setSelectedLeftover(null);
      setSelectedRoomId(added[0]); setSelectedRoomIds(added.slice(1));
      toast({ title: `Found ${added.length} room${added.length === 1 ? '' : 's'}`, description: 'Every room is a rectangle: stretch walls to fit, Combine pieces of one room, Delete what\u2019s wrong, or Undo.' });
    } catch (err) {
      toast({ title: 'Auto Scan failed', description: err?.message || 'Could not read the plan.', variant: 'destructive' });
    } finally {
      setAutoBusy(false);
    }
  };
  // Auto Openings, one click: the window or door at the click, read up close
  // (the plan drawn at 1/8" detail around it), put on the wall of the room
  // it's on at its real width, and on the room on the other side too when
  // it's a door between rooms. One Undo step each.
  const pickOpeningAt = async (point) => {
    const floorId = activeFloorId;
    const u = underlays[floorId];
    if (!u?.src || autoBusy) return;
    const onFloor = rooms.filter((r) => r.floorId === floorId && r.visible !== false && !r.openToBelow && !r.guide);
    // The rooms whose walls are nearest the click (within 2'-6"): a wall
    // between two rooms is read from each side in turn.
    const near = new Map();
    for (const r of onFloor) {
      const pts = getOutlinePoints(r);
      if (!pts || pts.length < 3) continue;
      pts.forEach((A, i) => {
        const B = pts[(i + 1) % pts.length];
        const ax = A.col * cellWidthFt, ay = A.row * cellHeightFt, bx = B.col * cellWidthFt, by = B.row * cellHeightFt;
        const px = point.col * cellWidthFt, py = point.row * cellHeightFt;
        const L2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L2));
        const d = Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
        // Prefer the room the click is inside, on a tie.
        const score = d - (pointInPoly(point.col, point.row, pts) ? 0.25 : 0);
        if (d <= 2.5 && (!near.has(r.id) || score < near.get(r.id).score)) near.set(r.id, { r, pts, score });
      });
    }
    const cands = [...near.values()].sort((a, b) => a.score - b.score).slice(0, 2);
    if (!cands.length) {
      toast({ title: 'Click on a window or door', description: 'Click right on a window or door in a room\u2019s wall (make the rooms first).' });
      return;
    }
    setAutoBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30)); // let the busy state paint
      const file = underlayFiles.current[floorId];
      const text = file && isPdfFile(file) && u.ptsPerPx ? await pdfPageText(file, u.page, u.ptsPerPx, loadPdfJs) : [];
      const reach = 4 / Math.min(cellWidthFt, cellHeightFt);
      const box = { col: point.col - reach, row: point.row - reach, w: 2 * reach, h: 2 * reach };
      let res = null, wins = [];
      for (const best of cands) {
        [res] = await autoRoomsFromUnderlay({
          underlay: planOf(floorId), boundary: floorBoundaries[floorId] || null, box, text, fine: true, pickAt: point,
          existing: onFloor.filter((r) => r.id !== best.r.id).flatMap((r) => roomPolygons(r, getOutlinePoints)),
          openingsOn: [{ id: best.r.id, pts: best.pts }],
          grid: { cellWidthFt, cellHeightFt, stepFt: 0.5 },
        });
        // Auto Window: windows only (doors have Auto Door).
        if (res) res.windows = (res.windows || []).filter((wi) => wi.kind === 'window');
        wins = openingsOnto(best.r.id, best.pts, res?.windows || [], floorId, rooms, openings);
        if (wins.length || res?.windows?.length) break;
      }
      if (!wins.length) {
        toast({
          title: res?.windows?.length ? 'Already there' : 'No window found there',
          description: res?.windows?.length ? 'That room already has a window at that spot.' : 'Drag a box around it instead: it goes in from the box.',
        });
        return;
      }
      commit();
      setOpenings((prev) => [...prev, ...wins]);
      const o = wins[0];
      toast({ title: `Window added: ${fmtFeet((o.width || 0) / 12)}`, description: 'Click the next one. Undo takes this one back.' });
    } catch (err) {
      toast({ title: 'Could not read that spot', description: err?.message || 'Drag a box around it instead.', variant: 'destructive' });
    } finally {
      setAutoBusy(false);
    }
  };
  // Auto Openings: read the windows and doors (and open walls between rooms)
  // inside a dragged box and add them to the rooms they're on. Openings the
  // rooms already have are left alone. One Undo step.
  // One window (want 'window') or door ('door') from a box dragged round it.
  // Returns { wins, what, widthIn }, 'taken' or null (no wall in the box).
  const openingFromBox = async (box, targets, floorId, openingsNow, want) => {
    const bx0 = box.col * cellWidthFt, bx1 = (box.col + box.w) * cellWidthFt;
    const by0 = box.row * cellHeightFt, by1 = (box.row + box.h) * cellHeightFt;
    const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
    // Room sides through the box, the most of it inside (nearest the middle
    // on a tie) first.
    const sides = [];
    for (const { r, pts } of targets) {
      if (r.guide) continue;
      pts.forEach((A, i) => {
        const B = pts[(i + 1) % pts.length];
        const ax = A.col * cellWidthFt, ay = A.row * cellHeightFt, bx = B.col * cellWidthFt, by = B.row * cellHeightFt;
        const horiz = Math.abs(ay - by) < 1e-6, vert = Math.abs(ax - bx) < 1e-6;
        if (horiz === vert) return;
        const at = horiz ? ay : ax;
        if (horiz ? at < by0 - 0.25 || at > by1 + 0.25 : at < bx0 - 0.25 || at > bx1 + 0.25) return;
        const lo = Math.max(horiz ? Math.min(ax, bx) : Math.min(ay, by), horiz ? bx0 : by0);
        const hi = Math.min(horiz ? Math.max(ax, bx) : Math.max(ay, by), horiz ? bx1 : by1);
        if (hi - lo < 1) return;
        const off = Math.abs(at - (horiz ? cy : cx));
        sides.push({ r, pts, horiz, at, lo, hi, score: (hi - lo) - off * 0.5 });
      });
    }
    if (!sides.length) return null;
    sides.sort((p, q) => q.score - p.score);
    // A door: the side (of the best few, each wall once) where its leaf and
    // swing show; a window: the best side.
    const seen = new Set();
    const tries = sides.filter((sd) => {
      const k = `${sd.horiz}:${sd.at.toFixed(2)}`;
      if (seen.has(k)) return false;
      seen.add(k); return true;
    // (another wall only when as much of it runs through the box: a box
    // round a door and its swing is about square, round a slider long).
    }).filter((sd, i, all) => i === 0 || (sd.hi - sd.lo) >= (all[0].hi - all[0].lo) * 0.6).slice(0, want === 'door' ? 3 : 1);
    let best = tries[0], m = { lo: best.lo, hi: best.hi, doorStyle: null };
    for (const sd of tries) {
      let mm = { lo: sd.lo, hi: sd.hi, doorStyle: null };
      try {
        mm = await measureOpeningInBox({ underlay: planOf(floorId), wall: { horiz: sd.horiz, at: sd.at, lo: sd.lo, hi: sd.hi } });
      } catch {
        // Sized to the box.
      }
      if (sd === tries[0]) m = mm;
      if (want !== 'door' || mm.doorStyle) { best = sd; m = mm; break; }
    }
    const widthIn = Math.max(12, Math.round((m.hi - m.lo) * 12));
    const mid = (m.lo + m.hi) / 2;
    const at = best.horiz ? { col: mid / cellWidthFt, row: best.at / cellHeightFt } : { col: best.at / cellWidthFt, row: mid / cellHeightFt };
    let wi;
    if (want === 'door') {
      // A wall between two rooms (another room's side on the same line
      // there): the door goes on both.
      const interior = targets.some(({ r, pts }) => r.id !== best.r.id && !r.guide && pts.some((A, i) => {
        const B = pts[(i + 1) % pts.length];
        const ax = A.col * cellWidthFt, ay = A.row * cellHeightFt, bx = B.col * cellWidthFt, by = B.row * cellHeightFt;
        if (best.horiz) return Math.abs(ay - by) < 1e-6 && Math.abs(ay - best.at) < 1.25 && Math.min(ax, bx) < mid && Math.max(ax, bx) > mid;
        return Math.abs(ax - bx) < 1e-6 && Math.abs(ax - best.at) < 1.25 && Math.min(ay, by) < mid && Math.max(ay, by) > mid;
      }));
      // Swinging (one leaf or two) where the plan draws the swing; otherwise
      // a slider. The swing names the screen side it opens to and the hinged
      // end (Top/Bottom first).
      const doorType = m.doorStyle || 'sliding';
      let swing = 'bottom-right';
      if (m.doorStyle) {
        const atLo = m.hinge == null || Math.abs(m.hinge - m.lo) < Math.abs(m.hinge - m.hi);
        swing = best.horiz
          ? `${m.side > 0 ? 'bottom' : 'top'}-${atLo ? 'left' : 'right'}`
          : `${atLo ? 'top' : 'bottom'}-${m.side > 0 ? 'right' : 'left'}`;
      }
      wi = { kind: 'door', at, widthIn, horiz: best.horiz, doorType, swing, ...(interior ? { interior: true } : {}) };
    } else {
      wi = { kind: 'window', at, widthIn, horiz: best.horiz };
    }
    const wins = openingsOnto(best.r.id, best.pts, [wi], floorId, rooms, openingsNow);
    if (!wins.length) return 'taken';
    const what = want === 'door' ? (wi.doorType === 'sliding' ? 'Sliding door' : wi.doorType === 'double' ? 'Double door' : 'Door') : 'Window';
    return { wins, what, widthIn };
  };
  // Auto Window (want 'window') and Auto Door ('door'): a box round one or
  // more windows, or round one door, swing and all.
  const autoOpeningsInBox = async (box, want = 'window') => {
    const floorId = activeFloorId;
    const u = underlays[floorId];
    if (!u?.src || autoBusy) return;
    const inBox = (p) => p.col >= box.col && p.col <= box.col + box.w && p.row >= box.row && p.row <= box.row + box.h;
    const onFloor = rooms.filter((r) => r.floorId === floorId && r.visible !== false && !r.openToBelow);
    // Rooms whose outline reaches into the box.
    const targets = onFloor.map((r) => ({ r, pts: getOutlinePoints(r) })).filter(({ pts }) => {
      if (!pts || pts.length < 3) return false;
      const cs = pts.map((q) => q.col), rs = pts.map((q) => q.row);
      return Math.min(...cs) <= box.col + box.w && Math.max(...cs) >= box.col && Math.min(...rs) <= box.row + box.h && Math.max(...rs) >= box.row;
    });
    if (!targets.length) {
      toast({ title: 'No rooms there', description: `Make the rooms first, then drag a box around each ${want}.` });
      return;
    }
    setAutoBusy(true);
    try {
      await new Promise((r) => setTimeout(r, 30)); // let the busy state paint
      const file = underlayFiles.current[floorId];
      const text = file && isPdfFile(file) && u.ptsPerPx ? await pdfPageText(file, u.page, u.ptsPerPx, loadPdfJs) : [];
      const ids = new Set(targets.map((t) => t.r.id));
      // Windows are read first (a box can hold several); a door goes
      // straight to its box.
      const found = want === 'door' ? [] : await autoRoomsFromUnderlay({
        underlay: planOf(floorId), boundary: floorBoundaries[floorId] || null, box, text,
        existing: onFloor.filter((r) => !ids.has(r.id)).flatMap((r) => roomPolygons(r, getOutlinePoints)),
        openingsOn: targets.map(({ r, pts }) => ({ id: r.id, pts })),
        grid: { cellWidthFt, cellHeightFt, stepFt: 0.5 },
        // A box round one or a few: read up close.
        fine: box.w * cellWidthFt * box.h * cellHeightFt <= 400,
      });
      let openingsNow = openings;
      const added = [];
      for (const { id, windows } of found) {
        const t = targets.find((x) => x.r.id === id);
        const wins = openingsOnto(id, t.pts, windows.filter((wi) => wi.kind === 'window' && inBox(wi.at)), floorId, rooms, openingsNow);
        openingsNow = [...openingsNow, ...wins];
        added.push(...wins);
      }
      // Nothing read (or a door): the box is round one. It goes on the room's
      // wall that runs through the box, sized to where the wall's own
      // darkness picks up again either side (or to the box).
      if (!added.length) {
        const one = await openingFromBox(box, targets, floorId, openingsNow, want);
        if (one === 'taken') {
          toast({ title: 'Already there', description: 'That wall already has an opening there.' });
          return;
        }
        if (!one) {
          toast({ title: 'No wall in that box', description: `Drag the box across a room\u2019s wall, around the ${want === 'door' ? 'door and its swing' : 'window'}.` });
          return;
        }
        commit();
        setOpenings((prev) => [...prev, ...one.wins]);
        toast({ title: `${one.what} added: ${fmtFeet(one.widthIn / 12)}`, description: 'Drag round the next one. Undo takes this one back.' });
        return;
      }
      commit();
      setOpenings(openingsNow);
      toast({ title: `Added ${added.length} window${added.length === 1 ? '' : 's'}`, description: 'Check them over; Undo takes them all back.' });
    } catch (err) {
      toast({ title: want === 'door' ? 'Auto Door failed' : 'Auto Window failed', description: err?.message || 'Could not read the plan.', variant: 'destructive' });
    } finally {
      setAutoBusy(false);
    }
  };
  // Select a leftover piece of the boundary (space no room covers yet), clearing
  // every other selection.
  const selectLeftover = (floorId, idx) => {
    setSelectedRoomId(null); setSelectedRoomIds([]);
    setSelectedDimensionId(null); setSelectedDimensionIds([]); setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
    setSelectedOpeningId(null); setSelectedOpeningIds([]);
    setSelectedLeftover(floorId == null ? null : { floorId, idx });
  };
  const activeLeftover = leftoverByFloor[activeFloorId] || [];
  const leftoverSqFt = activeLeftover.reduce((s, pts) => s + polygonArea(pts), 0) * cellWidthFt * cellHeightFt;
  // The last room in: when a room added or stretched (none taken away) covers
  // the rest of the boundary, ask whether to remove it.
  const [askRemoveBoundary, setAskRemoveBoundary] = useState(false);
  const coverRef = useRef({ floorId: null, left: null, ids: new Set() });
  useEffect(() => {
    const onFloor = rooms.filter((r) => r.floorId === activeFloorId);
    const ids = new Set(onFloor.map((r) => r.id));
    const prev = coverRef.current;
    coverRef.current = { floorId: activeFloorId, left: leftoverSqFt, ids };
    if (prev.floorId !== activeFloorId || prev.left == null) return;
    const nothingRemoved = [...prev.ids].every((id) => ids.has(id));
    if (prev.left > 2 && leftoverSqFt <= 2 && onFloor.length && nothingRemoved && floorBoundaries[activeFloorId]?.length) {
      setAskRemoveBoundary(true);
    }
    // Runs when the rooms change, not when the boundary itself is edited.
  }, [leftoverSqFt, rooms, activeFloorId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Edges the drawing tools snap to: this floor's boundary and its rooms.
  const snapPolys = useMemo(() => [
    ...(floorBoundaries[activeFloorId] || []),
    ...rooms.filter((r) => r.floorId === activeFloorId && r.visible !== false).flatMap((r) => roomPolygons(r, getOutlinePoints)),
  ], [floorBoundaries, rooms, activeFloorId]);

  // A new room's edges within 6 in of the boundary or a finished room's wall
  // move onto it, so rooms share walls instead of leaving slivers.
  // Within 6 inches, the same reach as the pull while drawing; Auto Room
  // reaches a foot (a room read off a plan lands within a step or so of its
  // neighbour's edge, and should share it).
  const snapToWalls = (pts, reachFt = 0.5) => snapEdgesToWalls(pts, snapPolys, reachFt / Math.min(cellWidthFt || 1, cellHeightFt || 1));
  // Whether four corner points make an axis-aligned rectangle.
  const isRect = (pts) => pts.length === 4 && pts.every((p, i) => {
    const q = pts[(i + 1) % 4];
    return Math.abs(p.col - q.col) < 1e-9 || Math.abs(p.row - q.row) < 1e-9;
  });

  // Rooms on this floor that a new room's shape overlaps (by real area, not
  // just a shared wall).
  const overlappedRooms = (pts, floorId) => {
    const newArea = polygonArea(pts);
    if (newArea <= 0) return [];
    return rooms.filter((r) => r.floorId === floorId && r.visible !== false).filter((r) => {
      try {
        const left = subtractAll([pts], [getOutlinePoints(r)]).reduce((a, q) => a + polygonArea(q), 0);
        return newArea - left > 0.01;
      } catch { return false; }
    }).map((r) => r.id);
  };
  // Cut the new room's shape out of each host room. A host split in two keeps
  // its biggest piece; the others become rooms of their own. A host that's
  // completely covered is removed.
  const subtractNewRoomFromHosts = (newId, hostIds) => {
    const fresh = rooms.find((r) => r.id === newId);
    const cutter = fresh ? getOutlinePoints(fresh) : null;
    if (!cutter) return;
    commit();
    setRooms((prev) => {
      const out = [];
      prev.forEach((r) => {
        if (!hostIds.includes(r.id)) { out.push(r); return; }
        let pieces;
        try { pieces = subtractAll([getOutlinePoints(r)], [cutter]); } catch { out.push(r); return; }
        pieces.sort((a, b) => polygonArea(b) - polygonArea(a));
        pieces.forEach((pts, i) => {
          const cols = pts.map((q) => q.col), rws = pts.map((q) => q.row);
          const minCol = Math.min(...cols), minRow = Math.min(...rws);
          const shape = {
            polyPts: pts.map((q) => ({ col: q.col, row: q.row })), parts: undefined,
            col: minCol, row: minRow, w: Math.max(...cols) - minCol, h: Math.max(...rws) - minRow,
          };
          if (i === 0) out.push({ ...r, ...shape });
          else {
            out.push({
              id: `room-${roomSeq++}`, ...shape, label: `${r.label || 'Room'} (${i + 1})`,
              dimWOffset: -1.5, dimHOffset: -1.5, floorId: r.floorId,
            });
          }
        });
      });
      return out;
    });
    setSubtractPrompt(null);
  };
  // A new room that overlaps rooms already drawn: the rooms already there win,
  // and the new room takes only the free space (its biggest piece). The one
  // exception is a room drawn wholly inside one existing room (a closet in a
  // bedroom): that is cut out of the bigger room instead, via offerSubtract.
  const fitAroundExisting = (pts, floorId = activeFloorId) => {
    const area = polygonArea(pts);
    if (area <= 0) return { pts, inside: false };
    const others = rooms.filter((r) => r.floorId === floorId && r.visible !== false);
    let overlapping = [];
    for (const r of others) {
      const outline = getOutlinePoints(r);
      let left;
      try { left = subtractAll([pts], [outline]).reduce((a, q) => a + polygonArea(q), 0); } catch { continue; }
      const shared = area - left;
      if (shared <= 0.01) continue;
      if (shared >= area * 0.9) return { pts, inside: true };
      overlapping.push(outline);
    }
    if (!overlapping.length) return { pts, inside: false };
    let pieces;
    try { pieces = subtractAll([pts], overlapping); } catch { return { pts, inside: false }; }
    pieces = pieces.map(cleanPolygon).filter((q) => q.length >= 3).sort((a, b) => polygonArea(b) - polygonArea(a));
    return { pts: pieces[0] || null, inside: false, trimmed: true };
  };
  // After a room is drawn: subtract right away, or ask.
  const offerSubtract = (newId, pts) => {
    const hosts = overlappedRooms(pts, activeFloorId);
    if (!hosts.length) return;
    setSubtractPrompt({ newId, hostIds: hosts, auto: autoSubtract });
  };
  // Auto mode runs once the new room is in state.
  useEffect(() => {
    if (subtractPrompt?.auto && rooms.some((r) => r.id === subtractPrompt.newId)) {
      subtractNewRoomFromHosts(subtractPrompt.newId, subtractPrompt.hostIds);
    }
  }, [subtractPrompt, rooms]); // eslint-disable-line react-hooks/exhaustive-deps

  // Room tool drag finished: add a rectangle room, or hand the box to Auto Room /
  // Auto Boundary when one of those tools is active.
  // What a room drawn now is: an ordinary room, or (Inner Room / Inner Walls,
  // in the Boundary tools) an inner boundary, a dashed outline of one room
  // that Auto Scan turns into that room, named from the plan, with its
  // windows and doors.
  // Once the floor has its outside boundary, Boundary Box and Boundary
  // Walls draw inner boundaries (they never replace the outside one; Auto
  // Boundary or Remove Boundary does that).
  const drawingInner = drawTarget === 'inner' || (drawTarget === 'boundary' && !!floorBoundaries[activeFloorId]?.length);
  const newRoomKind = (prev) => (drawingInner
    ? { guide: true, label: `Inner ${prev.filter((r) => r.guide).length + 1}` }
    : { label: `Room ${prev.length + 1}` });
  const addRoom = ({ col, row, w, h }) => {
    if (drawTarget === 'auto-boundary') {
      autoBoundaryAt({ col: col + w / 2, row: row + h / 2 });
      return;
    }
    if (drawTarget === 'auto-openings') {
      // Auto Window: a click reads the one window there, up close; a dragged
      // box reads all of them inside it.
      if (w < 1 || h < 1) pickOpeningAt({ col, row });
      else autoOpeningsInBox({ col, row, w, h }, 'window');
      return;
    }
    if (drawTarget === 'auto-door') {
      // A box round the whole door, its swing too (so which way it opens
      // shows); a slider is read from the box round it.
      if (w < 1 || h < 1) toast({ title: 'Drag a box around the door', description: 'Take in the whole door and its swing, so it can tell which way it opens.' });
      else autoOpeningsInBox({ col, row, w, h }, 'door');
      return;
    }
    if (drawTarget === 'auto' || drawTarget === 'auto-stairs') {
      // A click fills the room under it out to its walls; a dragged box marks
      // the room's extent (for open areas). The tool stays on for the next
      // one. Auto Stairs makes the same room, as a stairway.
      const stairs = drawTarget === 'auto-stairs';
      // A click inside a room already made selects it, so its handles show and
      // it can be stretched without leaving the tool.
      if (w < 1 || h < 1) {
        const pt = { col: col + w / 2, row: row + h / 2 };
        const hit = rooms.filter((r) => r.floorId === activeFloorId && r.visible !== false
          && roomPolygons(r, getOutlinePoints).some((poly) => pointInPoly(pt.col, pt.row, poly)))
          .sort((a, b) => roomFootprintAreaFt(a, 1, 1) - roomFootprintAreaFt(b, 1, 1))[0];
        // (Ctrl+click adds a room to the selection instead: the canvas
        // handles that itself, for Combine.)
        if (hit) { setSelectedRoomId(hit.id); setSelectedRoomIds([]); return; }
      }
      if (w < 1 || h < 1) autoRoomInBox(null, { col: col + w / 2, row: row + h / 2 }, stairs);
      else autoRoomInBox({ col, row, w, h }, null, stairs);
      return;
    }
    if (w < 1 || h < 1) return;
    if (drawTarget === 'boundary' && !drawingInner) {
      setBoundaryOutline([{ col, row }, { col: col + w, row }, { col: col + w, row: row + h }, { col, row: row + h }]);
      return;
    }
    // Allow rooms to overlap on the same floor so a room can be drawn inside
    // another (e.g. a closet inside a bedroom). Rooms on other floors already
    // overlap freely.
    const fit = fitAroundExisting(snapToWalls([{ col, row }, { col: col + w, row }, { col: col + w, row: row + h }, { col, row: row + h }]));
    if (!fit.pts) { toast({ title: 'That area is already rooms', description: 'The rooms already drawn there cover it.' }); return; }
    const pts = fit.pts;
    const cs = pts.map((p) => p.col), rs = pts.map((p) => p.row);
    const box = { col: Math.min(...cs), row: Math.min(...rs), w: Math.max(...cs) - Math.min(...cs), h: Math.max(...rs) - Math.min(...rs) };
    const newId = `room-${roomSeq++}`;
    commit();
    setRooms((prev) => [
      ...prev,
      { id: newId, ...box, ...(isRect(pts) ? {} : { polyPts: pts }), ...newRoomKind(prev), dimWOffset: -1.5, dimHOffset: -1.5, floorId: activeFloorId },
    ]);
    if (fit.inside && !drawingInner) offerSubtract(newId, pts);
    setSelectedRoomId(newId);
    setSelectedRoomIds([]);
    // The drawing tool stays on, for the next room, until another is chosen.
  };

  // Wall-by-wall: build a room from a clicked polygon. Decomposed into rects
  // (parts) so move/select/indoor/dimension all reuse the existing model.
  // Wall-by-wall: store the clicked polygon verbatim so diagonal walls keep
  // their angles. We keep a bounding box (col/row/w/h) only for convenience;
  // the shape is rendered and hit-tested from polyPts.
  const addWallRoom = (pts) => {
    if (!pts || pts.length < 3) return;
    if (drawTarget === 'boundary' && !drawingInner) { setBoundaryOutline(pts); return; }
    if (drawTarget === 'auto-outline') {
      // Auto Outline: the traced outline marks the room; it's read from the
      // plan inside it (snapping to the walls near the outline). The tool
      // stays on for the next one.
      autoRoomInBox(null, null, false, pts);
      return;
    }
    const fit = fitAroundExisting(snapToWalls(pts));
    if (!fit.pts) { toast({ title: 'That area is already rooms', description: 'The rooms already drawn there cover it.' }); return; }
    pts = fit.pts;
    const minCol = Math.min(...pts.map((p) => p.col));
    const minRow = Math.min(...pts.map((p) => p.row));
    const maxCol = Math.max(...pts.map((p) => p.col));
    const maxRow = Math.max(...pts.map((p) => p.row));
    const newId = `room-${roomSeq++}`;
    commit();
    setRooms((prev) => [
      ...prev,
      {
        id: newId, col: minCol, row: minRow, w: maxCol - minCol, h: maxRow - minRow,
        ...newRoomKind(prev),
        polyPts: pts.map((p) => ({ col: p.col, row: p.row })),
        dimWOffset: -1.5, dimHOffset: -1.5, floorId: activeFloorId,
      },
    ]);
    if (fit.inside && !drawingInner) offerSubtract(newId, pts);
    setSelectedRoomId(newId);
    setSelectedRoomIds([]);
    // The drawing tool stays on, for the next room, until another is chosen.
  };


  // Rename a room from its centered, click-to-edit label.
  const renameRoom = (roomId, newName) => {
    const name = (newName ?? '').trim();
    if (!name) return;
    commit();
    setRooms((prev) => prev.map((r) => (r.id === roomId ? { ...r, label: name } : r)));
  };

  // Reopen the size editor for an opening. `isNew` marks a just-placed opening
  // so Cancel removes it instead of leaving an unconfigured one on the wall.
  const openEditDialog = (op, isNew = false) => {
    setOpeningEdit(op ? { ...op, isNew, groupIds: isNew ? [op.id] : openingGroup(op) } : null);
  };

  // The windows (or doors) a settings change applies to: every selected one of
  // the same kind as `op` when `op` is part of a Ctrl+click selection,
  // otherwise just `op`.
  const openingGroup = (op) => {
    const sel = new Set([selectedOpeningId, ...selectedOpeningIds].filter(Boolean));
    if (!op || !sel.has(op.id) || sel.size < 2) return op ? [op.id] : [];
    return openings.filter((o) => sel.has(o.id) && o.type === op.type).map((o) => o.id);
  };

  // A door or open wall between two rooms is kept on each room. Its copy on
  // the other room (same kind, same spot, wall running the same way) moves,
  // stretches, changes and goes with it.
  const openingWall = (o, list = rooms) => {
    const pts = roomWallPts(list.find((r) => r.id === o.roomId) || {}) || [];
    const A = pts[o.wallIdx], B = pts[(o.wallIdx + 1) % pts.length];
    return A && B ? { A, B } : null;
  };
  // Centre point (grid units) of a window or door on its wall.
  const openingCentre = (o) => {
    const w = openingWall(o);
    return w && { col: w.A.col + o.t * (w.B.col - w.A.col), row: w.A.row + o.t * (w.B.row - w.A.row) };
  };
  // The matching copy of a door on the room across the wall (an inside door is
  // stored once per room), found by position along the shared wall.
  const twinsOf = (op, list = openings) => {
    if (!op || op.type !== 'door') return [];
    const c = openingCentre(op), w = openingWall(op);
    if (!c || !w) return [];
    const ux = w.B.col - w.A.col, uy = w.B.row - w.A.row, ul = Math.hypot(ux, uy) || 1;
    return list.filter((o) => {
      if (o.id === op.id || o.roomId === op.roomId || o.type !== 'door' || (o.doorType === 'opening') !== (op.doorType === 'opening')) return false;
      const oc = openingCentre(o), ow = openingWall(o);
      if (!oc || !ow) return false;
      const vx = ow.B.col - ow.A.col, vy = ow.B.row - ow.A.row, vl = Math.hypot(vx, vy) || 1;
      if (Math.abs((ux * vy - uy * vx) / (ul * vl)) > 0.1) return false;
      return Math.hypot((oc.col - c.col) * cellWidthFt, (oc.row - c.row) * cellHeightFt) < 1.5;
    });
  };
  // t on `o`'s wall of the point p.
  const tOnWall = (o, p) => {
    const w = openingWall(o);
    if (!w) return o.t;
    const dx = w.B.col - w.A.col, dy = w.B.row - w.A.row;
    return Math.max(0, Math.min(1, ((p.col - w.A.col) * dx + (p.row - w.A.row) * dy) / (dx * dx + dy * dy || 1)));
  };
  // The given opening ids plus their twins on the neighbouring rooms.
  const withTwins = (ids) => {
    const out = new Set(ids);
    for (const id of ids) for (const t of twinsOf(openings.find((o) => o.id === id))) out.add(t.id);
    return out;
  };

  // Drop a window/door on an exterior wall at position t, then open the size
  // editor so its length & width can be set immediately.
  // `width` (inches) comes from dragging a box around a window/door on the
  // plan; the dialog then opens with that width filled in.
  const addOpening = ({ roomId, wallIdx, t, type, width, props, noCommit }) => {
    const room = rooms.find((r) => r.id === roomId);
    if (!room) return;
    if (!noCommit) commit();
    const id = `op-${dimSeq++}`;
    // When pasting (clipboard type matches), inherit the copied opening's
    // properties so width, height, door type and swing carry
    // over. Otherwise fall back to the defaults.
    const src = props || (openingClipboard && openingClipboard.type === type ? openingClipboard : null);
    const opening = {
      id, type, roomId, wallIdx, t,
      width: width > 0 ? width : (src ? src.width : 36),
      height: src ? src.height : (type === 'door' ? 84 : 48),
      ...(type === 'door' ? {
        swing: src ? src.swing : 'bottom-right',
        doorType: src ? src.doorType : 'single',
      } : {}),
    };
    // A door on a wall between two rooms goes on both, as an inside door;
    // the two copies move, change and delete together.
    const twins = [];
    if (type === 'door') {
      const wp = roomWallPts(room) || [];
      const A = wp[wallIdx], B = wp[(wallIdx + 1) % wp.length];
      if (A && B) {
        const c = { col: A.col + t * (B.col - A.col), row: A.row + t * (B.row - A.row) };
        const ux = B.col - A.col, uy = B.row - A.row, ul = Math.hypot(ux, uy) || 1;
        const reach = 0.75 / Math.min(cellWidthFt || 1, cellHeightFt || 1);
        for (const other of rooms) {
          if (other.id === roomId || other.floorId !== room.floorId) continue;
          const op = roomWallPts(other);
          if (!op) continue;
          let best = null, bd = reach;
          op.forEach((P, i) => {
            const Q = op[(i + 1) % op.length];
            const vx = Q.col - P.col, vy = Q.row - P.row, v2 = vx * vx + vy * vy;
            if (v2 < 1e-9) return;
            if (Math.abs((ux * vy - uy * vx) / (ul * Math.sqrt(v2))) > 0.1) return;
            const d = Math.abs((c.col - P.col) * vy - (c.row - P.row) * vx) / Math.sqrt(v2);
            const tt = ((c.col - P.col) * vx + (c.row - P.row) * vy) / v2;
            if (tt <= 0 || tt >= 1 || d >= bd) return;
            bd = d; best = { wallIdx: i, t: tt };
          });
          if (best) twins.push({ ...opening, id: `op-${dimSeq++}`, roomId: other.id, wallIdx: best.wallIdx, t: best.t, interior: true });
        }
        if (twins.length) opening.interior = true;
      }
    }
    setOpenings((prev) => [...prev, opening, ...twins]);
    // Auto-select the just-placed opening so the user can immediately copy it
    // (Ctrl+C) without an extra click to select it first.
    setSelectedOpeningId(id);
    setSelectedOpeningIds([]);
    // Windows and doors both open the size editor on placement so the builder
    // can confirm its size right after dropping the unit.
    // A pasted one (Ctrl+V) goes straight down with the copied settings.
    if (!src || width > 0) openEditDialog(width > 0 ? { ...opening, measured: true } : opening, true);
    // The window or door tool stays on after each placement, for the next
    // one, until another tool is chosen.
  };

  // Ctrl+V on copied windows/doors: a loose copy of each ~3 ft outside its
  // original's wall (on the side away from its room), each further paste a
  // unit-width-plus-a-foot further along. They go on the floor being worked
  // on, whichever floor they were copied from (same spot on the plan, so
  // they line up over the floor below), and keep every setting.
  const pasteLoose = (clip) => {
    const n = clip.pasteCount || 0;
    const items = Array.isArray(clip.items) && clip.items.length ? clip.items : [clip];
    const cw = cellWidthFt || 1;
    const made = items.map((src) => {
      const room = rooms.find((r) => r.id === src.roomId);
      const pts = room && roomWallPts(room);
      let col = 2, row = 2;
      if (pts && pts.length >= 2) {
        const A = pts[src.wallIdx % pts.length], B = pts[(src.wallIdx + 1) % pts.length];
        const dx = B.col - A.col, dy = B.row - A.row, L = Math.hypot(dx, dy) || 1;
        const ux = dx / L, uy = dy / L;
        let nx = -uy, ny = ux;
        const c = { col: A.col + src.t * dx, row: A.row + src.t * dy };
        if (pointInPoly(c.col + nx * 0.3, c.row + ny * 0.3, pts)) { nx = -nx; ny = -ny; }
        const out = 3 / cw, along = (n * ((src.width || 36) / 12 + 1)) / cw;
        col = c.col + nx * out + ux * along;
        row = c.row + ny * out + uy * along;
      }
      col = Math.max(1, Math.min(gridCols - 1, col));
      row = Math.max(1, Math.min(gridRows - 1, row));
      const { id: _id, roomId: _r, wallIdx: _w, t: _t, interior: _i, pasteCount: _p, items: _it, ...props } = src;
      return { ...props, id: `loose-${dimSeq++}`, col, row, floorId: activeFloorId };
    });
    setLooseOpenings((prev) => [...prev, ...made]);
    setSelectedLooseId(made[made.length - 1]?.id ?? null);
    setSelectedOpeningId(null);
    setSelectedOpeningIds([]);
    setOpeningClipboard((prev) => (prev ? { ...prev, pasteCount: n + 1 } : prev));
  };
  useEffect(() => {
    if (selectedRoomId || selectedOpeningId || selectedRoomIds.length || selectedOpeningIds.length) setSelectedLooseId(null);
  }, [selectedRoomId, selectedOpeningId, selectedRoomIds, selectedOpeningIds]);
  // A placed window/door dragged onto another wall (any room, either
  // direction): it moves there with all its settings, turned to match the
  // wall. (Its door twin on a neighbouring room goes; a new one is made if
  // the new wall is shared.) The drag's start already made the undo step.
  const relocateOpening = (id, spot) => {
    const op = openings.find((o) => o.id === id);
    if (!op) return;
    const gone = withTwins([id]);
    setOpenings((prev) => prev.filter((o) => !gone.has(o.id)));
    addOpening({ ...spot, type: op.type, props: op, noCommit: true });
  };
  // A placed window/door dragged into open space: it comes off its wall and
  // waits there, loose, to be dragged onto a wall.
  const detachOpening = (id, col, row) => {
    const op = openings.find((o) => o.id === id);
    if (!op) return;
    const gone = withTwins([id]);
    setOpenings((prev) => prev.filter((o) => !gone.has(o.id)));
    if (gone.has(selectedOpeningId)) setSelectedOpeningId(null);
    const room = rooms.find((r) => r.id === op.roomId);
    const { id: _id, roomId: _r, wallIdx: _w, t: _t, interior: _i, pasteCount: _p, ...props } = op;
    const lo = { ...props, id: `loose-${dimSeq++}`, col, row, floorId: room?.floorId ?? activeFloorId };
    setLooseOpenings((prev) => [...prev, lo]);
    setSelectedLooseId(lo.id);
  };
  // A loose window/door dropped on a wall: it becomes a real one there.
  const placeLoose = (id, spot) => {
    const lo = looseOpenings.find((o) => o.id === id);
    if (!lo) return;
    setLooseOpenings((prev) => prev.filter((o) => o.id !== id));
    setSelectedLooseId(null);
    addOpening({ ...spot, type: lo.type, props: lo });
  };

  // Save the window/door dialog: size, type and swing, applied to
  // every opening selected with it (and their twins).
  const saveOpening = (id, { width, height, doorType, swing }) => {
    const all = { width, height, ...(doorType ? { doorType } : {}), ...(swing ? { swing } : {}) };
    const group = (openingEdit?.id === id && openingEdit.groupIds?.length > 1) ? openingEdit.groupIds : [id];
    if (group.length > 1) {
      // Several selected: copy only what was changed in the dialog, so a new
      // U-factor doesn't also force one window's size onto the others.
      const orig = openings.find((o) => o.id === id) || {};
      // Sizes round-trip through feet in the dialog, so allow half an inch.
      const same = (k, a, b) => (typeof a === 'number' && typeof b === 'number')
        ? Math.abs(a - b) < ((k === 'width' || k === 'height') ? 0.5 : 1e-6)
        : a === b;
      const changed = Object.fromEntries(Object.entries(all).filter(([k, v]) => !same(k, v, orig[k])));
      const ids = new Set(group);
      commit();
      setOpenings((prev) => prev.map((o) => (o.id === id ? { ...o, ...all } : ids.has(o.id) ? { ...o, ...changed } : o)));
    } else {
      // Its copy on the next room gets the same size and kind (its own swing).
      const { swing: _s, ...shared } = all;
      const twins = new Set(twinsOf(openings.find((o) => o.id === id)).map((o) => o.id));
      setOpenings((prev) => prev.map((o) => (o.id === id ? { ...o, ...all } : twins.has(o.id) ? { ...o, ...shared } : o)));
    }
    setOpeningEdit(null);
  };

  // Open the right-click context menu for a door at the center of the door's
  // room (screen coords), clamped to the viewport so it never runs off-screen.
  const openOpeningContextMenu = (op, e) => {
    if (openingGroup(op).length < 2) { setSelectedOpeningId(op.id); setSelectedOpeningIds([]); }
    const room = rooms.find((r) => r.id === op.roomId);
    let cx = e.clientX, cy = e.clientY;
    const svg = e.target?.ownerSVGElement;
    if (svg && room) {
      try {
        const pt = svg.createSVGPoint();
        // 28 = DrawCanvas CELL size (viewBox units per grid cell).
        pt.x = (room.col + (room.w || 0) / 2) * 28;
        pt.y = (room.row + (room.h || 0) / 2) * 28;
        const screen = pt.matrixTransform(svg.getScreenCTM());
        cx = screen.x; cy = screen.y;
      } catch { /* fall back to cursor position */ }
    }
    cx = Math.max(8, Math.min(cx, window.innerWidth - 208));
    cy = Math.max(8, Math.min(cy, window.innerHeight - 268));
    setOpeningContextMenu({ op, x: cx, y: cy });
  };

  // Open the right-click "Room Properties" popup at the room's center, clamped
  // to stay fully on-screen.
  const openRoomProperties = (room, e) => {
    let cx = e.clientX, cy = e.clientY;
    const svg = e.target?.ownerSVGElement;
    if (svg && room) {
      try {
        const pt = svg.createSVGPoint();
        pt.x = (room.col + (room.w || 0) / 2) * 28;
        pt.y = (room.row + (room.h || 0) / 2) * 28;
        const s = pt.matrixTransform(svg.getScreenCTM());
        cx = s.x; cy = s.y;
      } catch { /* fall back to cursor */ }
    }
    const x = Math.max(120, Math.min(cx, window.innerWidth - 120));
    const y = Math.max(80, Math.min(cy, window.innerHeight - 80));
    // No room properties dialog here; rename by double-clicking the name.
    void room; void x; void y;
  };

  // Change a door's swing orientation (hinge end + open side).
  const setOpeningSwing = (id, swing) => {
    commit();
    const ids = new Set(openingGroup(openings.find((o) => o.id === id)));
    // A slider, garage door or wall opening has no swing: picking one makes
    // it a swinging (single) door, same size.
    const noSwing = new Set(['sliding', 'garage', 'opening']);
    setOpenings((prev) => prev.map((o) => (ids.has(o.id) ? { ...o, swing, ...(noSwing.has(o.doorType) ? { doorType: 'single' } : {}) } : o)));
    setOpeningContextMenu(null);
  };

  // Change a door's type. Defaults: single 3' x 7' (36" x 84"), double 6' x 7'
  // (72" x 84"), garage 8' x 9' (96" x 108").
  const setOpeningDoorType = (id, doorType) => {
    commit();
    const ids = new Set(openingGroup(openings.find((o) => o.id === id)));
    setOpenings((prev) => prev.map((o) => {
      if (!ids.has(o.id)) return o;
      const dims = doorType === 'opening'
        // A wall opening keeps its width; 7' tall.
        ? { width: o.width || 36, height: 84 }
        : doorType === 'garage'
        ? { width: 96, height: 108 }
        : doorType === 'sliding'
          ? { width: 72, height: 84 }
          : doorType === 'double'
            ? { width: 72, height: 84 }
            : { width: 36, height: 84 };
      return { ...o, doorType, ...dims };
    }));
    setOpeningContextMenu(null);
  };


  // Delete a window/door with its group and twins (undoable).
  const deleteOpening = (id) => {
    commit();
    const gone = withTwins(openingGroup(openings.find((o) => o.id === id)).concat(id));
    setOpenings((prev) => prev.filter((o) => !gone.has(o.id)));
    if (gone.has(selectedOpeningId)) setSelectedOpeningId(null);
    setSelectedOpeningIds((prev) => prev.filter((x) => !gone.has(x)));
    setOpeningEdit(null);
    setOpeningContextMenu(null);
  };

  // Slide a placed opening to a new position t along its wall (drag in Select).
  const moveOpening = (id, t, width) => {
    const op = openings.find((o) => o.id === id);
    if (!op) return;
    const moved = { ...op, t, ...(width != null ? { width } : {}) };
    const c = openingCentre(moved);
    const twins = new Set(twinsOf(op).map((o) => o.id));
    setOpenings((prev) => prev.map((o) => (o.id === id ? moved
      : twins.has(o.id) && c ? { ...o, t: tOnWall(o, c), ...(width != null ? { width } : {}) } : o)));
  };
  // A drag of a window/door starts: record one undo step for the whole drag.
  const startOpeningDrag = () => { commit(); };

  // Add a manual dimension between two grid points (Dimension tool). After
  // creating it, switch to Select mode and focus the new dimension so the user
  // can immediately drag it (perpendicular-only) without re-selecting.
  const addDimension = ({ x1, y1, x2, y2, anchors, boundary }) => {
    commit();
    const id = `dim-${dimSeq++}`;
    const dim = { id, x1, y1, x2, y2, floorId: activeFloorId, anchors, boundary: !!boundary };
    setDimensions((prev) => [...prev, dim]);
    // A dimension placed on a floor with its NOTATIONS turned off would be
    // invisible (only its end dots showed): turn them back on so it shows.
    setFloors((prev) => (prev.some((f) => f.id === activeFloorId && f.notationsVisible === false)
      ? prev.map((f) => (f.id === activeFloorId ? { ...f, notationsVisible: true } : f))
      : prev));
  };

  // Place an angle dimension at a polygon vertex, measuring the interior angle
  // between the two walls that meet there. The value is computed live from the
  // room's polygon at render time, so we only persist the attachment.
  // Measure > Angle passes { v, a, b } instead: a corner and a point on each
  // side, kept as drawn on the active floor.
  const addAngleDimension = ({ roomId, vertexIdx, v, a, b, r, l1, l2 }) => {
    commit();
    const id = `ang-${dimSeq++}`;
    const pt = (q) => q && { col: q.col, row: q.row };
    const line = (l) => l && { a: pt(l.a), b: pt(l.b) };
    const ad = v && a && b
      ? { id, v: pt(v), a: pt(a), b: pt(b), ...(r ? { r, l1: line(l1), l2: line(l2) } : {}), floorId: activeFloorId }
      : { id, roomId, vertexIdx };
    setAngleDimensions((prev) => [...prev, ad]);
    setSelectedAngleDimensionId(id);
    // Like dimensions: turn the floor's NOTATIONS on so the new one shows.
    if (ad.floorId) {
      setFloors((prev) => (prev.some((f) => f.id === activeFloorId && f.notationsVisible === false)
        ? prev.map((f) => (f.id === activeFloorId ? { ...f, notationsVisible: true } : f))
        : prev));
    }
  };

  // Selecting a dimension clears any room selection so the Delete key targets it.
  const selectDimension = (id) => {
    setSelectedDimensionId(id);
    setSelectedDimensionIds([]);
    setSelectedRoomId(null);
    setSelectedRoomIds([]);
    setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
    setSelectedOpeningId(null); setSelectedOpeningIds([]);
  };

  // Marquee-select a set of boundary dimensions (from a drag in Boundary
  // Dimension mode) so "Convert Selected to Room" can trace their outline.
  const selectDimensions = (ids) => {
    setSelectedDimensionIds(ids);
    setSelectedDimensionId(null);
    setSelectedRoomId(null);
    setSelectedRoomIds([]);
    setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
    setSelectedOpeningId(null); setSelectedOpeningIds([]);
  };

  // Select an angle dimension, clearing every other selection.
  const selectAngleDimension = (id) => {
    setSelectedAngleDimensionId(id);
    setSelectedAngleDimensionIds([]);
    setSelectedDimensionIds([]);
    setSelectedDimensionId(null);
    setSelectedRoomId(null);
    setSelectedRoomIds([]);
    setSelectedOpeningId(null); setSelectedOpeningIds([]);
  };

  // A Select box: everything it caught (rooms, dimensions, angles), together.
  const selectBox = ({ roomIds = [], dimIds = [], angleIds = [] }) => {
    setSelectedLeftover(null);
    setSelectedRoomId(null); setSelectedRoomIds(roomIds);
    setSelectedDimensionId(null); setSelectedDimensionIds(dimIds);
    setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds(angleIds);
    setSelectedOpeningId(null); setSelectedOpeningIds([]);
  };

  // Dimensions → Room: dimensions that join end to end in a closed loop become
  // a room, and those dimensions are removed. Uses the selected dimensions
  // when some are selected, else every dimension on this floor; any that
  // aren't part of the loop are left alone.
  const convertBoundaryDimsToRoom = () => {
    const onFloor = dimensions.filter((d) => d.boundary && (!d.floorId || d.floorId === activeFloorId));
    const picked = new Set([selectedDimensionId, ...selectedDimensionIds].filter(Boolean));
    const dims = picked.size >= 3 ? onFloor.filter((d) => picked.has(d.id)) : onFloor;
    const loop = findDimLoop(dims);
    if (!loop) {
      toast({ title: 'No closed loop', description: 'Dimensions → Room needs dimensions that join end to end all the way around. Check that the last one ends on the first one\'s start.' });
      return;
    }
    const simple = simplifyCollinearPts(loop.pts);
    if (simple.length < 3) return;
    const xs = simple.map((p) => p.col), ys = simple.map((p) => p.row);
    commit();
    const newId = `room-${roomSeq++}`;
    setRooms((prev) => [
      ...prev,
      {
        id: newId, col: Math.min(...xs), row: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys),
        label: `Room ${prev.length + 1}`,
        polyPts: simple.map((p) => ({ col: p.col, row: p.row })),
        dimWOffset: -1.5, dimHOffset: -1.5, floorId: activeFloorId,
      },
    ]);
    const gone = new Set(loop.ids);
    setDimensions((prev) => prev.filter((d) => !gone.has(d.id)));
    setSelectedDimensionIds([]);
    setSelectedDimensionId(null);
    setSelectedRoomId(newId);
  };

  // Drag an existing dimension to reposition it; one history entry per drag.
  const moveDimension = (id, x1, y1, x2, y2) => {
    setDimensions((prev) => prev.map((d) => (d.id === id ? { ...d, x1, y1, x2, y2 } : d)));
  };

  // A dimension drag starts: record one undo step for the whole drag.
  const startDimensionDrag = () => {
    commit();
  };

  // Snap the moved room to the grid, clamped to the canvas. One history entry
  // per drag. Dimensions anchored to the room's edges move along with it.
  const roomsRef = useRef(rooms);
  useEffect(() => { roomsRef.current = rooms; }, [rooms]);
  const floorsRef = useRef(floors);
  useEffect(() => { floorsRef.current = floors; }, [floors]);

  // A room is locked in place when its floor is locked (locks are per floor;
  // an older drawing's per-room lock is ignored).
  const isRoomLocked = (room) => {
    if (!room) return false;
    const fl = floorsRef.current.find((f) => f.id === room.floorId);
    return !!(fl && fl.locked);
  };
  // ── Canvas stretching ─────────────────────────────────────────────────
  // The canvas grows as rooms are dragged or drawn toward its edges, so a
  // drag can keep going. Right and bottom: when anything comes within
  // EDGE_GAP cells of the edge, add STRETCH more. The canvas is sized to fit
  // the window width, so the zoom grows with the columns and the drawing
  // keeps its size on screen. Left and top: a room pushed past the edge moves
  // everything over by STRETCH (see shiftCanvas).
  const STRETCH = 10, EDGE_GAP = 3;
  // Tells the canvas the drawing shifted, so a drag in progress and the view
  // follow: { dCol, dRow, n }.
  const [canvasShift, setCanvasShift] = useState(null);

  // When stretching adds columns, the zoom grows by the same ratio once the
  // new count is in, so the drawing keeps its size on screen (several
  // stretches before a render still give one correct ratio).
  const stretchingCols = useRef(false);
  const prevGridCols = useRef(gridCols);
  useEffect(() => {
    if (stretchingCols.current && prevGridCols.current > 0 && gridCols !== prevGridCols.current) {
      const k = gridCols / prevGridCols.current;
      setZoom((z) => Math.min(8, +(z * k).toFixed(4)));
    }
    stretchingCols.current = false;
    prevGridCols.current = gridCols;
  }, [gridCols]);
  const lastShiftAt = useRef(0);
  // Grow the canvas up or left: everything drawn (rooms, dimensions, boundary,
  // plans) moves dC columns and dR rows down-right so there's room in front of it.
  const shiftCanvas = (dC, dR) => {
    if (!dC && !dR) return;
    // One shift at a time: moves arriving before the view has caught up
    // would otherwise each add another stretch.
    const now = Date.now();
    if (now - lastShiftAt.current < 250) return;
    lastShiftAt.current = now;
    const mv = (q) => ({ ...q, col: q.col + dC, row: q.row + dR });
    setRooms((prev) => prev.map((r) => ({
      ...r, col: r.col + dC, row: r.row + dR,
      ...(Array.isArray(r.polyPts) ? { polyPts: r.polyPts.map(mv) } : {}),
      ...(Array.isArray(r.parts) ? { parts: r.parts.map(mv) } : {}),
    })));
    setFloorBoundaries((prev) => Object.fromEntries(Object.entries(prev || {}).map(([fid, polys]) => [fid, (polys || []).map((poly) => poly.map(mv))])));
    setDimensions((prev) => prev.map((d) => ({ ...d, x1: d.x1 + dC, x2: d.x2 + dC, y1: d.y1 + dR, y2: d.y2 + dR })));
    setUnderlays((prev) => Object.fromEntries(Object.entries(prev).map(([fid, u]) => [fid, u ? { ...u, xFt: u.xFt + dC * cellWidthFt, yFt: u.yFt + dR * cellHeightFt } : u])));
    if (dC) {
      stretchingCols.current = true;
      setGridCols((c) => Math.min(1000, c + dC));
    }
    if (dR) setGridRows((r) => Math.min(1000, r + dR));
    setCanvasShift((s) => ({ dCol: dC, dRow: dR, n: (s?.n || 0) + 1 }));
  };
  // Make the canvas reach past this extent (in cells): grow right/bottom
  // when it comes within EDGE_GAP of the edge, shift for left/top.
  const ensureCanvas = ({ minC = 0, minR = 0, maxC = 0, maxR = 0 }) => {
    if (minC < 0 || minR < 0) {
      shiftCanvas(minC < 0 ? Math.ceil(-minC) + STRETCH : 0, minR < 0 ? Math.ceil(-minR) + STRETCH : 0);
      return;
    }
    if (maxC > gridCols - EDGE_GAP && gridCols < 1000) {
      stretchingCols.current = true;
      setGridCols(Math.min(1000, Math.ceil(maxC) + STRETCH));
    }
    if (maxR > gridRows - EDGE_GAP && gridRows < 1000) setGridRows(Math.min(1000, Math.ceil(maxR) + STRETCH));
  };
  useEffect(() => {
    let maxC = 0, maxR = 0;
    const see = (q) => { if (q.col > maxC) maxC = q.col; if (q.row > maxR) maxR = q.row; };
    rooms.forEach((r) => getOutlinePoints(r).forEach(see));
    Object.values(floorBoundaries || {}).forEach((polys) => (polys || []).forEach((poly) => poly.forEach(see)));
    ensureCanvas({ maxC, maxR });
  }, [rooms, floorBoundaries]); // eslint-disable-line react-hooks/exhaustive-deps

  // Move a room to a new top-left position (rooms locked or past the boundary stay put).
  // A move that would push rooms over other rooms on their floor stops at
  // their walls, and slides along them: returns the share of (dCol, dRow)
  // the rooms in ids can take. Rooms that already overlap keep that overlap.
  const outlineOfRoom = (r) => (Array.isArray(r.polyPts) && r.polyPts.length >= 3 ? r.polyPts : getOutlinePoints(r));
  // (Off while ROOMS_STOP_ROOMS is false: the move is returned unchanged.)
  const limitMove = (ids, dCol, dRow) => {
    if (!ROOMS_STOP_ROOMS) return [dCol, dRow];
    const idSet = new Set(ids);
    const moving = roomsRef.current.filter((r) => idSet.has(r.id)).map((r) => ({ floorId: r.floorId, pts: outlineOfRoom(r) })).filter((m) => m.pts?.length >= 3);
    if (!moving.length) return [dCol, dRow];
    const box = (pts, dc = 0, dr = 0) => {
      const cs = pts.map((p) => p.col + dc), rs = pts.map((p) => p.row + dr);
      return [Math.min(...cs), Math.min(...rs), Math.max(...cs), Math.max(...rs)];
    };
    // Only rooms near the move matter.
    for (const m of moving) {
      const a = box(m.pts), b = box(m.pts, dCol, dRow);
      const L = Math.min(a[0], b[0]), T = Math.min(a[1], b[1]), R = Math.max(a[2], b[2]), B = Math.max(a[3], b[3]);
      m.others = roomsRef.current
        .filter((r) => !idSet.has(r.id) && r.floorId === m.floorId && r.visible !== false)
        .map(outlineOfRoom)
        .filter((q) => {
          if (!q?.length || q.length < 3) return false;
          const [l, t, r, bb] = box(q);
          return l < R && r > L && t < B && bb > T;
        });
    }
    const covered = (dc, dr) => moving.reduce((sum, m) => {
      if (!m.others.length) return sum;
      const pts = m.pts.map((p) => ({ col: p.col + dc, row: p.row + dr }));
      try { return sum + polygonArea(pts) - subtractAll([pts], m.others).reduce((a, q) => a + polygonArea(q), 0); } catch { return sum; }
    }, 0);
    const allow = covered(0, 0) + 0.05;
    if (covered(dCol, dRow) <= allow) return [dCol, dRow];
    // How far from (fc, fr) toward (fc + vc, fr + vr) the rooms can go.
    const reach = (fc, fr, vc, vr) => {
      if (!vc && !vr) return 0;
      if (covered(fc + vc, fr + vr) <= allow) return 1;
      let lo = 0, hi = 1;
      for (let k = 0; k < 14; k++) {
        const mid = (lo + hi) / 2;
        if (covered(fc + vc * mid, fr + vr * mid) <= allow) lo = mid; else hi = mid;
      }
      return lo;
    };
    // Across first, then down; or down first, then across: whichever goes
    // further, so a room slides along the wall it meets.
    const tx = reach(0, 0, dCol, 0), ty1 = reach(dCol * tx, 0, 0, dRow);
    const ty = reach(0, 0, 0, dRow), tx2 = reach(0, dRow * ty, dCol, 0);
    const a = [snapNear(dCol * tx), snapNear(dRow * ty1)], b = [snapNear(dCol * tx2), snapNear(dRow * ty)];
    return Math.hypot(...a) >= Math.hypot(...b) ? a : b;
  };

  // Move one room to a new top-left corner (col, row in cells), with its
  // windows, doors and dimensions.
  const moveRoom = (roomId, col, row) => {
    // Pushed past the left or top edge: make room there first; the next
    // pointer move carries on from the shifted drawing.
    if (col < 0 || row < 0) {
      const target = roomsRef.current.find((rm) => rm.id === roomId);
      if (target && !isRoomLocked(target)) shiftCanvas(col < 0 ? Math.ceil(-col) + STRETCH : 0, row < 0 ? Math.ceil(-row) + STRETCH : 0);
      return;
    }
    const c = Math.max(0, col);
    const r = Math.max(0, row);
    const room = roomsRef.current.find((rm) => rm.id === roomId);
    if (!room) return;
    if (isRoomLocked(room)) return;
    // Not over the rooms around it.
    const [dCol, dRow] = limitMove([roomId], c - room.col, r - room.row);
    setRooms((prev) => prev.map((rm) => {
      if (rm.id !== roomId) return rm;
      const c = rm.col + dCol, r = rm.row + dRow;
      if (rm.polyPts) {
        return {
          ...rm,
          col: c, row: r,
          polyPts: rm.polyPts.map((p) => ({ col: p.col + dCol, row: p.row + dRow })),
        };
      }
      if (rm.parts && rm.parts.length) {
        return {
          ...rm,
          col: c, row: r,
          parts: rm.parts.map((p) => ({ ...p, col: p.col + dCol, row: p.row + dRow })),
        };
      }
      return { ...rm, col: c, row: r };
    }));
    if (dCol === 0 && dRow === 0) return;
    setDimensions((prev) => prev.map((d) => moveDimWithRoom(d, room, dCol, dRow)));
  };

  // Move a group of rooms together by the same incremental delta (derived from
  // the anchor room's current position), so a marquee-selected cluster drags as
  // one unit. Dimensions anchored to any moved room shift along with the group.
  const moveRooms = (ids, anchorId, targetCol, targetRow) => {
    if (targetCol < 0 || targetRow < 0) {
      const a = roomsRef.current.find((rm) => rm.id === anchorId);
      if (a && !isRoomLocked(a)) shiftCanvas(targetCol < 0 ? Math.ceil(-targetCol) + STRETCH : 0, targetRow < 0 ? Math.ceil(-targetRow) + STRETCH : 0);
      return;
    }
    const c = Math.max(0, targetCol);
    const r = Math.max(0, targetRow);
    const anchor = roomsRef.current.find((rm) => rm.id === anchorId);
    if (!anchor) return;
    // Skip the move entirely if the dragged anchor is locked; this keeps a
    // locked room (and any locked members of a multi-selection) pinned.
    if (isRoomLocked(anchor)) return;
    // Not over the rooms around them.
    const [dCol, dRow] = limitMove(ids.filter((id) => { const rm = roomsRef.current.find((x) => x.id === id); return rm && !isRoomLocked(rm); }), c - anchor.col, r - anchor.row);
    if (dCol === 0 && dRow === 0) return;
    const idSet = new Set(ids);
    setRooms((prev) => prev.map((rm) => {
      if (!idSet.has(rm.id)) return rm;
      if (rm.polyPts) {
        return { ...rm, col: rm.col + dCol, row: rm.row + dRow, polyPts: rm.polyPts.map((p) => ({ col: p.col + dCol, row: p.row + dRow })) };
      }
      if (rm.parts && rm.parts.length) {
        return { ...rm, col: rm.col + dCol, row: rm.row + dRow, parts: rm.parts.map((p) => ({ ...p, col: p.col + dCol, row: p.row + dRow })) };
      }
      return { ...rm, col: rm.col + dCol, row: rm.row + dRow };
    }));
    const movedRooms = roomsRef.current.filter((rm) => idSet.has(rm.id));
    setDimensions((prev) => prev.map((d) => {
      const touches = movedRooms.some((rm) => {
        const { hRows, vCols } = roomEdges(rm);
        const isVert = Math.abs(d.x2 - d.x1) < 0.001 && Math.abs(d.y2 - d.y1) > 0.001;
        const isHorz = Math.abs(d.y2 - d.y1) < 0.001 && Math.abs(d.x2 - d.x1) > 0.001;
        if (isVert) return hRows.includes(d.y1) || hRows.includes(d.y2);
        if (isHorz) return vCols.includes(d.x1) || vCols.includes(d.x2);
        return false;
      });
      return touches ? { ...d, x1: d.x1 + dCol, y1: d.y1 + dRow, x2: d.x2 + dCol, y2: d.y2 + dRow } : d;
    }));
  };

  // Rotate a wall (polygon segment) to an exact angle in degrees, pivoting
  // around its first vertex and preserving the wall length, so only the second
  // endpoint moves. Standard math angle: 0° right, 90° up (row decreases).
  // Edit angle: two walls meeting at a corner were picked. Find that corner
  // in the room's outline and which of its walls turns.
  const pickCorner = ({ roomId, shared, movingFar }) => {
    const room = roomsRef.current.find((r) => r.id === roomId);
    if (!room || isRoomLocked(room)) return;
    const pts = outlineOfRoom(room);
    if (!pts || pts.length < 3) return;
    const n = pts.length;
    const close = (p, q) => Math.hypot(p.col - q.col, p.row - q.row) < 1e-3;
    const v = pts.findIndex((p) => close(p, shared));
    if (v < 0) return;
    const forward = close(pts[(v + 1) % n], movingFar);
    if (!forward && !close(pts[(v - 1 + n) % n], movingFar)) return;
    setCornerEdit({ roomId, v, forward, angle: interiorAngle(pts, v) });
  };
  // Edit angle: turn the corner picked (cornerEdit) to deg degrees, inside the
  // room. The second wall picked swings about the corner and keeps its length.
  const applyCornerAngle = (deg) => {
    if (!cornerEdit) return;
    const room = roomsRef.current.find((r) => r.id === cornerEdit.roomId);
    if (!room) return;
    const pts = outlineOfRoom(room);
    if (!pts || pts.length < 3) return;
    commit();
    const newPts = setCornerAngle(pts, cornerEdit.v, cornerEdit.forward, deg).map((p) => ({ col: snapNear(p.col), row: snapNear(p.row) }));
    const minCol = Math.min(...newPts.map((p) => p.col));
    const minRow = Math.min(...newPts.map((p) => p.row));
    const maxCol = Math.max(...newPts.map((p) => p.col));
    const maxRow = Math.max(...newPts.map((p) => p.row));
    setRooms((prev) => prev.map((rm) => (rm.id === room.id
      ? { ...rm, polyPts: newPts, parts: undefined, col: minCol, row: minRow, w: maxCol - minCol, h: maxRow - minRow }
      : rm)));
    setDimensions((prev) => reanchorDimensions(prev, room.id, newPts));
  };

  // Turn one wall of a polygon room to angleDeg (degrees from horizontal),
  // keeping its first corner where it is.
  const setWallAngle = (roomId, wallIdx, angleDeg) => {
    commit();
    setRooms((prev) => prev.map((rm) => {
      if (rm.id !== roomId || !rm.polyPts) return rm;
      const orig = rm.polyPts;
      const n = orig.length;
      const pts = orig.map((p) => ({ col: p.col, row: p.row }));
      const pivot = pts[wallIdx];
      const bIdx = (wallIdx + 1) % n;
      // Rotate the edited wall to the requested angle around its start vertex,
      // keeping its length. Screen-clockwise convention: 0° = right, 90° = down
      // (row increases), matching the wall angle badges.
      const len = Math.hypot(pts[bIdx].col - pivot.col, pts[bIdx].row - pivot.row) || 1;
      // The badge reads a wall the same either way along it (0-180), so of
      // the angle typed and the angle + 180, use the one nearer the way the
      // wall runs now: 0 on a 179-degree wall levels it instead of flipping it
      // over to the other side of its corner.
      const nowDeg = (Math.atan2(pts[bIdx].row - pivot.row, pts[bIdx].col - pivot.col) * 180) / Math.PI;
      const turn = (a) => Math.abs((((a - nowDeg) % 360) + 540) % 360 - 180);
      const useDeg = turn(angleDeg + 180) < turn(angleDeg) ? angleDeg + 180 : angleDeg;
      const th = (useDeg * Math.PI) / 180;
      pts[bIdx] = { col: pivot.col + len * Math.cos(th), row: pivot.row + len * Math.sin(th) };

      // Propagate the moved vertex forward: any axis-aligned wall that shares it
      // must STAY axis-aligned, so shift that wall's far endpoint along its axis
      // (vertical → match col, horizontal → match row). An angled wall absorbs
      // the change (its far end stays) and stops propagation. The pivot vertex
      // is never moved, so the wall on the other side of the edit is untouched.
      for (let step = 1; step < n; step++) {
        const j = (wallIdx + step) % n;
        const farIdx = (j + 1) % n;
        if (farIdx === wallIdx) break;
        const oA = orig[j], oB = orig[(j + 1) % n];
        const isHorz = Math.abs(oA.row - oB.row) < 0.001 && Math.abs(oA.col - oB.col) > 0.001;
        const isVert = Math.abs(oA.col - oB.col) < 0.001 && Math.abs(oA.row - oB.row) > 0.001;
        if (isHorz) {
          pts[farIdx] = { col: pts[farIdx].col, row: pts[j].row };
        } else if (isVert) {
          pts[farIdx] = { col: pts[j].col, row: pts[farIdx].row };
        } else {
          break;
        }
      }

      const minCol = Math.min(...pts.map((p) => p.col));
      const minRow = Math.min(...pts.map((p) => p.row));
      const maxCol = Math.max(...pts.map((p) => p.col));
      const maxRow = Math.max(...pts.map((p) => p.row));
      return { ...rm, polyPts: pts, col: minCol, row: minRow, w: maxCol - minCol, h: maxRow - minRow };
    }));
  };

  // A room's outline changed shape and its walls were renumbered (a room cut
  // out of it, say). Windows and doors are kept by wall number and position
  // along it, so put each one back where it actually was: on whichever wall
  // of that room now runs through the spot, or, if that stretch of wall now
  // belongs to another room (the room that was cut out), on that room's wall.
  // Never doubled up: if that room already has one there, it's dropped. Ones
  // whose spot is on no wall at all are left as they were.
  // `changed`: [{ roomId, oldPts, floorId? }] (floorId: for a room that's gone);
  // `nextRooms`: every room after the change. ownOnly: never move one onto
  // another room (a room was stretched, not cut).
  const reanchorOpenings = (ops, changed, nextRooms, ownOnly = false) => {
    const oldById = new Map(changed.map((c) => [c.roomId, c.oldPts]));
    const floorById = new Map(changed.map((c) => [c.roomId, c.floorId]));
    const EPS = 0.05;
    const onEdge = (P, ux, uy, A, B) => {
      const dx = B.col - A.col, dy = B.row - A.row, L = Math.hypot(dx, dy);
      if (L < 1e-9) return null;
      if (Math.abs(ux * dy - uy * dx) / L > 0.02) return null; // not parallel
      const t = ((P.col - A.col) * dx + (P.row - A.row) * dy) / (L * L);
      if (t <= 0 || t >= 1) return null;
      const d = Math.abs((P.col - A.col) * dy - (P.row - A.row) * dx) / L;
      return d < EPS ? t : null;
    };
    const findOn = (room, P, ux, uy) => {
      const pts = roomWallPts(room);
      if (!pts || pts.length < 2) return null;
      for (let i = 0; i < pts.length; i++) {
        const t = onEdge(P, ux, uy, pts[i], pts[(i + 1) % pts.length]);
        if (t != null) return { wallIdx: i, t };
      }
      return null;
    };
    const out = [];
    const placed = [];
    for (const o of ops) {
      const oldPts = oldById.get(o.roomId);
      if (!oldPts) { out.push(o); continue; }
      const A = oldPts[o.wallIdx], B = oldPts[(o.wallIdx + 1) % oldPts.length];
      if (!A || !B) { out.push(o); continue; }
      const L = Math.hypot(B.col - A.col, B.row - A.row) || 1;
      const ux = (B.col - A.col) / L, uy = (B.row - A.row) / L;
      const P = { col: A.col + o.t * (B.col - A.col), row: A.row + o.t * (B.row - A.row) };
      const own = nextRooms.find((r) => r.id === o.roomId);
      let hit = own && findOn(own, P, ux, uy);
      let roomId = o.roomId;
      if (!hit && !ownOnly) {
        const floorId = own?.floorId ?? floorById.get(o.roomId);
        for (const r of nextRooms) {
          if (r.id === o.roomId || (floorId && r.floorId !== floorId)) continue;
          const h = findOn(r, P, ux, uy);
          if (h) { hit = h; roomId = r.id; break; }
        }
      }
      if (!hit) { out.push(o); continue; }
      if (roomId !== o.roomId) {
        // Already one of this kind on that room at that spot: don't double up.
        const r = nextRooms.find((x) => x.id === roomId);
        const rp = roomWallPts(r);
        const wl = Math.hypot((rp[(hit.wallIdx + 1) % rp.length].col - rp[hit.wallIdx].col) * (cellWidthFt || 1), (rp[(hit.wallIdx + 1) % rp.length].row - rp[hit.wallIdx].row) * (cellHeightFt || 1)) * 12;
        const clash = [...ops.filter((q) => !oldById.has(q.roomId)), ...placed].some((q) => q.roomId === roomId && q.type === o.type && q.wallIdx === hit.wallIdx
          && Math.abs(q.t - hit.t) * wl < ((q.width || 36) + (o.width || 36)) / 2);
        if (clash) continue;
      }
      const moved = { ...o, roomId, wallIdx: hit.wallIdx, t: hit.t };
      out.push(moved);
      if (roomId !== o.roomId) placed.push(moved);
    }
    return out;
  };

  // A room was stretched or reshaped (room → nextRoom): its windows and doors
  // stay where they are on the plan, wherever that spot is on the new walls.
  // Before, a window kept its place as a fraction of its wall, so lengthening
  // the wall slid it off the plan's window. One on a wall that moved (the
  // spot's no longer on any wall) moves with that wall.
  const lastKept = useRef(null);
  const keepOpeningsInPlace = (room, nextRoom) => {
    let oldPts = room && roomWallPts(room);
    if (!oldPts) return;
    // Mid-drag, two moves can come before the room's new shape is drawn, both
    // starting from the same (old) room: the second starts where the first
    // left the walls.
    if (lastKept.current?.room === room) oldPts = lastKept.current.pts;
    lastKept.current = { room, pts: roomWallPts(nextRoom) };
    const nextRooms = roomsRef.current.map((rm) => (rm.id === room.id ? nextRoom : rm));
    setOpenings((prev) => (prev.some((o) => o.roomId === room.id)
      ? reanchorOpenings(prev, [{ roomId: room.id, oldPts }], nextRooms, true) : prev));
  };

  // Drag a single outline vertex (Edit Points). A rect or combined room is
  // converted to a polygon on first edit so the shape becomes free-form; the
  // bounding box is recomputed so dimensions anchored to its edges still track.
  const movePolyVertex = (roomId, vertexIdx, col, row, opts) => {
    const room = roomsRef.current.find((r) => r.id === roomId);
    if (!room) return;
    if (isRoomLocked(room)) return;
    // Work from the shape the room had when its corner was grabbed (basePts),
    // so each move starts fresh.
    const pts = opts?.basePts?.length >= 3 ? opts.basePts
      : (Array.isArray(room.polyPts) && room.polyPts.length >= 3 ? room.polyPts : getOutlinePoints(room));
    let newPts;
    // The corner was dropped on a corner of another room on this floor that
    // overlaps this one: cut that room's footprint out of this one, so this
    // room wraps around it and they share walls (e.g. a big room drawn over a
    // closet, dragged onto the closet's inner corner). If the other room
    // doesn't overlap, or would leave this room in pieces, the corner just
    // moves there.
    if (opts?.subtractRoomId) {
      const inner = roomsRef.current.find((r) => r.id === opts.subtractRoomId);
      if (inner) {
        const innerPts = Array.isArray(inner.polyPts) && inner.polyPts.length >= 3 ? inner.polyPts : getOutlinePoints(inner);
        const pieces = subtractAll([pts], [innerPts]);
        const before = polygonArea(pts);
        if (pieces.length === 1 && polygonArea(pieces[0]) < before - 1e-3) newPts = pieces[0];
      }
    }
    if (!newPts) {
      // The corner lines up with the walls around it.
      [col, row] = snapAlign(room, [{ value: col, horiz: false }, { value: row, horiz: true }], pts.filter((_, i) => i !== vertexIdx));
      // Not past the boundary.
      const o = pts[vertexIdx];
      const at = (k) => pts.map((p, i) => (i === vertexIdx ? { col: o.col + (col - o.col) * k, row: o.row + (row - o.row) * k } : p));
      const lim = stretchLimit(room, at);
      if (lim <= 0) return;
      newPts = lim < 1
        ? pts.map((p, i) => (i === vertexIdx ? { col: snapNear(o.col + (col - o.col) * lim), row: snapNear(o.row + (row - o.row) * lim) } : p))
        : at(1);
    }
    // A corner dropped in line with its neighbours leaves one straight wall.
    { const tidy = cleanPolygon(newPts); if (tidy.length >= 3) newPts = tidy; }
    const minCol = Math.min(...newPts.map((p) => p.col));
    const minRow = Math.min(...newPts.map((p) => p.row));
    const maxCol = Math.max(...newPts.map((p) => p.col));
    const maxRow = Math.max(...newPts.map((p) => p.row));
    const nextRoom = { ...room, polyPts: newPts, parts: undefined, col: minCol, row: minRow, w: maxCol - minCol, h: maxRow - minRow };
    setRooms((prev) => prev.map((rm) => (rm.id === roomId ? nextRoom : rm)));
    setDimensions((prev) => reanchorDimensions(prev, roomId, newPts));
    // The walls were renumbered (corner count changed): keep its windows and
    // doors where they really are.
    const oldPts = roomWallPts(room);
    if (oldPts && oldPts.length !== newPts.length) {
      const nextRooms = roomsRef.current.map((rm) => (rm.id === roomId ? nextRoom : rm));
      setOpenings((prev) => reanchorOpenings(prev, [{ roomId, oldPts }], nextRooms));
    } else keepOpeningsInPlace(room, nextRoom);
  };

  // Drag a wall's midpoint (center edit point): translate both endpoints of
  // that wall by the incremental pointer delta so the whole wall moves and the
  // room resizes along that side. Also converts rect/combined rooms on first edit.
  // After a wall is dragged: corners left in the middle of a straight wall
  // (two walls now in line) or doubled up go, so it's one wall again with
  // its two ends and middle handle.
  const tidyRoomOutline = (roomId) => {
    const room = roomsRef.current.find((r) => r.id === roomId);
    if (!room || !Array.isArray(room.polyPts) || room.polyPts.length < 4) return;
    const tidy = cleanPolygon(room.polyPts);
    if (tidy.length < 3 || tidy.length === room.polyPts.length) return;
    const nextRoom = { ...room, polyPts: tidy };
    setRooms((prev) => prev.map((rm) => (rm.id === roomId ? nextRoom : rm)));
    setDimensions((prev) => reanchorDimensions(prev, roomId, tidy));
    // Its windows and doors stay where they are on the renumbered walls.
    const oldPts = roomWallPts(room);
    if (oldPts) {
      const nextRooms = roomsRef.current.map((rm) => (rm.id === roomId ? nextRoom : rm));
      setOpenings((prev) => reanchorOpenings(prev, [{ roomId, oldPts }], nextRooms));
    }
  };
  // Stretch a room by moving one whole wall dCol / dRow cells; the walls on
  // either side lengthen or shorten to follow.
  const moveWall = (roomId, wallIdx, dCol, dRow) => {
    if (dCol === 0 && dRow === 0) return;
    const room = roomsRef.current.find((r) => r.id === roomId);
    if (!room) return;
    if (isRoomLocked(room)) return;
    const pts = Array.isArray(room.polyPts) && room.polyPts.length >= 3 ? room.polyPts : getOutlinePoints(room);
    const n = pts.length;
    // Stretch: the wall only moves straight out from or into the room, so a
    // top wall goes up and down and never slides sideways.
    const A = pts[wallIdx], B = pts[(wallIdx + 1) % n];
    const len = Math.hypot(B.col - A.col, B.row - A.row);
    if (len > 0) {
      const nx = -(B.row - A.row) / len, ny = (B.col - A.col) / len;
      const along = dCol * nx + dRow * ny;
      dCol = Math.abs(nx) < 1e-9 ? 0 : along * nx;
      dRow = Math.abs(ny) < 1e-9 ? 0 : along * ny;
      if (Math.abs(dCol) < 1e-9 && Math.abs(dRow) < 1e-9) return;
    }
    // A straight wall lines up with the walls around it.
    if (Math.abs(A.row - B.row) < 1e-9 && dRow) dRow = snapAlign(room, [{ value: A.row + dRow, horiz: true }])[0] - A.row;
    else if (Math.abs(A.col - B.col) < 1e-9 && dCol) dCol = snapAlign(room, [{ value: A.col + dCol, horiz: false }])[0] - A.col;
    const moved = (k) => pts.map((p, i) =>
      (i === wallIdx || i === (wallIdx + 1) % n) ? { col: p.col + dCol * k, row: p.row + dRow * k } : p
    );
    // Not past the boundary, nor into the next room.
    const lim = stretchLimit(room, moved);
    if (lim <= 0) return;
    if (lim < 1) { dCol = snapNear(A.col + dCol * lim) - A.col; dRow = snapNear(A.row + dRow * lim) - A.row; }
    const newPts = moved(1);
    const minCol = Math.min(...newPts.map((p) => p.col));
    const minRow = Math.min(...newPts.map((p) => p.row));
    const maxCol = Math.max(...newPts.map((p) => p.col));
    const maxRow = Math.max(...newPts.map((p) => p.row));
    const nextRoom = { ...room, polyPts: newPts, parts: undefined, col: minCol, row: minRow, w: maxCol - minCol, h: maxRow - minRow };
    setRooms((prev) => prev.map((rm) => (rm.id === roomId ? nextRoom : rm)));
    setDimensions((prev) => reanchorDimensions(prev, roomId, newPts));
    keepOpeningsInPlace(room, nextRoom);
  };

  // Resize a room from an edge/corner drag. For combined (parts-based) rooms,
  // scale every part proportionally from the previous bounding box so the union
  // keeps its shape. One history entry per resize (committed at drag start).
  // How much of a room's outline sits outside its floor's boundary.
  const outsideBoundary = (pts, floorId) => {
    const bnd = floorBoundaries[floorId];
    if (!bnd?.length || !pts?.length) return 0;
    try { return subtractAll([pts], bnd).reduce((a, q) => a + polygonArea(q), 0); } catch { return 0; }
  };
  // Stretching a room stops at the boundary: of a change from shapeAt(0) to
  // shapeAt(1), the furthest part (0..1) that doesn't push the room further
  // past the boundary than it already was.
  const boundaryLimit = (floorId, shapeAt) => {
    if (!floorBoundaries[floorId]?.length) return 1;
    const allow = outsideBoundary(shapeAt(0), floorId) + 0.05;
    if (outsideBoundary(shapeAt(1), floorId) <= allow) return 1;
    let lo = 0, hi = 1;
    for (let k = 0; k < 14; k++) {
      const mid = (lo + hi) / 2;
      if (outsideBoundary(shapeAt(mid), floorId) <= allow) lo = mid; else hi = mid;
    }
    noteBoundaryStop(floorId);
    return lo;
  };
  // Stretching a room stops at the rooms beside it: of a change from
  // shapeAt(0) to shapeAt(1), the share it can take before the room covers
  // more of the other rooms on its floor than it did (a room drawn inside
  // another keeps the overlap it started with).
  const roomsLimit = (room, shapeAt) => {
    const others = roomsRef.current
      .filter((r) => r.id !== room.id && r.floorId === room.floorId && r.visible !== false)
      .map((r) => (Array.isArray(r.polyPts) && r.polyPts.length >= 3 ? r.polyPts : getOutlinePoints(r)))
      .filter((q) => q?.length >= 3);
    if (!others.length) return 1;
    const covered = (pts) => {
      try { return polygonArea(pts) - subtractAll([pts], others).reduce((a, q) => a + polygonArea(q), 0); } catch { return 0; }
    };
    const allow = covered(shapeAt(0)) + 0.05;
    if (covered(shapeAt(1)) <= allow) return 1;
    let lo = 0, hi = 1;
    for (let k = 0; k < 14; k++) {
      const mid = (lo + hi) / 2;
      if (covered(shapeAt(mid)) <= allow) lo = mid; else hi = mid;
    }
    return lo;
  };
  // Stretching snaps a moving edge into line with the walls of the other
  // rooms (and the boundary) on its floor when it comes within half a foot,
  // and a guide line shows they're on the same line.
  const [alignGuides, setAlignGuides] = useState([]);
  const alignTimer = useRef(null);
  // The columns and rows a moving edge of `room` can snap to: walls of the
  // other rooms on its floor, the boundary, and the room's own other corners.
  const alignTargets = (room, own = []) => {
    const cols = new Set(), rows = new Set();
    // The room's own other corners: a corner dragged level with its
    // neighbour makes that wall straight across (or up and down).
    for (const p of own) { cols.add(p.col); rows.add(p.row); }
    for (const r of roomsRef.current) {
      if (r.id === room.id || r.floorId !== room.floorId || r.visible === false) continue;
      for (const p of outlineOfRoom(r) || []) { cols.add(p.col); rows.add(p.row); }
    }
    for (const poly of floorBoundaries[room.floorId] || []) for (const p of poly) { cols.add(p.col); rows.add(p.row); }
    return { cols: [...cols], rows: [...rows] };
  };
  // snaps: [{ value, horiz }] -> the values snapped, and the guides shown.
  const snapAlign = (room, wants, own = []) => {
    // Snap off: walls go exactly where they're dragged, no pull to others.
    if (!snapToGrid) { setAlignGuides([]); return wants.map(({ value }) => value); }
    const { cols, rows } = alignTargets(room, own);
    const guides = [];
    const out = wants.map(({ value, horiz }) => {
      const list = horiz ? rows : cols;
      const tol = 0.5 / ((horiz ? cellHeightFt : cellWidthFt) || 1);
      let best = null;
      for (const v of list) if (Math.abs(v - value) <= tol && (best == null || Math.abs(v - value) < Math.abs(best - value))) best = v;
      if (best == null) return value;
      guides.push({ horiz, at: best });
      return best;
    });
    setAlignGuides(guides);
    clearTimeout(alignTimer.current);
    if (guides.length) alignTimer.current = setTimeout(() => setAlignGuides([]), 900);
    return out;
  };
  // How far a stretch can go: not past the boundary, nor into another room.
  const stretchLimit = (room, shapeAt) => Math.min(boundaryLimit(room.floorId, shapeAt), ROOMS_STOP_ROOMS ? roomsLimit(room, shapeAt) : 1);
  // A room was stopped by its floor's boundary: show the boundary (orange,
  // even where rooms cover it) for a moment, and say once in a while why the
  // room won't go further.
  const [boundaryStop, setBoundaryStop] = useState(null);
  const boundaryStopTimer = useRef(null);
  const boundaryStopToastAt = useRef(0);
  // A room was stopped by the boundary of floorId: flash the boundary.
  const noteBoundaryStop = (floorId) => {
    setBoundaryStop(floorId);
    clearTimeout(boundaryStopTimer.current);
    boundaryStopTimer.current = setTimeout(() => setBoundaryStop(null), 1800);
    const now = Date.now();
    if (now - boundaryStopToastAt.current > 20000) {
      boundaryStopToastAt.current = now;
      toast({
        title: 'Stopped at the floor boundary',
        description: 'Rooms stay inside the floor\'s boundary (the orange dashed line). To go further, open Boundary and drag its edge out, or remove the boundary.',
      });
    }
  };
  // Corner points of a rectangle, clockwise from top-left.
  const rectPts = (c, r, w, h) => [{ col: c, row: r }, { col: c + w, row: r }, { col: c + w, row: r + h }, { col: c, row: r + h }];
  // Round to the nearest quarter cell when within a hair of it, else to 1/1000.
  const snapNear = (v) => (Math.abs(v - Math.round(v * 4) / 4) < 0.02 ? Math.round(v * 4) / 4 : Math.round(v * 1000) / 1000);

  // Resize a rectangle room from a corner/edge handle, stopping at the boundary;
  // anchored dimensions follow the moved edges.
  const resizeRoom = (roomId, col, row, w, h) => {
    const room = roomsRef.current.find((r) => r.id === roomId);
    if (isRoomLocked(room)) return;
    // Pulled past the left or top edge: stretch the canvas there first.
    if (col < 0 || row < 0) {
      shiftCanvas(col < 0 ? Math.ceil(-col) + STRETCH : 0, row < 0 ? Math.ceil(-row) + STRETCH : 0);
      return;
    }
    if (room && !(room.parts && room.parts.length > 1)) {
      // Not past the boundary: each edge goes as far as the boundary lets it.
      const L0 = room.col, T0 = room.row, R0 = room.col + room.w, B0 = room.row + room.h;
      let L1 = col, T1 = row, R1 = col + w, B1 = row + h;
      // Edges being dragged line up with the walls around them.
      {
        const moving = [[L1, L0, false], [T1, T0, true], [R1, R0, false], [B1, B0, true]];
        const wants = moving.filter(([v, v0]) => Math.abs(v - v0) > 1e-9).map(([value, , horiz]) => ({ value, horiz }));
        const snapped = snapAlign(room, wants);
        let k = 0;
        const pick = ([v, v0]) => (Math.abs(v - v0) > 1e-9 ? snapped[k++] : v);
        [L1, T1, R1, B1] = moving.map(pick);
        if (R1 - L1 > 0.01 && B1 - T1 > 0.01) { col = L1; row = T1; w = R1 - L1; h = B1 - T1; }
      }
      const at = (t) => {
        const L = L0 + (L1 - L0) * t, T = T0 + (T1 - T0) * t, R = R0 + (R1 - R0) * t, B = B0 + (B1 - B0) * t;
        return rectPts(L, T, R - L, B - T);
      };
      const t = stretchLimit(room, at);
      if (t < 1) {
        if (t <= 0) return;
        const L = snapNear(L0 + (L1 - L0) * t), T = snapNear(T0 + (T1 - T0) * t);
        const R = snapNear(R0 + (R1 - R0) * t), B = snapNear(B0 + (B1 - B0) * t);
        col = L; row = T; w = R - L; h = B - T;
      }
    }
    setRooms((prev) => prev.map((rm) => {
      if (rm.id !== roomId) return rm;
      if (rm.parts && rm.parts.length) {
        const oW = rm.w || 1, oH = rm.h || 1;
        const sx = w / oW, sy = h / oH;
        const parts = rm.parts.map((p) => ({
          ...p,
          col: col + (p.col - rm.col) * sx,
          row: row + (p.row - rm.row) * sy,
          w: p.w * sx,
          h: p.h * sy,
        }));
        return { ...rm, col, row, w, h, parts };
      }
      return { ...rm, col, row, w, h };
    }));
    // A plain rectangle's windows and doors stay put on the plan.
    if (room && !room.parts?.length && !Array.isArray(room.polyPts)) keepOpeningsInPlace(room, { ...room, col, row, w, h });
    // Dimensions anchored to this room's edges follow the resize so their
    // measured value stays correct as the room grows/shrinks.
    if (room && !Array.isArray(room.polyPts)) {
      const oldBox = { left: room.col, right: room.col + room.w, top: room.row, bottom: room.row + room.h };
      const newBox = { left: col, right: col + w, top: row, bottom: row + h };
      setDimensions((prev) => prev.map((d) => moveDimWithResize(d, oldBox, newBox)));
    }
  };

  // A room drag starts: record one undo step for the whole drag.
  const startRoomDrag = () => {
    commit();
  };

  // Delete the selected opening, dimension, or room (in priority).
  // Rooms going away take their dimensions with them: a dimension measured
  // from a removed room's corners (its anchors), and an angle on its walls.
  // A dimension with no anchors goes when both its ends sit on a removed
  // room's outline and on no room that stays.
  const dropRoomNotations = (goneIds) => {
    const gone = new Set(goneIds);
    if (!gone.size) return;
    const onOutline = (r, x, y) => {
      const pts = getOutlinePoints(r) || [];
      return pts.some((a, i) => {
        const b = pts[(i + 1) % pts.length];
        const len = Math.hypot(b.col - a.col, b.row - a.row);
        if (!len) return false;
        const t = ((x - a.col) * (b.col - a.col) + (y - a.row) * (b.row - a.row)) / (len * len);
        if (t < -0.001 || t > 1.001) return false;
        return Math.hypot(a.col + t * (b.col - a.col) - x, a.row + t * (b.row - a.row) - y) < 0.01;
      });
    };
    const goneRooms = rooms.filter((r) => gone.has(r.id));
    const stay = rooms.filter((r) => !gone.has(r.id));
    setDimensions((prev) => prev.filter((d) => {
      const ids = (d.anchors || []).map((a) => a?.roomId).filter(Boolean);
      if (ids.length) return !ids.some((id) => gone.has(id));
      const ends = [[d.x1, d.y1], [d.x2, d.y2]];
      const onGone = ends.every(([x, y]) => goneRooms.some((r) => r.floorId === d.floorId && onOutline(r, x, y)));
      const onStay = ends.some(([x, y]) => stay.some((r) => r.floorId === d.floorId && onOutline(r, x, y)));
      return !(onGone && !onStay);
    }));
    setAngleDimensions((prev) => prev.filter((a) => {
      if (a.roomId) return !gone.has(a.roomId);
      if (!a.v) return true;
      const onGone = goneRooms.some((r) => r.floorId === a.floorId && onOutline(r, a.v.col, a.v.row));
      const onStay = stay.some((r) => r.floorId === a.floorId && onOutline(r, a.v.col, a.v.row));
      return !(onGone && !onStay);
    }));
  };
  // DXF for AutoCAD / Wrightsoft (lib/dxfExport): one file per floor, in
  // inches, every floor on the same origin so they stack when imported.
  // DXF for Wrightsoft / AutoCAD (lib/dxfExport), in inches. One floor: a
  // Save As window (in Chrome and Edge) so the file can be named and put
  // anywhere. All floors: pick a folder once; each floor is its own file,
  // every floor on the same origin so they stack. Other browsers download.
  const exportDxf = async (floorIds) => {
    const pdfName = Object.values(planLog || {})[0]?.name || '';
    const base = String(projectInfo.name || pdfName || fileName || 'plan').replace(/\.[^.]+$/, '').replace(/[^\w .-]+/g, '').trim() || 'plan';
    // One origin (lower-left corner of the whole house, every floor) so floors exported apart still stack.
    // Inner boundaries are guides for Auto Scan, not rooms: never exported.
    const realRooms = rooms.filter((r) => !r.guide);
    const origin = dxfOrigin(realRooms, Object.values(floorBoundaries || {}).flat());
    const files = floorIds.map((fid) => {
      const { text, roomCount, boundaryCount } = buildFloorDxf({ rooms: realRooms, openings, floorId: fid, cellWidthFt, cellHeightFt, boundary: floorBoundaries[fid] || null, origin });
      const floorName = floors.find((f) => f.id === fid)?.name || 'Floor';
      const name = floors.length > 1 ? `${base} - ${floorName}.dxf` : `${base}.dxf`;
      return { text, roomCount: roomCount + boundaryCount, name: name.replace(/[^\w .-]+/g, '') };
    }).filter((f) => f.roomCount > 0);
    if (!files.length) { toast({ title: 'Nothing to export', description: floorIds.length > 1 ? 'No floor has rooms yet.' : 'This floor has no rooms yet.' }); return; }
    const download = (f) => {
      const url = URL.createObjectURL(new Blob([f.text], { type: 'application/dxf' }));
      const a = document.createElement('a');
      a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    };
    try {
      if (files.length === 1 && typeof window.showSaveFilePicker === 'function') {
        const h = await window.showSaveFilePicker({ suggestedName: files[0].name, types: [{ description: 'AutoCAD DXF', accept: { 'application/dxf': ['.dxf'] } }] });
        const w = await h.createWritable(); await w.write(files[0].text); await w.close();
        toast({ title: 'DXF saved', description: `${h.name || files[0].name}, in inches.` });
        return;
      }
      if (files.length > 1 && typeof window.showDirectoryPicker === 'function') {
        const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
        for (const f of files) {
          const h = await dir.getFileHandle(f.name, { create: true });
          const w = await h.createWritable(); await w.write(f.text); await w.close();
        }
        toast({ title: `${files.length} DXF files saved`, description: `${files.map((f) => f.name).join(', ')}, in ${dir.name}. Inches.` });
        return;
      }
    } catch (err) {
      if (err?.name === 'AbortError') return; // cancelled
      // Picker refused (an iframe, say): fall back to downloads.
    }
    files.forEach((f, k) => setTimeout(() => download(f), k * 500));
    toast({ title: files.length > 1 ? `${files.length} DXF files saved` : 'DXF saved',
      description: `${files.map((f) => f.name).join(', ')}. Inches, one file per floor.` });
  };
  // Delete whatever is selected: rooms (with their windows and doors),
  // dimensions, angles, a window or door, or a leftover piece.
  const deleteSelected = () => {
    if (selectedLeftover) { removeLeftoverPiece(); return; }
    // A Select box can pick rooms, dimensions and angles together: delete
    // them all in one step (one Undo brings them all back).
    {
      const rIds = new Set([selectedRoomId, ...selectedRoomIds].filter(Boolean));
      const dIds = new Set([selectedDimensionId, ...selectedDimensionIds].filter(Boolean));
      const aIds = new Set([selectedAngleDimensionId, ...selectedAngleDimensionIds].filter(Boolean));
      const kinds = [rIds.size, dIds.size, aIds.size].filter(Boolean).length;
      if (kinds > 1 || aIds.size > 1) {
        commit();
        if (rIds.size) { setRooms((prev) => prev.filter((r) => !rIds.has(r.id))); dropRoomNotations(rIds); }
        if (dIds.size) setDimensions((prev) => prev.filter((d) => !dIds.has(d.id)));
        if (aIds.size) setAngleDimensions((prev) => prev.filter((d) => !aIds.has(d.id)));
        setSelectedRoomId(null); setSelectedRoomIds([]);
        setSelectedDimensionId(null); setSelectedDimensionIds([]);
        setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
        return;
      }
    }
    // Everything picked with Ctrl+click (rooms, windows, doors) goes in one
    // step, and one Undo brings it all back.
    const opIds = new Set([selectedOpeningId, ...selectedOpeningIds].filter(Boolean));
    const ctrlRoomIds = Array.from(new Set([selectedRoomId, ...selectedRoomIds].filter(Boolean)));
    if (opIds.size && (ctrlRoomIds.length || opIds.size > 1)) {
      commit();
      const rIds = new Set(ctrlRoomIds);
      const gone = withTwins([...opIds]);
      setOpenings((prev) => prev.filter((o) => !gone.has(o.id)));
      if (rIds.size) { setRooms((prev) => prev.filter((r) => !rIds.has(r.id))); dropRoomNotations(rIds); }
      if (openingEdit && opIds.has(openingEdit.id)) setOpeningEdit(null);
      setSelectedOpeningId(null);
      setSelectedOpeningIds([]);
      setSelectedRoomId(null);
      setSelectedRoomIds([]);
      return;
    }
    if (opIds.size) {
      const only = [...opIds][0];
      const gone = withTwins([only]);
      commit();
      setOpenings((prev) => prev.filter((o) => !gone.has(o.id)));
      setSelectedOpeningId(null);
      setSelectedOpeningIds([]);
      if (openingEdit?.id === only) setOpeningEdit(null);
      return;
    }
    if (selectedAngleDimensionId) {
      commit();
      setAngleDimensions((prev) => prev.filter((d) => d.id !== selectedAngleDimensionId));
      setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
      return;
    }
    if (selectedDimensionIds.length) {
      commit();
      const ids = new Set(selectedDimensionIds);
      setDimensions((prev) => prev.filter((d) => !ids.has(d.id)));
      setSelectedDimensionIds([]);
      return;
    }
    if (selectedDimensionId) {
      commit();
      setDimensions((prev) => prev.filter((d) => d.id !== selectedDimensionId));
      setSelectedDimensionId(null);
      return;
    }
    const roomIds = Array.from(new Set([selectedRoomId, ...selectedRoomIds].filter(Boolean)));
    if (!roomIds.length) return;
    commit();
    const ids = new Set(roomIds);
    setRooms((prev) => prev.filter((r) => !ids.has(r.id)));
    dropRoomNotations(ids);
    setSelectedRoomId(null);
    setSelectedRoomIds([]);
  };

  // Plain select: set the single selection and clear any Ctrl-built multi-selection.
  // Clicking empty space (null) clears both the single and multi selections.
  const selectRoom = (id) => {
    setSelectedLeftover(null);
    setSelectedRoomId(id);
    setSelectedRoomIds([]);
    setSelectedDimensionId(null);
    setSelectedDimensionIds([]);
    setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
    // Clicking a room releases every other selection so only one thing is
    // selected at a time unless the user holds Ctrl to build a multi-selection.
    setSelectedOpeningId(null);
    setSelectedOpeningIds([]);
  };

  // Marquee selection: set a multi-selection directly (clears the single
  // selection) so the grabbed group can be moved together.
  const selectRooms = (ids) => {
    setSelectedRoomId(null);
    setSelectedRoomIds(ids);
    setSelectedDimensionId(null);
    setSelectedDimensionIds([]);
    setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
    setSelectedOpeningId(null);
    setSelectedOpeningIds([]);
  };

  // Toggle a room in the multi-selection (used by Combine mode and Ctrl+click). null clears it.
  const toggleRoom = (id) => {
    if (id === null) { setSelectedRoomIds([]); return; }
    setSelectedRoomIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  // Combine: join the selected rooms (side by side, sharing walls) into one
  // room whose outline is theirs together, with the walls between them gone.
  // Works on any room shape. The joined room takes the first room's name and
  // settings; windows and doors on its outside walls move onto it, and doors
  // or openings on the walls that disappear go with them. One Undo step.
  const combineRooms = () => {
    const ids = Array.from(new Set([selectedRoomId, ...selectedRoomIds].filter(Boolean)));
    const selected = ids.map((id) => rooms.find((r) => r.id === id)).filter(Boolean);
    if (selected.length < 2) return;
    const outline = joinTouching(selected.map((r) => getOutlinePoints(r)));
    if (!outline || outline.length < 3) {
      toast({ title: 'Those rooms can\u2019t be combined', description: 'Pick rooms that sit side by side and share walls, with no gap, overlap or hole between them.' });
      return;
    }
    const cols = outline.map((q) => q.col), rws = outline.map((q) => q.row);
    const minCol = Math.min(...cols), minRow = Math.min(...rws);
    commit();
    const first = selected[0];
    const newRoom = {
      ...first,
      id: `room-${roomSeq++}`,
      col: minCol, row: minRow, w: Math.max(...cols) - minCol, h: Math.max(...rws) - minRow,
      polyPts: outline,
      parts: undefined,
      label: first.label || `Room ${rooms.length - selected.length + 1}`,
      floorId: first.floorId ?? activeFloorId,
    };
    const nextRooms = [...rooms.filter((r) => !ids.includes(r.id)), newRoom];
    setRooms(nextRooms);
    // Each old room's windows and doors find the joined room's wall that runs
    // through their spot; ones on a wall that's gone (between the rooms) go.
    const changed = selected.map((r) => ({ roomId: r.id, floorId: r.floorId, oldPts: roomWallPts(r) || getOutlinePoints(r) }));
    setOpenings((prev) => reanchorOpenings(prev, changed, nextRooms).filter((o) => !ids.includes(o.roomId)));
    setSelectedRoomId(newRoom.id);
    setSelectedRoomIds([]);
  };

  // Subtract: cut the other selected rooms out of the first one selected
  // (polygon difference, so it works off the grid squares too).
  const subtractRooms = () => {
    // The first room selected is cut; every other selected room is cut out of
    // it. All the rooms stay; the first just no longer covers the others.
    const order = Array.from(new Set([selectedRoomId, ...selectedRoomIds].filter(Boolean)));
    const [baseId, ...subIds] = order;
    if (!baseId || !subIds.length) return;
    const base = rooms.find((r) => r.id === baseId);
    const subs = rooms.filter((r) => subIds.includes(r.id) && r.floorId === base?.floorId);
    if (!base || !subs.length) return;
    const outline = (r) => (Array.isArray(r.polyPts) && r.polyPts.length >= 3 ? r.polyPts : getOutlinePoints(r));
    const pieces = subtractAll([outline(base)], subs.map(outline))
      .filter((q) => polygonArea(q) > 1e-3)
      .sort((x, y) => polygonArea(y) - polygonArea(x));
    if (!pieces.length) {
      toast({ title: 'Nothing left to keep', description: 'The other rooms cover the whole first room.' });
      return;
    }
    if (Math.abs(polygonArea(pieces[0]) - polygonArea(outline(base))) < 1e-3 && pieces.length === 1) {
      toast({ title: 'Nothing to subtract', description: 'The rooms don\'t overlap. Select the room to cut first, then Ctrl+click the room(s) to cut out of it.' });
      return;
    }
    commit();
    const asRoom = (pts, extra) => {
      const xs = pts.map((p) => p.col), ys = pts.map((p) => p.row);
      return {
        ...base, ...extra, polyPts: pts.map((p) => ({ col: p.col, row: p.row })), parts: undefined,
        col: Math.min(...xs), row: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys),
      };
    };
    // The largest piece keeps the room; any others (the cut split it) become
    // new rooms with the same settings.
    const extras = pieces.slice(1).map((pts, i) => asRoom(pts, { id: `room-${roomSeq++}`, label: `${base.label || 'Room'} (${i + 2})` }));
    const nextRooms = [...rooms.map((r) => (r.id === baseId ? asRoom(pieces[0]) : r)), ...extras];
    setRooms(nextRooms);
    // Its windows and doors stay where they really are (on its own walls, or
    // the cut-out room's where that room now has the wall).
    const oldPts = roomWallPts(base);
    if (oldPts) setOpenings((prev) => reanchorOpenings(prev, [{ roomId: baseId, oldPts }], nextRooms));
    setSelectedRoomId(baseId);
    setSelectedRoomIds([]);
  };

  // Floors: create a new floor, delete one (and its rooms), rename, toggle
  // visibility/expansion. Visibility and expansion are view settings, so they
  // are NOT committed to undo history; only structural adds/deletes are.
  const addFloor = () => {
    const id = `floor-${floorSeq++}`;
    const name = `FLOOR ${floors.length + 1}`;
    // Cycle the palette so each new floor gets its own distinct color.
    const color = FLOOR_COLOR_PALETTE[floors.length % FLOOR_COLOR_PALETTE.length];
    // Its own undo step, so an undo takes back just this floor (and never
    // leaves a floor's rooms behind after the floor is gone).
    commit();
    setFloors((prev) => [...prev, { id, name, expanded: true, visible: true, notationsVisible: true, color }]);
    setActiveFloorId(id);
  };
  // Delete a floor with everything on it (the last floor can't be deleted).
  const deleteFloor = (id) => {
    if (floors.length <= 1) return;
    commit();
    setFloors((prev) => prev.filter((f) => f.id !== id));
    setRooms((prev) => prev.filter((r) => r.floorId !== id));
    setDimensions((prev) => prev.filter((d) => d.floorId !== id));
    setAngleDimensions((prev) => prev.filter((a) => (a.roomId ? rooms.some((r) => r.id === a.roomId && r.floorId !== id) : a.floorId !== id)));
    setFloorBoundaries((prev) => { const n = { ...prev }; delete n[id]; return n; });
    delete underlayFiles.current[id];
    setFloorUnderlay(id, null);
    if (activeFloorId === id) {
      const remaining = floors.filter((f) => f.id !== id);
      if (remaining.length) setActiveFloorId(remaining[0].id);
    }
  };
  // Selecting a floor also makes it visible so all of its rooms show on the
  // canvas, and restores its notations so dimensions stay grabbable.
  const selectFloor = (id) => {
    setActiveFloorId(id);
    setFloors((prev) => prev.map((f) => (f.id === id ? { ...f, visible: true, notationsVisible: true } : f)));
  };
  // ── Plan underlay handlers (act on the active floor) ──
  const activeUnderlay = underlays[activeFloorId] || null;
  // A boundary side typed to its true length, with the plan rescaled to it:
  // the plan, and the whole outline with it, grow or shrink about the side's
  // first corner, so one known dimension fixes the plan's scale and the
  // outline together.
  const rescaleToBoundarySide = (pi, i, ft) => {
    const pts = floorBoundaries[activeFloorId]?.[pi];
    if (!pts || !(ft > 0)) return;
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const curFt = Math.hypot((b.col - a.col) * cellWidthFt, (b.row - a.row) * cellHeightFt);
    if (!(curFt > 0)) return;
    const k = ft / curFt;
    if (Math.abs(k - 1) < 1e-9) return;
    commit();
    const ax = a.col * cellWidthFt, ay = a.row * cellHeightFt;
    setFloorUnderlay(activeFloorId, (u) => (u ? { ...u, ftPerPx: u.ftPerPx * k, xFt: ax + (u.xFt - ax) * k, yFt: ay + (u.yFt - ay) * k, calibrated: true } : u));
    setFloorBoundaries((prev) => ({
      ...prev,
      [activeFloorId]: (prev[activeFloorId] || []).map((poly) => poly.map((q) => ({
        col: (ax + (q.col * cellWidthFt - ax) * k) / cellWidthFt,
        row: (ay + (q.row * cellHeightFt - ay) * k) / cellHeightFt,
      }))),
    }));
    toast({ title: 'Plan rescaled', description: `The plan and the outline are now ${Math.abs(k * 100 - 100).toFixed(2)}% ${k > 1 ? 'larger' : 'smaller'}, with that wall at ${fmtFeet(ft)}.` });
  };
  // Grow the canvas grid so a plan underlay fits, keeping cell size on screen.
  const growGridToFit = (u) => {
    const { cols, rows } = gridToFit(u, cellWidthFt, cellHeightFt);
    if (cols > gridCols) {
      const next = Math.min(cols, maxGridCells(cellWidthFt));
      setGridCols(next);
      // The canvas keeps its width on screen, so more columns would mean
      // smaller cells: zoom in to match, so the plan and grid stay the size
      // they were.
      setZoom((z) => +Math.min(8, z * (next / gridCols)).toFixed(2));
    }
    if (rows > gridRows) setGridRows(Math.min(rows, maxGridCells(cellHeightFt)));
  };
  // Zoom and scroll so the work fills the view, in the middle of it: this
  // floor's boundary and rooms, or the plan when nothing is drawn yet.
  const centerView = () => {
    const pts = [
      ...(floorBoundaries[activeFloorId] || []).flat(),
      ...rooms.filter((r) => r.floorId === activeFloorId).flatMap((r) => roomWallPts(r) || []),
    ];
    let box = null;
    if (pts.length) {
      const cs = pts.map((q) => q.col), rs = pts.map((q) => q.row);
      box = { c0: Math.min(...cs), c1: Math.max(...cs), r0: Math.min(...rs), r1: Math.max(...rs) };
    } else {
      const u = underlays[activeFloorId];
      if (u?.src) box = { c0: u.xFt / cellWidthFt, c1: (u.xFt + u.widthPx * u.ftPerPx) / cellWidthFt, r0: u.yFt / cellHeightFt, r1: (u.yFt + u.heightPx * u.ftPerPx * (u.yScale || 1)) / cellHeightFt };
    }
    const svg = document.querySelector('svg[data-cc-canvas]');
    const el = svg?.parentElement;
    if (!svg || !el) return;
    const visH = () => { const br = el.getBoundingClientRect(); return Math.min(br.bottom, window.innerHeight) - Math.max(br.top, 0); };
    // Zoom so the work fills the view (a small margin round it).
    let next = zoom;
    if (box) {
      const base = svg.getBoundingClientRect().width / zoom; // canvas width at 100%
      const bw = Math.max(1, box.c1 - box.c0), bh = Math.max(1, box.r1 - box.r0);
      const zw = (0.92 * el.clientWidth * gridCols) / (base * bw);
      const zh = (0.92 * visH() * gridCols) / (base * bh);
      next = +Math.max(0.25, Math.min(8, Math.min(zw, zh))).toFixed(2);
    }
    const fx = box ? (box.c0 + box.c1) / 2 / gridCols : 0.5, fy = box ? (box.r0 + box.r1) / 2 / gridRows : 0.5;
    const scrollToMiddle = () => {
      const sr = svg.getBoundingClientRect(), br = el.getBoundingClientRect();
      const visTop = Math.max(br.top, 0), visBottom = Math.min(br.bottom, window.innerHeight);
      el.scrollLeft += (sr.left + fx * sr.width) - (br.left + br.width / 2);
      el.scrollTop += (sr.top + fy * sr.height) - (visTop + visBottom) / 2;
    };
    if (next !== zoom) {
      setZoom(next);
      setTimeout(() => requestAnimationFrame(scrollToMiddle), 50);
    } else scrollToMiddle();
  };
  centerViewRef.current = centerView;
  // Put the plan in the middle of the canvas, the canvas big enough for it
  // (never under the 100 × 100 default), and the view on it. Only while the
  // floor has no rooms or boundary yet, so nothing drawn loses its place.
  const centerPlan = (u, floorId = activeFloorId) => {
    if (rooms.some((r) => r.floorId === floorId) || floorBoundaries[floorId]?.length) return null;
    const w = u.widthPx * u.ftPerPx, h = u.heightPx * u.ftPerPx * (u.yScale || 1);
    const cols = Math.min(maxGridCells(cellWidthFt), Math.max(DEFAULT_GRID, Math.ceil((w + 8) / cellWidthFt)));
    const rows = Math.min(maxGridCells(cellHeightFt), Math.max(DEFAULT_GRID, Math.ceil((h + 8) / cellHeightFt)));
    if (cols !== gridCols) {
      setGridCols(cols);
      // Same cell size on screen as before.
      setZoom((z) => +Math.max(0.25, Math.min(8, z * (cols / gridCols))).toFixed(2));
    }
    if (rows !== gridRows) setGridRows(rows);
    const placed = { ...u, xFt: (cols * cellWidthFt - w) / 2, yFt: (rows * cellHeightFt - h) / 2 };
    // Scroll the view to the middle of the plan once the canvas has resized.
    setTimeout(() => requestAnimationFrame(() => {
      const svg = document.querySelector('svg[data-cc-canvas]');
      const box = svg?.parentElement;
      if (!svg || !box) return;
      const sr = svg.getBoundingClientRect(), br = box.getBoundingClientRect();
      box.scrollLeft += (sr.left + sr.width / 2) - (br.left + br.width / 2);
      box.scrollTop += (sr.top + sr.height / 2) - (br.top + br.height / 2);
    }), 60);
    return placed;
  };
  // The job's PDF scale, kept with the drawing (and in its file): feet per
  // point of the sheet, from the first floor whose PDF scale was set (and
  // following that floor if its scale is set again), with where that page
  // sat. Every sheet brought in after takes it; a floor whose plan was since
  // removed still passes its scale on.
  const [pdfScale, setPdfScale] = useState(null);
  useEffect(() => {
    const pick = (fid) => { const u = underlays[fid]; return u?.calibrated && u.ptsPerPx && u.ftPerPx ? { fid, u } : null; };
    const got = pdfScale?.fid ? pick(pdfScale.fid) : (pdfScale ? null : (pick(activeFloorId) || floors.map((f) => pick(f.id)).find(Boolean)));
    if (!got) return;
    const next = { fid: got.fid, ftPerPt: got.u.ftPerPx / got.u.ptsPerPx, yScale: got.u.yScale || 1, name: got.u.name || '', xFt: got.u.xFt, yFt: got.u.yFt, floorName: floors.find((f) => f.id === got.fid)?.name || '' };
    setPdfScale((prev) => (prev && ['fid', 'ftPerPt', 'yScale', 'name', 'xFt', 'yFt', 'floorName'].every((k) => prev[k] === next[k]) ? prev : next));
  }, [underlays, activeFloorId, floors]); // eslint-disable-line react-hooks/exhaustive-deps
  // The scale to copy onto a new floor's PDF page: the job's PDF scale (the
  // first one set); failing that, another floor's PDF whose scale is set,
  // the same PDF first.
  const scaleRef = (floorId, name) => {
    if (pdfScale?.ftPerPt > 0 && pdfScale.fid !== floorId) {
      return { floorName: pdfScale.floorName || 'the other floor', u: { ftPerPx: pdfScale.ftPerPt, ptsPerPx: 1, yScale: pdfScale.yScale || 1, name: pdfScale.name, xFt: pdfScale.xFt, yFt: pdfScale.yFt } };
    }
    const set = floors.filter((f) => f.id !== floorId).map((f) => ({ floorName: f.name || 'the other floor', u: underlays[f.id] }))
      .filter(({ u }) => u?.calibrated && u.ptsPerPx && u.ftPerPx);
    return set.find(({ u }) => u.name === name) || set[0] || null;
  };
  // Load a plan image or PDF page as the active floor's underlay.
  // opts.floorId: load onto that floor (default the one being worked on);
  // opts.quiet: no messages and no Scale tool (pages loaded for other floors).
  const loadUnderlayFile = async (file, page = 1, opts = {}) => {
    const floorId = opts.floorId || activeFloorId;
    const quiet = !!opts.quiet;
    setUnderlayBusy(true);
    setUnderlayError(null);
    try {
      const r = await renderPlanFile(file, page);
      underlayFiles.current[floorId] = file;
      const prev = underlays[floorId];
      // (A plan already on this floor whose scale was never set doesn't
      // count: the scale set on another floor comes across instead.)
      const samePdf = prev && prev.name === file.name && prev.ptsPerPx && r.ptsPerPx && (prev.calibrated || !scaleRef(floorId, file.name));
      let u;
      if (samePdf) {
        // Another page of the same PDF: keep position and carry the scale
        // across (pages of one set are normally drawn at the same scale).
        u = { ...prev, ...r, ftPerPx: prev.ftPerPx * (r.ptsPerPx / prev.ptsPerPx) };
      } else if (r.ptsPerPx && scaleRef(floorId, file.name)) {
        // A PDF page on a new floor: the scale set on another floor's PDF
        // comes across (the same feet per point of the sheet), so the floors
        // match exactly. Another page of the same PDF also starts where that
        // floor's sits, which is usually close to lined up already.
        const ref = scaleRef(floorId, file.name);
        u = {
          ...r, name: file.name, opacity: 0.5, visible: true, calibrated: true,
          ...initialPlacement(r, gridCols * cellWidthFt),
          ftPerPx: ref.u.ftPerPx * (r.ptsPerPx / ref.u.ptsPerPx),
          yScale: ref.u.yScale || 1,
        };
        if (ref.u.name === file.name && Number.isFinite(ref.u.xFt) && Number.isFinite(ref.u.yFt)) { u.xFt = ref.u.xFt; u.yFt = ref.u.yFt; } else u = centerPlan(u, floorId) || u;
        growGridToFit(u);
        if (!quiet) toast({ title: 'Plan loaded at the same scale', description: `Scale copied from ${ref.floorName}. Next: line it up with Align (step 1), then set the outline.` });
      } else {
        u = {
          ...r, name: file.name, opacity: 0.5, visible: true, calibrated: false,
          ...initialPlacement(r, gridCols * cellWidthFt),
        };
        // Whole sheet on the canvas (fit its height too), centred.
        const fitH = (gridRows * cellHeightFt * 0.9) / Math.max(1, r.heightPx);
        if (u.heightPx * u.ftPerPx > gridRows * cellHeightFt * 0.9) u.ftPerPx = fitH;
        u = centerPlan(u, floorId) || u;
      }
      setFloorUnderlay(floorId, u);
      setPlanLog((prev) => ({ ...prev, [floorId]: { name: file.name, page: r.pageCount > 1 ? page : null } }));
      if (!u.calibrated && !quiet) {
        toast({
          title: 'Plan loaded',
          description: floors.length > 1 && r.ptsPerPx
            ? 'No other floor has a PDF scale to copy yet. Set the scale here once (click both ends of a known dimension); floors added after take it.'
            : 'Next: set the scale. Click both ends of a known dimension on the plan.',
        });
        calAxisRef.current = 'x';
        setMode('calibrate');
      }
    } catch (err) {
      setUnderlayError(err?.message || 'Could not load that file.');
    } finally {
      setUnderlayBusy(false);
    }
  };
  // Open the page picker for a PDF. Thumbnails stream in; a one-page PDF
  // skips the picker and loads straight away.
  const openPagePicker = async (file) => {
    const token = ++pickerToken.current;
    setUnderlayError(null);
    const cached = thumbCache.current.get(file);
    if (cached) { setPagePicker({ file, pages: cached.pages, pageCount: cached.pageCount, loading: false }); return; }
    setPagePicker({ file, pages: [], pageCount: 0, loading: true });
    try {
      const { pageCount, pages } = await listPdfPages(file, {
        isCancelled: () => pickerToken.current !== token,
        onPage: (entry, count) => {
          if (pickerToken.current !== token) return;
          setPagePicker((p) => (p ? { ...p, pageCount: count, pages: [...p.pages, entry] } : p));
        },
      });
      if (pickerToken.current !== token) { releaseThumbs(pages); return; }
      if (pageCount <= 1) { releaseThumbs(pages); closePagePicker(); loadUnderlayFile(file, 1); return; }
      thumbCache.current.set(file, { pages, pageCount });
      setPagePicker((p) => (p ? { ...p, loading: false } : p));
    } catch (err) {
      if (pickerToken.current !== token) return;
      closePagePicker();
      setUnderlayError(err?.message || 'Could not read that PDF.');
    }
  };
  // Close the PDF page picker (and ignore thumbnails still rendering).
  const closePagePicker = () => {
    pickerToken.current++;
    setPagePicker(null);
  };
  // A plan file was picked: PDFs ask which page, images load straight away.
  const onUnderlayFile = (file) => {
    if (isPdfFile(file)) openPagePicker(file); else loadUnderlayFile(file, 1);
  };
  // Page picked in the PDF page picker: load it.
  const choosePage = (page) => {
    const file = pagePicker?.file;
    closePagePicker();
    if (file) loadUnderlayFile(file, page);
  };
  // Pages picked for several floors at once ({ floorId: page }): each floor
  // gets its page; the floor being worked on (or the first picked) loads last
  // and opens for its scale. Set the scale on one and the others take it.
  const choosePagesForFloors = async (map) => {
    const file = pagePicker?.file;
    closePagePicker();
    if (!file) return;
    const picked = floors.filter((f) => map[f.id]);
    if (!picked.length) return;
    const main = picked.find((f) => f.id === activeFloorId) || picked[0];
    if (main.id !== activeFloorId) setActiveFloorId(main.id);
    for (const f of picked) if (f.id !== main.id) await loadUnderlayFile(file, map[f.id], { floorId: f.id, quiet: true });
    await loadUnderlayFile(file, map[main.id], { floorId: main.id });
    if (picked.length > 1) {
      toast({ title: `Pages loaded on ${picked.length} floors`, description: `Set the scale on ${main.name || 'this floor'}; the other floors' sheets take it. Then line each floor up with Align.` });
    }
  };
  // Reopen the page picker for the active floor's PDF.
  const changeUnderlayPage = () => {
    const file = underlayFiles.current[activeFloorId];
    if (file) openPagePicker(file);
  };
  // Set Scale: the two points were picked; ask for the real distance between them.
  const onCalibratePoints = (a, b) => {
    if (!activeUnderlay) { setMode('select'); return; }
    const axis = calAxisRef.current;
    if (axis === 'y' && Math.abs(b.y - a.y) < Math.abs(b.x - a.x) * 2) {
      toast({ title: 'Measure an up-and-down dimension', description: 'For the up-and-down scale, click both ends of a long vertical dimension on the sheet.' });
      return;
    }
    setCalPending({ a, b, axis, measuredFt: axis === 'y' ? Math.abs(b.y - a.y) : Math.hypot(b.x - a.x, b.y - a.y) });
  };
  // Scale the plan so the measured line equals the distance entered, re-centre
  // it, and move on to the Boundary tools.
  const applyCalibration = (realFt) => {
    const { a, b, axis } = calPending;
    if (axis === 'y') {
      // Only the up-and-down stretch changes, about the first point clicked.
      const u0 = activeUnderlay;
      const ys0 = u0.yScale || 1, dy = Math.abs(b.y - a.y);
      const ys = ys0 * (realFt / dy);
      if (!(dy > 0) || !(ys > 0.8 && ys < 1.25)) {
        toast({ title: 'That\u2019s more than a small stretch', description: 'The up-and-down scale fixes a sheet that\u2019s a percent or two off. Check the dimension and its length, or set the scale again first.' });
        setCalPending(null); setMode('select');
        return;
      }
      setFloorUnderlay(activeFloorId, { ...u0, yScale: ys, yFt: a.y - (a.y - u0.yFt) * (ys / ys0) });
      setCalPending(null); setMode('select');
      toast({ title: 'Up-and-down scale set', description: `This sheet is now stretched ${((ys - 1) * 100).toFixed(2)}% up and down against across.` });
      return;
    }
    let u = calibrateUnderlay(activeUnderlay, a, b, realFt);
    const centred = centerPlan(u);
    if (centred) u = centred;
    setFloorUnderlay(activeFloorId, u);
    if (!centred) growGridToFit(u);
    setCalPending(null);
    setMode('select');
    nextAfterScale(shareScale(u));
  };
  // The scale just set on this floor's PDF sheet goes to the other floors'
  // PDF sheets whose scale isn't set yet (the same feet per point of the
  // sheet, and the same up-and-down stretch). Sheets of the same PDF also
  // start where this one sits, ready for Align.
  const shareScale = (src) => {
    if (!src?.ptsPerPx || !src.ftPerPx) return 0;
    const ftPerPt = src.ftPerPx / src.ptsPerPx;
    const next = {};
    for (const [fid, u] of Object.entries(underlays)) {
      if (fid === activeFloorId || !u?.src || !u.ptsPerPx || u.calibrated) continue;
      next[fid] = {
        ...u, ftPerPx: ftPerPt * u.ptsPerPx, yScale: src.yScale || 1, calibrated: true,
        ...(u.name === src.name ? { xFt: src.xFt, yFt: src.yFt } : {}),
      };
    }
    const ids = Object.keys(next);
    if (!ids.length) return 0;
    setUnderlays((prev) => {
      const n = { ...prev };
      for (const fid of ids) if (n[fid] && !n[fid].calibrated) n[fid] = { ...next[fid], src: n[fid].src };
      return n;
    });
    ids.forEach((fid) => growGridToFit(next[fid]));
    return ids.length;
  };
  // Scale set: stay in Plan (Up & down and Align are there too); Next goes
  // on to the outline.
  const nextAfterScale = (shared = 0) => {
    toast({
      title: 'Scale set',
      description: shared
        ? `Also set on ${shared === 1 ? '1 other floor\u2019s sheet' : `${shared} other floors\u2019 sheets`}. Line each floor up with Align, then Next: Outline.`
        : 'Line the sheet up with Align if needed, then Next: Outline.',
    });
  };
  // Scale the plan from a paper scale (e.g. 1/4" = 1') instead of a measured line.
  const applyUnderlayPaperScale = (sc) => {
    if (!activeUnderlay) return;
    let u = applyPaperScale(activeUnderlay, sc.inches, sc.feet);
    const centred = centerPlan(u);
    if (centred) u = centred;
    setFloorUnderlay(activeFloorId, u);
    if (!centred) growGridToFit(u);
    nextAfterScale(shareScale(u));
  };
  // Move the active floor's plan to a new position (feet).
  const moveUnderlay = (xFt, yFt) => {
    setFloorUnderlay(activeFloorId, (u) => (u ? { ...u, xFt, yFt } : u));
    // (The canvas grows to take in the whole plan.)
    const cur = underlays[activeFloorId];
    if (cur) growGridToFit({ ...cur, xFt, yFt });
  };
  // Align plan to floor below (points in feet). The first pair moves the plan
  // so `from` lands on `to`; the optional second pair scales it about the
  // first point so `from2` lands on `to2`, then ends the tool.
  const [alignStep, setAlignStep] = useState(null);
  // Change the grid cell size and snap. Rooms, boundaries and dimensions are
  // stored in grid cells, so they are rescaled to keep their real size, and
  // the canvas keeps its real extent; the squares just get finer or coarser. Undo history is cleared, since its snapshots are in
  // the old cells.
  const applyGridSize = ({ widthFt, heightFt, snapWidthFt: sw, snapHeightFt: sh, snapOn }) => {
    const kx = cellWidthFt / widthFt, ky = cellHeightFt / heightFt;
    if (Number.isFinite(kx) && Number.isFinite(ky) && (kx !== 1 || ky !== 1)) {
      const sp = (q) => ({ ...q, col: q.col * kx, row: q.row * ky });
      const sr = (r) => ({ ...r, col: r.col * kx, row: r.row * ky, w: r.w * kx, h: r.h * ky });
      setRooms((prev) => prev.map((r) => ({
        ...sr(r),
        ...(Array.isArray(r.polyPts) ? { polyPts: r.polyPts.map(sp) } : {}),
        ...(Array.isArray(r.parts) ? { parts: r.parts.map(sr) } : {}),
      })));
      setFloorBoundaries((prev) => Object.fromEntries(Object.entries(prev || {})
        .map(([fid, polys]) => [fid, (polys || []).map((poly) => poly.map(sp))])));
      setDimensions((prev) => prev.map((d) => ({ ...d, x1: d.x1 * kx, y1: d.y1 * ky, x2: d.x2 * kx, y2: d.y2 * ky })));
      setGridCols((c) => Math.min(1000, Math.ceil(c * kx)));
      setGridRows((r) => Math.min(1000, Math.ceil(r * ky)));
      setHistory({ past: [], future: [] });
    }
    setCellWidthFt(widthFt);
    setCellHeightFt(heightFt);
    setSnapWidthFt(sw);
    setSnapHeightFt(sh);
    setSnapToGrid(snapOn);
  };
  // Line a plan up with the floor below: one pair of points moves it;
  // two pairs also turn and scale it about the anchor.
  // Room tool: a typed size (text, feet or feet-inches) for click-to-place.
  const [roomSize, setRoomSize] = useState({ w: '', h: '' });
  const roomSizeFt = { w: parseFtIn(roomSize.w), h: parseFtIn(roomSize.h) };
  const roomSizeValid = roomSizeFt.w > 0 && roomSizeFt.h > 0;
  const placeRoomSize = mode === 'draw' && drawTarget === 'room' && roomSizeValid
    ? { w: roomSizeFt.w / cellWidthFt, h: roomSizeFt.h / cellHeightFt } : null;
  const alignUnderlay = ({ from, to, anchor, from2, to2 }) => {
    // The canvas grows to take in the whole plan where it lands.
    const cur = underlays[activeFloorId];
    if (from && to) {
      setFloorUnderlay(activeFloorId, (u) => (u ? { ...u, xFt: u.xFt + (to.x - from.x), yFt: u.yFt + (to.y - from.y) } : u));
      if (cur) growGridToFit({ ...cur, xFt: cur.xFt + (to.x - from.x), yFt: cur.yFt + (to.y - from.y) });
      setMode('select');
      toast({ title: 'Plan lined up', description: cur?.calibrated ? 'Moved into place; its scale is unchanged.' : 'Moved into place. Its scale isn\u2019t set yet: set it with Scale (step 1).' });
      return;
    }
    if (!anchor || !from2 || !to2) return;
    const d1 = Math.hypot(from2.x - anchor.x, from2.y - anchor.y);
    const d2 = Math.hypot(to2.x - anchor.x, to2.y - anchor.y);
    if (d1 < 1 || d2 < 1) { setMode('select'); return; }
    const k = d2 / d1;
    // Matched to the floor below, the plan's scale counts as set (and is
    // kept for floors added after).
    if (Math.abs(k - 1) < 0.002) {
      setFloorUnderlay(activeFloorId, (u) => (u ? { ...u, calibrated: true } : u));
      toast({ title: 'Plans line up', description: 'The two floors are already at the same scale.' });
    } else {
      setFloorUnderlay(activeFloorId, (u) => (u ? {
        ...u, ftPerPx: u.ftPerPx * k, calibrated: true,
        xFt: anchor.x - (anchor.x - u.xFt) * k, yFt: anchor.y - (anchor.y - u.yFt) * k,
      } : u));
      if (cur) growGridToFit({ ...cur, ftPerPx: cur.ftPerPx * k, xFt: anchor.x - (anchor.x - cur.xFt) * k, yFt: anchor.y - (anchor.y - cur.yFt) * k });
      toast({ title: 'Plan scale corrected', description: `This floor's plan was ${Math.abs((k - 1) * 100).toFixed(1)}% ${k > 1 ? 'small' : 'large'} against the floor below; it now matches.` });
    }
    setMode('select');
  };
  // The floor directly below the active one (floors run bottom → top).
  const activeFloorIdx = floors.findIndex((f) => f.id === activeFloorId);
  // (The lowest floor, a basement, lines up with the floor above it.)
  const floorBelow = activeFloorIdx > 0 ? floors[activeFloorIdx - 1] : activeFloorIdx === 0 && floors.length > 1 ? floors[1] : null;
  // Remove the active floor's plan underlay.
  // Undo brings it back: the picture is kept, not released, and the undo
  // step carries it.
  const removeUnderlay = () => {
    const fid = activeFloorId;
    const u = underlays[fid];
    if (!u) return;
    const file = underlayFiles.current[fid];
    setHistory((h) => ({
      past: [...h.past, { rooms, dimensions, angleDimensions, floors, openings, floorBoundaries, underlayBack: { floorId: fid, u, file } }].slice(-50),
      future: [],
    }));
    delete underlayFiles.current[fid];
    setUnderlays((prev) => { const n = { ...prev }; delete n[fid]; return n; });
    if (mode === 'calibrate' || mode === 'underlay-move') setMode('select');
  };
  // Put a removed plan back (undo), or take it away again (redo).
  const restoreUnderlay = ({ floorId, u, file }) => {
    if (file) underlayFiles.current[floorId] = file;
    setUnderlays((prev) => ({ ...prev, [floorId]: u }));
  };
  // Redo of a plan removal: take the plan off that floor again.
  const dropUnderlayAgain = ({ floorId }) => {
    delete underlayFiles.current[floorId];
    setUnderlays((prev) => { const n = { ...prev }; delete n[floorId]; return n; });
  };

  // Rename a floor.
  const renameFloor = (id, name) => setFloors((prev) => prev.map((f) => (f.id === id ? { ...f, name } : f)));
  // Set a floor's color (used by the Floor Manager swatch) so each floor's
  // rooms render in a distinct color on the canvas.
  const setFloorColor = (id, color) => setFloors((prev) => prev.map((f) => (f.id === id ? { ...f, color } : f)));
  // Turning a floor off also hides its notations, so the NOTATIONS checkbox
  // follows the floor visibility. Turning it back on restores the notations
  // so dimensions on that floor can be grabbed and moved again.
  const toggleFloorVisible = (id) => setFloors((prev) => prev.map((f) => {
    if (f.id !== id) return f;
    const next = !f.visible;
    return { ...f, visible: next, notationsVisible: next ? true : false };
  }));
  // Show or hide a floor's dimensions and notes.
  const toggleFloorNotations = (id) => setFloors((prev) => prev.map((f) => (f.id === id ? { ...f, notationsVisible: !f.notationsVisible } : f)));
  // Expand or collapse a floor in the Floor Manager.
  const toggleFloorExpanded = (id) => setFloors((prev) => prev.map((f) => (f.id === id ? { ...f, expanded: !f.expanded } : f)));
  // Toggle a single room's visibility on the canvas (Layer Manager checkbox),
  // without affecting the rest of its floor's rooms.
  const toggleRoomVisible = (id) => setRooms((prev) => prev.map((r) => (r.id === id ? { ...r, visible: r.visible === false ? true : false } : r)));
  // Toggle a single room's lock so it can't be dragged or reshaped. A floor-
  // level lock overrides this, but per-room locks persist independently.
  // Toggle a floor's lock; locking a floor pins every room on it at once.
  // Tick or untick a room (or a whole floor) as conditioned space.
  const toggleRoomConditioned = (id) => { commit(); setRooms((prev) => prev.map((r) => (r.id === id ? { ...r, unconditioned: !r.unconditioned } : r))); };
  const toggleFloorConditioned = (id) => { commit(); setFloors((prev) => prev.map((f) => (f.id === id ? { ...f, unconditioned: !f.unconditioned } : f))); };
  const toggleFloorLocked = (id) => setFloors((prev) => prev.map((f) => (f.id === id ? { ...f, locked: !f.locked } : f)));
  // Floors dragged into a new order in the Floor Manager.
  const reorderFloors = (next) => setFloors(next);

  // The plan's place on each floor and the grid size (what Auto Boundary's fit changes).
  const viewNow = () => ({
    cols: gridCols, rows: gridRows,
    plans: Object.fromEntries(Object.entries(underlays).filter(([, u]) => u).map(([fid, u]) => [fid, { xFt: u.xFt, yFt: u.yFt }])),
  });
  // Put back a saved viewNow(): grid size and each plan's place, then re-center.
  const restoreView = (v) => {
    if (!v) return;
    setGridCols(v.cols);
    setGridRows(v.rows);
    setUnderlays((prev) => Object.fromEntries(Object.entries(prev).map(([fid, u]) => [fid, u && v.plans?.[fid] ? { ...u, ...v.plans[fid] } : u])));
    setPendingCenter(true);
  };
  const viewRef = useRef(viewNow);
  viewRef.current = viewNow;

  // Undo: restore the last snapshot and push the current state onto redo.
  const undo = useCallback(() => {
    setHistory((h) => {
      if (!h.past.length) return h;
      const past = [...h.past];
      const prev = past.pop();
      setRooms(prev.rooms);
      setDimensions(prev.dimensions || []);
      setAngleDimensions(prev.angleDimensions || []);
      if (prev.floors) setFloors(prev.floors);
      keepActiveFloorIn(prev.floors);
      setOpenings(prev.openings || []);
      setFloorBoundaries(prev.floorBoundaries || {});
      setSubtractPrompt(null);
      setSelectedLeftover(null);
      setSelectedRoomId(null);
      setSelectedDimensionId(null);
      setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
      setSelectedOpeningId(null); setSelectedOpeningIds([]);
      if (prev.underlayBack) restoreUnderlay(prev.underlayBack);
      // Auto Boundary: the plan, grid and tool go back too, ready to try again.
      const view = prev.view ? viewRef.current() : null;
      restoreView(prev.view);
      if (prev.tool) { setToolCategory(prev.tool.category); setDrawTarget(prev.tool.target); setMode(prev.tool.mode); }
      return { past, future: [{ rooms, dimensions, angleDimensions, floors, openings, floorBoundaries, ...(prev.underlayBack ? { underlayGone: prev.underlayBack } : {}), ...(view ? { view } : {}) }, ...h.future].slice(0, 50) };
    });
  }, [rooms, dimensions, angleDimensions, floors, openings, floorBoundaries]);

  // After an undo/redo the floor being drawn on must still exist; if it was
  // taken away, switch to the top floor that's left.
  const keepActiveFloorIn = (list) => {
    if (!Array.isArray(list) || !list.length) return;
    setActiveFloorId((cur) => (list.some((f) => f.id === cur) ? cur : list[list.length - 1].id));
  };

  // Redo: re-apply the next snapshot and push the current state onto undo.
  const redo = useCallback(() => {
    setHistory((h) => {
      if (!h.future.length) return h;
      const future = [...h.future];
      const next = future.shift();
      setRooms(next.rooms);
      setDimensions(next.dimensions || []);
      setAngleDimensions(next.angleDimensions || []);
      if (next.floors) setFloors(next.floors);
      keepActiveFloorIn(next.floors);
      setOpenings(next.openings || []);
      setFloorBoundaries(next.floorBoundaries || {});
      setSelectedLeftover(null);
      setSelectedRoomId(null);
      setSelectedDimensionId(null);
      setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
      setSelectedOpeningId(null); setSelectedOpeningIds([]);
      if (next.underlayGone) dropUnderlayAgain(next.underlayGone);
      const view = next.view ? viewRef.current() : null;
      restoreView(next.view);
      return { past: [...h.past, { rooms, dimensions, angleDimensions, floors, openings, floorBoundaries, ...(next.underlayGone ? { underlayBack: next.underlayGone } : {}), ...(view ? { view, tool: { category: 'boundary', target: 'auto-boundary', mode: 'draw' } } : {}) }].slice(-50), future };
    });
  }, [rooms, dimensions, angleDimensions, floors, openings, floorBoundaries]);

  // Clear the canvas: everything drawn goes (rooms, openings, dimensions) on
  // every floor. Floors and their plan images, project details and grid stay. Undo brings the drawing back.
  const clearAll = () => {
    commit();
    setRooms([]);
    setDimensions([]);
    setPlanLog({});
    jobTimeRef.current = { activeMs: 0 };
    jobStartedRef.current = false;
    setAngleDimensions([]);
    setOpenings([]);
    setFloorBoundaries({});
    setSelectedLeftover(null);
    setSelectedRoomId(null);
    setSelectedDimensionId(null);
    setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
    setSelectedOpeningId(null); setSelectedOpeningIds([]);
    setSelectedRoomIds([]);
    setSelectedDimensionIds([]);
    setOpeningEdit(null);
    setOpeningContextMenu(null);
    // A new project starts on Draw ▸ Room.
    setFileSeq((n) => n + 1);
    setActiveOpening(null);
    setDrawTarget('room');
    setToolCategory('draw');
    setMode('select');
  };

  // ── Drawing file: save / open / new, plus crash recovery ──────────────────
  // Everything that makes up the drawing goes into one snapshot. Selections,
  // menus, zoom and undo history are working state and are not saved.
  const [projectInfo, setProjectInfo] = useState(projectFields());
  // Which top-bar category's tools show in the tool card.
  const [toolCategory, setToolCategory] = useState('draw');
  // Picking a tool category from the toolbar or the Tools menu. Boundary opens
  // with Boundary Box already selected, so you can drag straight away.
  const chooseCategory = (pick) => {
    // (Edit's tools are in Rooms now.)
    const id = pick === 'edit' ? 'draw' : pick;
    setToolCategory(id);
    if (id === 'boundary') {
      setActiveOpening(null);
      // With a plan loaded, Auto Boundary first; otherwise Boundary Box.
      setDrawTarget(underlays[activeFloorId]?.src ? 'auto-boundary' : 'boundary');
      setMode('draw');
    }
    // Draw: ready to draw a room straight away.
    if (id === 'draw') {
      // Draw opens on Auto Room when there's a plan to read.
      setActiveOpening(null);
      const hasPlan = !!underlays[activeFloorId]?.src;
      setDrawTarget(hasPlan ? 'auto' : 'room');
      setMode(hasPlan ? 'draw' : 'select');
    }
    // Windows & Doors: Auto Openings on, so a click on the plan adds one.
    if (id === 'openings') {
      setActiveOpening(null);
      const ready = !!underlays[activeFloorId]?.src && rooms.some((r) => r.floorId === activeFloorId && !r.guide);
      setDrawTarget(ready ? 'auto-openings' : 'room');
      setMode(ready ? 'draw' : 'select');
    }
    // Export (and anything else): Select.
    if (id === 'export' || id === 'insulation' || id === 'ducts') {
      setActiveOpening(null);
      setMode('select');
    }
  };
  const [fileName, setFileName] = useState(null);
  const fileHandleRef = useRef(null);
  const [dirty, setDirty] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  // The last few drawing files saved or opened here, for the start screen.
  const [recentFiles, setRecentFiles] = useState([]);
  // The start screen shows until the user opens a file, starts a new project
  // or reopens a drawing left in this browser.
  const [startScreen, setStartScreen] = useState(true);
  // This drawing's id: keys its recovery copy and is saved in the file.
  const docIdRef = useRef(newDocId());
  const exitingRef = useRef(false);
  const recoveryChecked = useRef(false);
  const suppressDirty = useRef(false);

  // Everything a saved drawing holds (also used for the recovery copy).
  const buildSnapshot = useCallback(() => ({
    drawing: {
      project: projectInfo,
      docId: docIdRef.current,
      rooms, openings, dimensions, angleDimensions, floors, activeFloorId, floorBoundaries, planLog, pdfScale,
      jobTime: { ...jobTimeRef.current },
      grid: { cellWidthFt, cellHeightFt, snapWidthFt, snapHeightFt, gridCols, gridRows, snapToGrid, gridOn },
    },
    underlays,
  }), [projectInfo, rooms, openings, dimensions, angleDimensions, floors, activeFloorId, floorBoundaries, planLog, pdfScale,
    cellWidthFt, cellHeightFt, snapWidthFt, snapHeightFt, gridCols, gridRows, snapToGrid, gridOn, underlays]);

  useEffect(() => { if (rooms.length || Object.keys(underlays).length) jobStartedRef.current = true; }, [rooms.length, underlays]);
  useEffect(() => {
    const mark = () => { lastInputRef.current = Date.now(); };
    window.addEventListener('pointerdown', mark, true);
    window.addEventListener('keydown', mark, true);
    window.addEventListener('wheel', mark, { capture: true, passive: true });
    let last = Date.now();
    const iv = setInterval(() => {
      const now = Date.now();
      const dt = Math.min(now - last, 15000);
      last = now;
      if (jobStartedRef.current && document.visibilityState === 'visible' && now - lastInputRef.current < 120000) {
        jobTimeRef.current = { ...jobTimeRef.current, activeMs: (jobTimeRef.current.activeMs || 0) + dt };
      }
    }, 5000);
    return () => {
      clearInterval(iv);
      window.removeEventListener('pointerdown', mark, true);
      window.removeEventListener('keydown', mark, true);
      window.removeEventListener('wheel', mark, { capture: true });
    };
  }, []);

  // Any change to the drawing marks it unsaved and refreshes the recovery copy
  // a moment later. Loading or starting a drawing suppresses the first pass.
  useEffect(() => {
    if (!recoveryChecked.current) return undefined;
    if (suppressDirty.current) { suppressDirty.current = false; return undefined; }
    setDirty(true);
    const t = setTimeout(() => {
      saveRecovery(buildSnapshot(), { docId: docIdRef.current, fileName, handle: fileHandleRef.current, unsaved: true });
    }, 1500);
    return () => clearTimeout(t);
  }, [buildSnapshot]); // eslint-disable-line react-hooks/exhaustive-deps

  // On first load: the recent files for the start screen. (The recovery copy
  // of the working drawing is still kept as it changes.)
  useEffect(() => {
    let alive = true;
    recoveryChecked.current = true;
    listRecentFiles().then((list) => { if (alive) setRecentFiles(list.slice(0, 5)); });
    return () => { alive = false; };
  }, []);

  // Warn before leaving with unsaved changes (the recovery copy also exists).
  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (e) => { if (exitingRef.current) return; e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // Highest number used in ids like 'room-12', so new ids don't collide.
  const maxSeq = (ids, prefix) => ids.reduce((m, id) => {
    const n = String(id || '').startsWith(prefix) ? Number.parseInt(String(id).slice(prefix.length), 10) : Number.NaN;
    return Number.isFinite(n) ? Math.max(m, n) : m;
  }, 0);

  // Load a saved drawing (or a blank one) into the page.
  const applySnapshot = (d, loadedUnderlays) => {
    suppressDirty.current = true;
    docIdRef.current = d.docId || newDocId();
    const g = d.grid || {};
    const fl = Array.isArray(d.floors) && d.floors.length ? d.floors : [{ id: 'floor-1', name: 'FIRST FLOOR', expanded: true, visible: true, notationsVisible: true, color: FLOOR_COLOR_PALETTE[0] }];
    // Keep new ids clear of the ones in the file.
    roomSeq = maxSeq((d.rooms || []).map((r) => r.id), 'room-') + 1;
    floorSeq = maxSeq(fl.map((f) => f.id), 'floor-') + 1;
    dimSeq = Math.max(
      maxSeq((d.openings || []).map((o) => o.id), 'op-'),
      maxSeq((d.dimensions || []).map((o) => o.id), 'dim-'),
      maxSeq((d.angleDimensions || []).map((o) => o.id), 'ang-'),
    ) + 1;
    setProjectInfo(projectFields(d.project));
    // Drawings made by older versions (or by the load program this app grew
    // out of) can carry equipment and heat-loss settings on their rooms;
    // only the plan itself is kept.
    setRooms((d.rooms || []).map((room) => {
      const r = Object.fromEntries(Object.entries(room).filter(([k]) => !OLD_ROOM_FIELDS.has(k)));
      return Array.isArray(r.parts) ? { ...r, parts: r.parts.map((pt) => Object.fromEntries(Object.entries(pt).filter(([k]) => !OLD_ROOM_FIELDS.has(k)))) } : r;
    }));
    // Older files carry window and door heat-loss values: dropped here.
    setOpenings((d.openings || []).map(({ uFactor, shgc, ...o }) => o));
    setDimensions(d.dimensions || []);
    setPlanLog(d.planLog || {});
    jobTimeRef.current = { activeMs: Number(d.jobTime?.activeMs) || 0 };
    setAngleDimensions(d.angleDimensions || []);
    // Old files kept heat-loss room defaults on each floor: not used here.
    setFloors(fl.map(({ defaults, ...f }) => f));
    setFloorBoundaries(d.floorBoundaries && typeof d.floorBoundaries === 'object' ? d.floorBoundaries : {});
    setSelectedLeftover(null);
    setActiveFloorId(fl.some((f) => f.id === d.activeFloorId) ? d.activeFloorId : fl[0].id);
    // A drawing saved before the grid size was kept in the file was drawn on
    // 1 ft cells (the old starting size).
    setCellWidthFt(g.cellWidthFt || 1);
    setCellHeightFt(g.cellHeightFt || 1);
    setSnapWidthFt(g.snapWidthFt || g.cellWidthFt || 1);
    setSnapHeightFt(g.snapHeightFt || g.cellHeightFt || 1);
    if (g.gridCols) setGridCols(g.gridCols);
    if (g.gridRows) setGridRows(g.gridRows);
    if (typeof g.snapToGrid === 'boolean') setSnapToGrid(g.snapToGrid);
    if (typeof g.gridOn === 'boolean') setGridOn(g.gridOn);
    // The job's PDF scale (see pdfScale).
    const ps = d?.pdfScale;
    setPdfScale(ps && Number(ps.ftPerPt) > 0 && Number(ps.ftPerPt) < 1e3
      ? { fid: typeof ps.fid === 'string' ? ps.fid.slice(0, 100) : null, ftPerPt: Number(ps.ftPerPt), yScale: Number(ps.yScale) > 0.8 && Number(ps.yScale) < 1.25 ? Number(ps.yScale) : 1, name: String(ps.name || '').slice(0, 300), xFt: Number(ps.xFt), yFt: Number(ps.yFt), floorName: String(ps.floorName || '').slice(0, 100) }
      : null);
    // Underlays: release the old images, rebuild from the saved image data.
    Object.values(underlaysRef.current).forEach(releaseUnderlay);
    underlayFiles.current = {};
    const next = {};
    Object.entries(loadedUnderlays || {}).forEach(([floorId, u]) => {
      if (u?.blob) next[floorId] = { ...u, src: URL.createObjectURL(u.blob) };
    });
    setUnderlays(next);
    // Fresh working state.
    setHistory({ past: [], future: [] });
    setSelectedRoomId(null); setSelectedRoomIds([]); setSelectedDimensionId(null); setSelectedDimensionIds([]);
    setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]); setSelectedOpeningId(null); setSelectedOpeningIds([]);
    setOpeningEdit(null); setOpeningContextMenu(null); setCalPending(null);
    // Opened on Draw ▸ Room, the program's starting tool.
    setFileSeq((n) => n + 1);
    setActiveOpening(null);
    setDrawTarget('room');
    setToolCategory('draw');
    setMode('select');
    setDirty(false);
  };

  // Ask before throwing away unsaved changes.
  const confirmDiscard = () => !dirty || window.confirm('This drawing has unsaved changes. Discard them?');

  // A blank drawing, keeping the grid and snap settings.
  const resetDrawing = () => {
    applySnapshot({ grid: { cellWidthFt, cellHeightFt, snapWidthFt, snapHeightFt, gridCols: Math.max(DEFAULT_GRID, Math.ceil(DEFAULT_CANVAS_FT / cellWidthFt)), gridRows: Math.max(DEFAULT_GRID, Math.ceil(DEFAULT_CANVAS_FT / cellHeightFt)), snapToGrid, gridOn } }, {});
    setZoom(1);
    fileHandleRef.current = null;
    setFileName(null);
    recoveryChecked.current = true;
  };
  // File > New drawing: the New project form (the current drawing stays until
  // it's filled in and created).
  const newDrawing = () => {
    if (!confirmDiscard()) return;
    startFromPdf();
  };
  // A blank job with one floor, then the plan picker: import a PDF and go.
  const pdfInputRef = useRef(null);
  const startFromPdf = () => {
    createProject({ floorRows: [{ name: 'FIRST FLOOR', main: true }] });
    setToolCategory('plan');
    setTimeout(() => pdfInputRef.current?.click(), 0);
  };
  // The PDF picked from the start screen: name the job after it and load it.
  const onStartPdf = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    // The job takes the PDF's name (and so does the DXF).
    setProjectInfo((p) => ({ ...p, name: file.name.replace(/\.[^.]+$/, '') }));
    onUnderlayFile(file);
  };
  // File > Close: back to the start screen with a blank drawing.
  const closeDrawing = () => {
    if (!confirmDiscard()) return;
    clearRecovery(docIdRef.current);
    resetDrawing();
    setStartScreen(true);
  };
  // A blank drawing with the job's details and its floors.
  const createProject = (v) => {
    if (!startScreen) clearRecovery(docIdRef.current);
    resetDrawing();
    setProjectInfo(projectFields(v));
    // The floors, bottom to top.
    if (Array.isArray(v.floorRows) && v.floorRows.length) {
      const made = v.floorRows.map((r, i) => ({
        id: `floor-${floorSeq++}`, name: (r.name || '').trim() || `FLOOR ${i + 1}`, expanded: true, visible: true, notationsVisible: true,
        color: FLOOR_COLOR_PALETTE[i % FLOOR_COLOR_PALETTE.length],
      }));
      setFloors(made);
      const main = v.floorRows.findIndex((r) => r.main);
      setActiveFloorId(made[main >= 0 ? main : 0].id);
    }
    setStartScreen(false);
  };
  // The start screen's Cancel: close it and stay on the empty canvas (no
  // project yet; File > New drawing or Open when ready).
  const cancelStartScreen = () => {
    setStartScreen(false);
    recoveryChecked.current = true;
  };

  // Save (or Save As) the drawing to a .ccdraw file on disk.
  const saveDrawing = async (saveAs = false) => {
    if (fileBusy) return;
    setFileBusy(true);
    try {
      const text = await serializeDrawing(buildSnapshot());
      const suggested = fileName || suggestDrawingFileName(projectInfo.name || projectInfo.customer || 'drawing');
      let handle = saveAs ? null : fileHandleRef.current;
      if (!handle) {
        try {
          handle = await pickDrawingSaveHandle(suggested);
        } catch (err) {
          if (err?.name === 'AbortError') return; // cancelled
          throw err;
        }
      }
      if (handle) {
        await writeDrawingToHandle(handle, text);
        fileHandleRef.current = handle;
        setFileName(handle.name);
      } else {
        downloadDrawing(text, suggested);
        setFileName(suggested);
        toast({ title: 'Drawing downloaded', description: `${suggested} — check your Downloads folder. This browser can't save back to the same file, so each save downloads a new copy.` });
      }
      setDirty(false);
      noteRecentFile({ fileName: handle ? handle.name : suggested, projectName: projectInfo.name || '', handle })
        .then(() => listRecentFiles()).then((l) => setRecentFiles(l.slice(0, 5)));
      // The recovery copy now matches the saved file.
      saveRecovery(buildSnapshot(), { docId: docIdRef.current, fileName: handle ? handle.name : suggested, handle, unsaved: false });
    } catch (err) {
      toast({ title: 'Could not save the drawing', description: err?.message || 'Unknown error', variant: 'destructive' });
    } finally {
      setFileBusy(false);
    }
  };

  // File > Open: load a .ccdraw file.
  const openDrawing = async () => {
    if (!confirmDiscard()) return;
    try {
      const picked = await pickDrawingToOpen();
      if (!picked) return;
      setFileBusy(true);
      const { drawing, underlays: ul } = await parseDrawing(await readDrawingText(picked.file));
      applySnapshot(drawing, ul);
      setFitRequest((n) => n + 1);
      fileHandleRef.current = picked.handle;
      setFileName(picked.file.name);
      setStartScreen(false);
      noteRecentFile({ fileName: picked.file.name, projectName: drawing?.project?.name || '', handle: picked.handle })
        .then(() => listRecentFiles()).then((l) => setRecentFiles(l.slice(0, 5)));
      recoveryChecked.current = true;
      // The recovery copy starts as the file itself, with no unsaved changes.
      saveRecovery({ drawing: { ...drawing, docId: docIdRef.current }, underlays: ul },
        { docId: docIdRef.current, fileName: picked.file.name, handle: picked.handle, unsaved: false });
    } catch (err) {
      toast({ title: 'Could not open the drawing', description: err?.message || 'Unknown error', variant: 'destructive' });
    } finally {
      setFileBusy(false);
    }
  };

  // Reopen a recent file from the start screen (the browser may ask to allow
  // reading it). A file that moved or a browser that can't reopen files
  // falls back to choosing it with Open.
  const openRecent = async (rec) => {
    if (!confirmDiscard()) return;
    const fromFile = rec.handle ? await readDrawingFromHandle(rec.handle) : null;
    if (!fromFile) {
      toast({
        title: `Couldn't open ${rec.fileName}`,
        description: rec.handle ? 'It may have been moved, renamed or deleted. Choose it with Open a file.' : 'This browser can\'t reopen files by itself. Choose it with Open a file.',
      });
      if (rec.handle) { await forgetRecentFile(rec.key); setRecentFiles((l) => l.filter((r) => r.key !== rec.key)); }
      openDrawing();
      return;
    }
    applySnapshot(fromFile.drawing, fromFile.underlays);
    setFitRequest((n) => n + 1);
    fileHandleRef.current = rec.handle;
    setFileName(fromFile.fileName);
    setStartScreen(false);
    noteRecentFile({ fileName: fromFile.fileName, projectName: fromFile.drawing?.project?.name || '', handle: rec.handle })
      .then(() => listRecentFiles()).then((l) => setRecentFiles(l.slice(0, 5)));
    saveRecovery({ drawing: { ...fromFile.drawing, docId: docIdRef.current }, underlays: fromFile.underlays },
      { docId: docIdRef.current, fileName: fromFile.fileName, handle: rec.handle, unsaved: false });
  };
  // File > Exit: after the unsaved-changes check, close the tab. Browsers only
  // let a page close a tab that a script opened, so otherwise say how.
  const exitApp = () => {
    if (!confirmDiscard()) return;
    exitingRef.current = true;
    clearRecovery(docIdRef.current);
    window.close();
    setTimeout(() => {
      if (window.closed) return;
      exitingRef.current = false;
      toast({ title: 'Ready to close', description: 'Your browser keeps the tab open. Close it with Ctrl+W (Cmd+W on a Mac).' });
    }, 300);
  };

  // Ctrl/Cmd+S saves, Ctrl/Cmd+Shift+S saves as, Ctrl/Cmd+O opens.
  const fileKeysRef = useRef({});
  fileKeysRef.current = { saveDrawing, openDrawing };
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 's') { e.preventDefault(); fileKeysRef.current.saveDrawing(e.shiftKey); }
      else if (k === 'o') { e.preventDefault(); fileKeysRef.current.openDrawing(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The Ctrl-built multi-selection persists across modes so the Combine action
  // in the Drawing Options menu stays usable without being in Combine mode.

  // Keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo,
  // Ctrl/Cmd+C / V copy and paste, Delete removes the selection. The handler
  // is rebuilt every render (so it always sees the current drawing) and one
  // window listener calls whichever is newest.
  const shortcutKeyRef = useRef(null);
  shortcutKeyRef.current = (e) => {
    const meta = e.metaKey || e.ctrlKey;
    if (meta && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo(); else undo();
    } else if (meta && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
    } else if (meta && e.key.toLowerCase() === 'd') {
      // Ctrl/Cmd+D undoes the last change (the Delete confirm dialog promises
      // this shortcut). Prevent the browser's bookmark-page default.
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      e.preventDefault();
      undo();
    } else if (meta && e.key.toLowerCase() === 'c') {
      // Copy the selected entity to the clipboard unless the user is editing
      // text (let the browser copy the selected text instead).
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      const srcRoomId = selectedRoomId || selectedRoomIds[0];
      const opIds = [...new Set([selectedOpeningId, ...selectedOpeningIds].filter(Boolean))];
      if (opIds.length) {
        e.preventDefault();
        // Every selected window/door is copied (Ctrl+click picks several).
        const ops = opIds.map((id) => openings.find((o) => o.id === id)).filter(Boolean);
        if (ops.length) { setOpeningClipboard({ ...ops[0], items: ops.map((o) => ({ ...o })) }); setLastCopyKind('opening'); }
      } else if (srcRoomId) {
        e.preventDefault();
        const room = rooms.find((r) => r.id === srcRoomId);
        if (room) {
          setRoomClipboard({
            room: { ...room },
            roomOpenings: openings.filter((o) => o.roomId === room.id).map((o) => ({ ...o })),
            offset: 0,
          });
          setLastCopyKind('room');
        }
      }
    } else if (meta && e.key.toLowerCase() === 'v') {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if (lastCopyKind === 'room' && roomClipboard) {
        e.preventDefault();
        commit();
        const off = 2 + roomClipboard.offset;
        const src = roomClipboard.room;
        const newId = `room-${roomSeq++}`;
        const movePt = (p) => ({ col: p.col + off, row: p.row + off });
        const newRoom = {
          ...src,
          id: newId,
          col: src.col + off,
          row: src.row + off,
          polyPts: Array.isArray(src.polyPts) ? src.polyPts.map((p) => movePt(p)) : undefined,
          parts: Array.isArray(src.parts) && src.parts.length
            ? src.parts.map((p) => ({ ...p, col: p.col + off, row: p.row + off }))
            : undefined,
          floorId: activeFloorId,
          label: `${src.label || 'Room'} copy`,
        };
        setRooms((prev) => [...prev, newRoom]);
        if (roomClipboard.roomOpenings?.length) {
          const dupOpenings = roomClipboard.roomOpenings.map((o) => ({
            ...o,
            id: `op-${dimSeq++}`,
            roomId: newId,
          }));
          setOpenings((prev) => [...prev, ...dupOpenings]);
        }
        setSelectedRoomId(newId);
        setSelectedRoomIds([]);
        // Cascade: advance the offset so the next paste lands further over.
        setRoomClipboard((prev) => (prev ? { ...prev, offset: prev.offset + 2 } : prev));
      } else if (lastCopyKind === 'opening' && openingClipboard) {
        e.preventDefault();
        // The copy goes just outside the building, off the original's wall,
        // with the same settings; drag it onto any wall to place it.
        pasteLoose(openingClipboard);
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedLooseId) {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      e.preventDefault();
      setLooseOpenings((prev) => prev.filter((o) => o.id !== selectedLooseId));
      setSelectedLooseId(null);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && (selectedLeftover || selectedRoomId || selectedRoomIds.length || selectedDimensionId || selectedDimensionIds.length || selectedAngleDimensionId || selectedAngleDimensionIds.length || selectedOpeningId || selectedOpeningIds.length)) {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      e.preventDefault();
      deleteSelected();
    }
  };

  useEffect(() => {
    const onKey = (e) => shortcutKeyRef.current?.(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Combine is only allowed when the selected rooms form one connected group
  // joined by shared walls — prevents merging rooms that don't touch.
  const combineIds = Array.from(new Set([selectedRoomId, ...selectedRoomIds].filter(Boolean)));
  const selectedForCombine = rooms.filter((r) => combineIds.includes(r.id));
  const canCombineRooms = selectedRoomsConnected(selectedForCombine);


  // "Convert Boundary Dimensions to Room" is enabled when ≥2 boundary dims
  // exist (it consumes all of them to trace a closed room outline).
  const canConvertBoundary = dimensions.filter((d) => d.boundary && (!d.floorId || d.floorId === activeFloorId)).length >= 3;

  const floorVisibleMap = floors.reduce((m, f) => { m[f.id] = f.visible; return m; }, {});
  const notationsVisibleMap = floors.reduce((m, f) => { m[f.id] = f.notationsVisible !== false; return m; }, {});

  return (
    <div className="relative w-full px-4 py-2 space-y-2">
      {/* Full page width, so the canvas gets all the room the screen has. */}
      <h1 className="sr-only">Improvisor</h1>
      <input ref={pdfInputRef} type="file" accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" className="hidden" onChange={onStartPdf} />


      {/* Start screen: open a file, start a new project, or reopen a drawing
          left in this browser. */}
      {startScreen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <div className="text-base font-semibold">Improvisor</div>
                <div className="text-xs text-muted-foreground">{TAGLINE}</div>
              </div>
              <button
                type="button"
                onClick={cancelStartScreen}
                aria-label="Close"
                title="Close"
                className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mb-3 grid grid-cols-2 gap-2">
              <button
                onClick={startFromPdf}
                className="flex flex-col items-center gap-1 rounded-lg border-2 border-primary bg-primary px-3 py-4 text-sm font-semibold text-primary-foreground hover:opacity-90"
              >
                <FilePlus className="h-6 w-6" /> Import a PDF…
              </button>
              <button
                onClick={openDrawing}
                className="flex flex-col items-center gap-1 rounded-lg border-2 px-3 py-4 text-sm font-semibold hover:bg-muted"
              >
                <FolderOpen className="h-6 w-6" /> Open a saved job…
              </button>
            </div>
            {recentFiles.length > 0 && (
              <>
                <div className="mb-1 mt-4 flex items-center gap-2 text-sm font-semibold">
                  <History className="h-4 w-4 text-primary" /> Recent files
                </div>
                <div className="space-y-1">
                  {recentFiles.map((rec) => (
                    <button
                      key={rec.key}
                      onClick={() => openRecent(rec)}
                      className="w-full rounded-md border px-3 py-2 text-left hover:bg-muted"
                    >
                      <div className="truncate text-sm font-semibold">{rec.fileName}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {rec.projectName ? `${rec.projectName} · ` : ''}Saved {new Date(rec.at).toLocaleString()}
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}
            <div className="mt-4 flex justify-end">
              <button onClick={cancelStartScreen} className="rounded-md border px-4 py-1.5 text-sm font-semibold hover:bg-muted">Cancel</button>
            </div>
          </div>
        </div>
      )}


      <DrawToolbar
        getJobMs={() => jobTimeRef.current.activeMs}
        floorPanel={floorPanel}
        setFloorPanel={setFloorPanel}
        fileName={fileName}
        unsaved={dirty}
        fileActions={{
          onNew: newDrawing,
          onOpen: openDrawing,
          onSave: () => saveDrawing(false),
          onSaveAs: () => saveDrawing(true),
          onClose: closeDrawing,
          onExit: exitApp,
          onExportDxf: () => exportDxf([activeFloorId]),
          onExportAllDxf: () => exportDxf(floors.map((f) => f.id)),
          busy: fileBusy,
        }}
        gridSettings={{
          gridCols, setGridCols, gridRows, setGridRows, snapToGrid, setSnapToGrid,
          cellWidthFt, setCellWidthFt, cellHeightFt, setCellHeightFt,
          snapWidthFt, setSnapWidthFt, snapHeightFt, setSnapHeightFt,
          applyGridSize,
        }}
        mode={mode}
        setMode={setMode}
        cellWidthFt={cellWidthFt}
        cellHeightFt={cellHeightFt}
        snapToGrid={snapToGrid}
        setSnapToGrid={setSnapToGrid}
        gridOn={gridOn}
        setGridOn={setGridOn}
        roomInfo={roomInfo}
        setRoomInfo={setRoomInfo}
        zoom={zoom}
        setZoom={setZoom}
        onCenterView={centerView}
        onClear={clearAll}
        onUndo={undo}
        onRedo={redo}
        onDelete={deleteSelected}
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        canDelete={!!(selectedLeftover || selectedRoomId || selectedRoomIds.length || selectedDimensionId || selectedAngleDimensionId || selectedAngleDimensionIds.length || selectedOpeningId || selectedOpeningIds.length || selectedDimensionIds.length)}
        canCombine={canCombineRooms}
        onCombine={combineRooms}
        onSubtract={subtractRooms}
        canSubtract={combineIds.length >= 2}
        hasRooms={rooms.length > 0}
        activeOpening={activeOpening}
        setActiveOpening={setActiveOpening}
        dragSize={dragSize}
        category={toolCategory}
        setCategory={chooseCategory}
      />
      <PagePickerDialog
        open={!!pagePicker}
        file={pagePicker?.file || null}
        fileName={pagePicker?.file?.name}
        pages={pagePicker?.pages || []}
        pageCount={pagePicker?.pageCount || 0}
        loading={!!pagePicker?.loading}
        currentPage={activeUnderlay && pagePicker && activeUnderlay.name === pagePicker.file?.name ? activeUnderlay.page : null}
        onPick={choosePage}
        floors={floors}
        activeFloorId={activeFloorId}
        onPickFloors={choosePagesForFloors}
        onCancel={closePagePicker}
      />
      <SimpleModal open={askRemoveBoundary} onClose={() => setAskRemoveBoundary(false)} className="max-w-md">
        <div className="space-y-3">
          <h2 className="font-heading text-lg font-bold">All of the boundary is in rooms</h2>
          <p className="text-sm text-muted-foreground">The rooms now cover the whole boundary. Remove the boundary? (Undo brings it back.)</p>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAskRemoveBoundary(false)} className="px-3 py-2 text-sm rounded-md border hover:bg-muted">Keep it</button>
            <button type="button" autoFocus onClick={() => { setAskRemoveBoundary(false); removeBoundary(); }} className="px-3 py-2 text-sm rounded-md bg-accent text-accent-foreground font-semibold">Remove boundary</button>
          </div>
        </div>
      </SimpleModal>
      <SimpleModal open={!!subtractPrompt && !subtractPrompt.auto} onClose={() => setSubtractPrompt(null)} className="max-w-md">
        {subtractPrompt && (() => {
          const newRoom = rooms.find((r) => r.id === subtractPrompt.newId);
          const hostNames = subtractPrompt.hostIds.map((id) => rooms.find((r) => r.id === id)?.label || 'room').join(', ');
          return (
            <div className="space-y-3">
              <h2 className="font-heading text-lg font-bold">Subtract from {hostNames}?</h2>
              <p className="text-sm text-muted-foreground">
                {newRoom?.label || 'The new room'} sits on top of {hostNames}. Subtract it so {hostNames} gets smaller and
                the rooms share walls, or keep both as they are (for a closet or a room inside a room).
              </p>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={autoSubtract}
                  onChange={(e) => {
                    setAutoSubtract(e.target.checked);
                    try { localStorage.setItem('improvisor.autoSubtract', e.target.checked ? '1' : '0'); } catch { /* storage unavailable */ }
                  }}
                />
                Always subtract without asking
              </label>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setSubtractPrompt(null)}>Keep both</Button>
                <Button autoFocus onClick={() => subtractNewRoomFromHosts(subtractPrompt.newId, subtractPrompt.hostIds)}>Subtract</Button>
              </div>
            </div>
          );
        })()}
      </SimpleModal>
      <CalibrateDialog
        open={!!calPending}
        measuredFt={calPending?.measuredFt}
        onApply={applyCalibration}
        onCancel={() => { setCalPending(null); calAxisRef.current = 'x'; }}
      />


      {/* The picked category's tools, in a row under the toolbar. */}
      <div className="mb-3">
            <ToolCard
              layout="row"
              category={toolCategory}
              onPickCategory={chooseCategory}
              onExportDxf={() => exportDxf([activeFloorId])}
              onExportAllDxf={() => exportDxf(floors.map((f) => f.id))}
              exportInfo={{
                rooms: rooms.filter((r) => r.floorId === activeFloorId && !r.guide).length,
                openings: openings.filter((o) => rooms.some((r) => r.id === o.roomId && r.floorId === activeFloorId)).length,
                unnamed: rooms.filter((r) => r.floorId === activeFloorId && !r.guide && /^Room \d+$/.test(r.label || '')).length,
                guides: rooms.filter((r) => r.floorId === activeFloorId && r.guide).length,
                leftoverSqFt,
              }}
              mode={mode} setMode={setMode}
              activeOpening={activeOpening} setActiveOpening={setActiveOpening}
              roomSize={roomSize} setRoomSize={setRoomSize} roomSizeValid={roomSizeValid}
              hasRooms={rooms.length > 0}
              canCombine={canCombineRooms} onCombine={combineRooms}
              onAutoScan={autoScan}
              canSubtract={combineIds.length >= 2} onSubtract={subtractRooms}
              selectedRoomCount={combineIds.length}
              canConvertBoundary={canConvertBoundary} onConvertBoundaryToRoom={convertBoundaryDimsToRoom}
              drawTarget={drawTarget} setDrawTarget={setDrawTarget}
              hasBoundary={!!floorBoundaries[activeFloorId]}
              leftoverCount={activeLeftover.length} leftoverSqFt={leftoverSqFt}
              leftoverSelected={!!selectedLeftover}
              onLeftoverToRooms={leftoverToRooms} onRemoveBoundary={removeBoundary}
              hasUnderlay={!!activeUnderlay?.src} autoBusy={autoBusy}
              underlayProps={{
                underlay: activeUnderlay,
                floorName: floors.find((f) => f.id === activeFloorId)?.name,
                busy: underlayBusy,
                error: underlayError,
                onLoadFile: onUnderlayFile,
                onChangePage: changeUnderlayPage,
                onStartCalibrateY: () => {
                  calAxisRef.current = 'y';
                  setUnderlayError(null);
                  toast({ title: 'Up-and-down scale', description: 'Click both ends of the longest up-and-down dimension on this sheet, then type its length. Only the up-and-down size changes.' });
                },
                onStartCalibrate: () => {
                  calAxisRef.current = 'x';
                  setUnderlayError(null);
                  toast({ title: 'Set the scale', description: 'Click both ends of the longest dimension you can find on this sheet, then type its length. The sheet resizes to match; the job\u2019s scale follows it if this is the sheet it came from.' });
                },
                onPaperScale: applyUnderlayPaperScale,
                onSetOpacity: (v) => setFloorUnderlay(activeFloorId, (u) => (u ? { ...u, opacity: v } : u)),
                onToggleVisible: () => setFloorUnderlay(activeFloorId, (u) => (u ? { ...u, visible: !u.visible } : u)),
                onRemove: removeUnderlay,
                floorBelowName: floorBelow?.name || null,
                alignStep,
              }}
            />
      </div>
      <div className="relative flex items-start gap-4">
        <div className="relative flex-1 min-w-0">
        <PlanQuickActions
          underlay={activeUnderlay}
          onToggleVisible={() => setFloorUnderlay(activeFloorId, (u) => (u ? { ...u, visible: !u.visible } : u))}
          onRemove={removeUnderlay}
        />
        {/* As tall as the window allows below the menus and toolbar. */}
        <CanvasScroller className="min-w-0" boxClassName="max-h-[calc(100vh-11rem)] min-h-[420px]">
        <DrawCanvas
          rooms={rooms}
          roomInfo={roomInfo}
          mode={mode}
          selectedRoomId={selectedRoomId}
          selectedRoomIds={selectedRoomIds}
          onToggleRoom={toggleRoom}
          onAddRoom={addRoom}
          placeRoomSize={placeRoomSize}
          onRoomSizePlaced={() => setRoomSize({ w: '', h: '' })}
          underlay={activeUnderlay}
          onCalibratePoints={onCalibratePoints}
          onMoveUnderlay={moveUnderlay}
          canvasShift={canvasShift}
          onAddAngleDimension={addAngleDimension}
          onDrawExtent={ensureCanvas}
          boundaryStopFloorId={boundaryStop}
          alignGuides={alignGuides}
          onAlignUnderlay={alignUnderlay}
          onAlignStep={setAlignStep}
          onSelectRoom={selectRoom}
          onSelectRooms={selectRooms}
          dimensions={dimensions}
          selectedDimensionId={selectedDimensionId}
          onAddDimension={addDimension}
          onSelectDimension={selectDimension}
          selectedDimensionIds={selectedDimensionIds}
          onSelectDimensions={selectDimensions}
          angleDimensions={angleDimensions}
          selectedAngleDimensionId={selectedAngleDimensionId}
          selectedAngleDimensionIds={selectedAngleDimensionIds}
          onSelectBox={selectBox}
          onSelectAngleDimension={selectAngleDimension}
          onMoveDimension={moveDimension}
          onDimensionDragStart={startDimensionDrag}
          cellWidthFt={cellWidthFt}
          cellHeightFt={cellHeightFt}
          onMoveRoom={moveRoom}
          onMoveRooms={moveRooms}
          onResizeRoom={resizeRoom}
          onMovePolyVertex={movePolyVertex}
          onMoveWall={moveWall}
          onRoomDragStart={startRoomDrag}
          onRenameRoom={renameRoom}
          onAddWallRoom={addWallRoom}
          drawingBoundary={drawTarget === 'boundary' && !drawingInner}
          drawTarget={drawTarget}
          floorBoundaries={floorBoundaries}
          editBoundary={toolCategory === 'boundary'}
          onBoundaryEditStart={commit}
          onRescaleBoundarySide={activeUnderlay ? rescaleToBoundarySide : null}
          onWallDragEnd={tidyRoomOutline}
          onBoundaryEditEnd={(pi) => setFloorBoundaries((prev) => {
            const polys = prev[activeFloorId] || [];
            const tidy = cleanPolygon(polys[pi]);
            if (!polys[pi] || tidy.length < 3 || tidy.length === polys[pi].length) return prev;
            return { ...prev, [activeFloorId]: polys.map((p, i) => (i === pi ? tidy : p)) };
          })}
          onEditBoundary={(pi, pts) => setFloorBoundaries((prev) => ({
            ...prev,
            [activeFloorId]: (prev[activeFloorId] || []).map((p, i) => (i === pi ? pts : p)),
          }))}
          leftoverByFloor={leftoverByFloor}
          selectedLeftover={selectedLeftover}
          onSelectLeftover={selectLeftover}
          onExitBoundaryMode={() => setMode('select')}
          onPickCorner={pickCorner}
          onEditWallAngle={(room, wallIdx, angle) => setWallAngleEdit({
            roomId: room.id,
            wallIdx,
            angle,
            label: `Wall ${wallIdx + 1}`,
          })}
          gridCols={gridCols}
          gridRows={gridRows}
          snapToGrid={snapToGrid}
          gridOn={gridOn}
          zoom={zoom}
          snapWidthFt={snapWidthFt}
          snapHeightFt={snapHeightFt}
          activeFloorId={activeFloorId}
          floorVisibleMap={floorVisibleMap}
          notationsVisibleMap={notationsVisibleMap}
          floors={floors}
          activeOpening={activeOpening}
          openings={openings}
          selectedOpeningId={selectedOpeningId}
          onAddOpening={addOpening}
          selectedOpeningIds={selectedOpeningIds}
          onSelectOpening={(id, edit, multi) => {
            if (edit && id) {
              const op = openings.find((o) => o.id === id);
              if (op && openingGroup(op).length > 1) { openEditDialog(op); return; }
            }
            if (!multi && !edit && id && [selectedOpeningId, ...selectedOpeningIds].includes(id)
              && new Set([selectedOpeningId, ...selectedOpeningIds, selectedRoomId, ...selectedRoomIds].filter(Boolean)).size > 1) {
              // A plain click on something already in a Ctrl+click selection
              // keeps the selection (as with rooms), so a double-click can open
              // the settings for the whole group.
              return;
            }
            if (multi && id) {
              // Ctrl+click: add this window/door to the selection, or take it
              // out if it's already in, leaving rooms and the rest selected.
              const cur = new Set([selectedOpeningId, ...selectedOpeningIds].filter(Boolean));
              if (cur.has(id)) cur.delete(id); else cur.add(id);
              setSelectedOpeningId(null);
              setSelectedOpeningIds([...cur]);
              return;
            }
            setSelectedOpeningId(id);
            setSelectedOpeningIds([]);
            // Selecting an opening releases every other selection unless Ctrl
            // is held, so only one entity is selected at a time by default.
            if (!multi) {
              setSelectedRoomId(null);
              setSelectedRoomIds([]);
              setSelectedDimensionId(null);
              setSelectedDimensionIds([]);
              setSelectedAngleDimensionId(null); setSelectedAngleDimensionIds([]);
            }
            if (edit) {
              const op = openings.find((o) => o.id === id);
              if (op) openEditDialog(op);
            }
          }}
          onMoveOpening={moveOpening}
          looseOpenings={looseOpenings}
          selectedLooseId={selectedLooseId}
          onSelectLoose={(id) => { setSelectedLooseId(id); setSelectedOpeningId(null); setSelectedOpeningIds([]); }}
          onMoveLoose={(id, col, row) => setLooseOpenings((prev) => prev.map((o) => (o.id === id ? { ...o, col, row } : o)))}
          onPlaceLoose={placeLoose}
          onRelocateOpening={relocateOpening}
          onDetachOpening={detachOpening}
          onOpeningDragStart={startOpeningDrag}
          onOpeningContextMenu={openOpeningContextMenu}
          onRoomContextMenu={openRoomProperties}
          onDragSize={setDragSize}
          onZoom={setZoom}
          fitRequest={fitRequest}
          onZoomWindowDone={() => setMode('select')}
        />
        </CanvasScroller>
        </div>
        {/* The Floor Manager, pinned on the right, as wide as the left column. */}
  {floorPanel && <LayerManager
            floors={floors}
            rooms={rooms}
            activeFloorId={activeFloorId}
            selectedRoomId={selectedRoomId}
            onAddFloor={addFloor}
            onDeleteFloor={deleteFloor}
            onRenameFloor={renameFloor}
            onSetActiveFloor={selectFloor}
            onToggleFloorVisible={toggleFloorVisible}
            onToggleFloorExpanded={toggleFloorExpanded}
            onToggleFloorNotations={toggleFloorNotations}
            onToggleRoomVisible={toggleRoomVisible}
              onToggleFloorLocked={toggleFloorLocked}
            onToggleRoomConditioned={toggleRoomConditioned}
            onToggleFloorConditioned={toggleFloorConditioned}
            onReorderFloors={reorderFloors}
            onSelectRoom={selectRoom}
            onRenameRoom={renameRoom}
            onSetFloorColor={setFloorColor}
            docked
            resetKey={fileSeq}
          />}
      </div>

      <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
        <span>Rooms: {rooms.length}</span>
        <span>Dimensions: {dimensions.length}</span>
      </div>

      <OpeningEditDialog
        open={!!openingEdit}
        opening={openingEdit}
        onClose={() => {
          if (openingEdit?.isNew) deleteOpening(openingEdit.id);
          else setOpeningEdit(null);
        }}
        onSave={saveOpening}
        onDelete={deleteOpening}
        count={openingEdit?.groupIds?.length || 1}
      />


      {openingContextMenu && (
        <OpeningContextMenu
          x={openingContextMenu.x}
          y={openingContextMenu.y}
          opening={openingContextMenu.op}
          onSetSwing={(swing) => setOpeningSwing(openingContextMenu.op.id, swing)}
          onSetDoorType={(doorType) => setOpeningDoorType(openingContextMenu.op.id, doorType)}
          onEditSize={() => openEditDialog(openingContextMenu.op)}
          onDelete={() => deleteOpening(openingContextMenu.op.id)}
          onClose={() => setOpeningContextMenu(null)}
        />
      )}


      <CornerAngleDialog
        open={!!cornerEdit}
        currentAngle={cornerEdit?.angle}
        onClose={() => setCornerEdit(null)}
        onApply={applyCornerAngle}
      />

      <WallAngleDialog
        open={!!wallAngleEdit}
        wallLabel={wallAngleEdit?.label}
        currentAngle={wallAngleEdit?.angle}
        onClose={() => setWallAngleEdit(null)}
        onApply={(deg) => {
          if (wallAngleEdit) setWallAngle(wallAngleEdit.roomId, wallAngleEdit.wallIdx, deg);
        }}
      />


    </div>
  );
}