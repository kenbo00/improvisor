/**
 * Toolbar above the drawing canvas: the File/Edit/View/Tools menus, and the
 * tool groups the user can reorder or hide (layout saved in this browser).
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import SettingsMenu from '@/components/draw/SettingsMenu';
import { Trash2, ZoomIn, ZoomOut, Crosshair, Undo2, Redo2, MousePointer2, Layers, Eraser, GripVertical, FilePlus, FolderOpen, Save, Check, FileText, ClipboardList, ScanSearch, AirVent, Boxes, Calculator, Box } from 'lucide-react';
import MenuBar from '@/components/draw/MenuBar';

// The job timer's readout beside the file name: active minutes on this drawing,
// refreshed every 30 seconds (the time itself is kept by the page).
function JobClock({ getMs }) {
  const [, tick] = useState(0);
  useEffect(() => { const iv = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(iv); }, []);
  const m = Math.floor((Number(getMs?.()) || 0) / 60000);
  const t = m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`;
  return (
    <span className="ml-2 font-normal text-muted-foreground tabular-nums" title="Active time on this job (File ▸ Project details has more)">⏱ {t}</span>
  );
}
import About from '@/components/draw/About';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { TOOL_CATEGORIES } from '@/components/draw/ToolCard';

// Toolbar groups. Each can be hidden from the View menu and dragged by its grip
// to a new spot on the bar; the layout is remembered in this browser. (New,
// Open, Save As and Report are in the File menu only; Save is in both.)
export const TOOLBAR_GROUPS = [
  { id: 'plan', label: 'Plan', cats: ['plan', 'boundary'] },
  { id: 'drawing', label: 'Drawing', cats: ['draw', 'edit', 'measure'] },
  { id: 'edit', label: 'Edit' },
  { id: 'view', label: 'Zoom & Settings' },
];
const DEFAULT_LAYOUT = { order: TOOLBAR_GROUPS.map((g) => g.id), hidden: [], v: 2 };
const LAYOUT_KEY = 'plandxf.toolbarLayout';

// The toolbar layout saved in this browser (group order and hidden groups).
function loadLayout() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null');
    if (!raw || !Array.isArray(raw.order)) return DEFAULT_LAYOUT;
    const ids = TOOLBAR_GROUPS.map((g) => g.id);
    const order = raw.order.filter((id) => ids.includes(id));
    // A group added since the layout was saved goes in at its default spot.
    ids.forEach((id, i) => { if (!order.includes(id)) order.splice(Math.min(i, order.length), 0, id); });
    const hidden = Array.isArray(raw.hidden) ? raw.hidden.filter((id) => ids.includes(id)) : [];
    // Layouts saved before v2: the Edit group (select, dimension, undo)
    // goes back in front of Zoom & Settings.
    if (raw.v !== 2) {
      const e = order.indexOf('edit'), z = order.indexOf('view');
      if (e > z && z >= 0) { order.splice(e, 1); order.splice(z, 0, 'edit'); }
    }
    return { order, hidden, v: 2 };
  } catch {
    return DEFAULT_LAYOUT;
  }
}

// The menu bar and the draggable tool groups above the canvas.
export default function DrawToolbar({
  getJobMs,
  mode, setMode,
  cellWidthFt, cellHeightFt,
  snapToGrid, setSnapToGrid,
  gridOn, setGridOn, roomInfo = {}, setRoomInfo,
  zoom, setZoom, onCenterView,
  // The 3D view of the floor (null until a room exists).
  onView3D = null,
  onClear,
  onUndo, onRedo, onDelete,
  canUndo, canRedo, canDelete,
  canCombine, onCombine,
  onSubtract, canSubtract,
  hasRooms = false,
  showLayers, setShowLayers,
  // The pinned Floor Manager, shown or hidden from View.
  floorPanel = true, setFloorPanel,
  activeOpening, setActiveOpening,
  designLocation, setDesignLocation,
  buildingOrientation, setBuildingOrientation,
  dragSize,
  category = 'draw', setCategory = () => {},
  gridSettings = null,
  fileActions = null,
  fileName = null, unsaved = false,
}) {
  const [aboutOpen, setAboutOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toolbarMenu, setToolbarMenu] = useState(null);
  useEffect(() => {
    if (!toolbarMenu) return undefined;
    const close = (e) => { if (!e.target.closest?.('[data-toolbar-menu]')) setToolbarMenu(null); };
    const esc = (e) => { if (e.key === 'Escape') setToolbarMenu(null); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [toolbarMenu]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [layout, setLayout] = useState(loadLayout);
  // The tool groups stay on one line. When the labelled buttons don't fit,
  // the buttons go icon-only (names in their tooltips); they come back once
  // the bar is wide enough for the width they needed.
  const rowRef = useRef(null);
  const [compact, setCompact] = useState(false);
  const fullWidth = useRef(0);
  const [, setRowTick] = useState(0); // re-check on resize
  useEffect(() => {
    const el = rowRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setRowTick((t) => t + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    if (!compact) {
      if (el.scrollWidth > el.clientWidth + 1) { fullWidth.current = el.scrollWidth; setCompact(true); }
    } else if (el.clientWidth >= fullWidth.current) {
      setCompact(false);
    }
  });
  useEffect(() => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* storage unavailable */ } }, [layout]);
  const groupRefs = useRef({});
  const [draggingId, setDraggingId] = useState(null);
  // Drag a group by its grip: as the pointer passes the middle of another
  // group, the dragged group takes that group's place.
  const startGroupDrag = (id) => (e) => {
    e.preventDefault();
    setDraggingId(id);
    const onMove = (ev) => {
      setLayout((l) => {
        const visible = l.order.filter((g) => !l.hidden.includes(g) && g !== id);
        let before = null;
        for (const g of visible) {
          const el = groupRefs.current[g];
          if (!el) continue;
          const r = el.getBoundingClientRect();
          const sameRow = ev.clientY >= r.top - 8 && ev.clientY <= r.bottom + 8;
          if ((sameRow && ev.clientX < r.left + r.width / 2) || ev.clientY < r.top - 8) { before = g; break; }
        }
        const rest = l.order.filter((g) => g !== id);
        const at = before ? rest.indexOf(before) : rest.length;
        const order = [...rest.slice(0, at), id, ...rest.slice(at)];
        return order.join() === l.order.join() ? l : { ...l, order };
      });
    };
    const onUp = () => {
      setDraggingId(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  // Format a cell distance as feet-inches (e.g. 12'-3") using the canvas scale.
  const fmtFtIn = (cells, ftPerCell) => {
    const totalIn = Math.round(cells * ftPerCell * 12);
    const ft = Math.floor(totalIn / 12);
    const inch = totalIn % 12;
    return `${ft}'-${inch}"`;
  };
  // Format an absolute length in feet as feet-inches — used for diagonal wall
  // segments whose length isn't a whole number of grid cells on one axis.
  const fmtLengthFt = (lengthFt) => {
    const totalIn = Math.round(lengthFt * 12);
    const ft = Math.floor(totalIn / 12);
    const inch = totalIn % 12;
    return `${ft}'-${inch}"`;
  };
  // A tool-category button (opens that category's tools in the tool card).
  const catButton = (c) => {
    const Icon = c.icon;
    const on = category === c.id;
    return (
      <button
        key={c.id}
        onClick={() => setCategory(c.id)}
        aria-pressed={on}
        title={c.label}
        className={`flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold transition-colors ${
          on ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
        }`}
      >
        <Icon className="h-4 w-4" />
        {!compact && <span>{c.label}</span>}
      </button>
    );
  };
  const iconBtn = 'px-1.5 py-2 text-muted-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none';
  // The buttons of one toolbar group.
  const groupBody = (id) => {
    const g = TOOLBAR_GROUPS.find((x) => x.id === id);
    switch (id) {
      case 'plan':
        // Import | Boundary, with a divider between them.
        return g.cats.map((cid, i) => (
          <React.Fragment key={cid}>
            {i > 0 && <span className="mx-0.5 h-5 w-px bg-border" aria-hidden />}
            {catButton(TOOL_CATEGORIES.find((c) => c.id === cid))}
          </React.Fragment>
        ));
      case 'drawing':
      case 'ducts':
        return g.cats.map((cid) => catButton(TOOL_CATEGORIES.find((c) => c.id === cid)));
      case 'building':
        return (
          <>
            {g.cats.map((cid) => catButton(TOOL_CATEGORIES.find((c) => c.id === cid)))}
            {setShowLayers && <button
              onClick={() => setShowLayers?.(!showLayers)}
              aria-pressed={!!showLayers}
              title="Floors: add, rename, show or hide floors"
              className={`flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold transition-colors ${
                showLayers ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Layers className="h-4 w-4" />
              {!compact && <span>Floors</span>}
            </button>}

          </>
        );
      case 'zones':
        // Zones first, then the air handler and its ducts.
        return (
          <>
            <button
              onClick={fileActions?.onZonesDialog}
              disabled={!fileActions?.onZonesDialog}
              title="Zones: group the rooms each thermostat controls"
              className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <Boxes className="h-4 w-4" />
              {!compact && <span>Zones</span>}
            </button>
            <button
              onClick={fileActions?.onAhDucts}
              disabled={!fileActions?.onAhDucts}
              title="Air handler & ducts: static pressure, friction rate, the zones it serves, and each room's ducts"
              className="flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              <AirVent className="h-4 w-4" />
              {!compact && <span className="whitespace-nowrap">AH & Ducts</span>}
            </button>
          </>
        );
      case 'edit':
        return (
          <>
            <button
              onClick={() => { setMode('select'); setActiveOpening?.(null); }}
              className={`px-1.5 py-2 ${mode === 'select' && !activeOpening ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-muted'}`}
              title="Select (hold Ctrl and drag to move the view)"
            >
              <MousePointer2 className="h-4 w-4" />
            </button>
            <div className="w-px h-5 bg-border" aria-hidden />
            <button onClick={onUndo} disabled={!canUndo} className={iconBtn} title="Undo (Ctrl+Z)"><Undo2 className="h-4 w-4" /></button>
            <button onClick={onRedo} disabled={!canRedo} className={iconBtn} title="Redo (Ctrl+Shift+Z)"><Redo2 className="h-4 w-4" /></button>
            {/* Delete and Clear live in the Edit menu (and the Delete key). */}
          </>
        );
      case 'view':
        return (
          <>
            <button onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))} className={iconBtn} title="Zoom out"><ZoomOut className="h-4 w-4" /></button>
            <button onClick={() => setZoom(1)} className="px-1.5 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted min-w-[2.5rem]" title="Reset zoom">
              {Math.round(zoom * 100)}%
            </button>
            <button onClick={() => setZoom((z) => Math.min(8, +(z + 0.25).toFixed(2)))} className={iconBtn} title="Zoom in"><ZoomIn className="h-4 w-4" /></button>
            {/* Zoom window: drag a box and the view zooms to fill it. */}
            <button
              onClick={() => { setMode(mode === 'zoom-window' ? 'select' : 'zoom-window'); setActiveOpening?.(null); }}
              className={`px-1.5 py-2 ${mode === 'zoom-window' ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-muted'}`}
              title="Zoom window: drag a box around what you want to see up close"
            >
              <ScanSearch className="h-4 w-4" />
            </button>
            {onCenterView && (
              <button onClick={onCenterView} className={iconBtn} title="Center the work in the view"><Crosshair className="h-4 w-4" /></button>
            )}
            <button onClick={onView3D || undefined} disabled={!onView3D} className={`${iconBtn} flex items-center gap-1 disabled:opacity-40`} title="3D view of this floor (or the selected room)">
              <Box className="h-4 w-4" />{!compact && <span className="text-xs font-semibold">3D</span>}
            </button>
            {gridSettings && (
              <>
                <div className="w-px h-5 bg-border mx-0.5" aria-hidden />
                <SettingsMenu {...gridSettings} designLocation={designLocation} setDesignLocation={setDesignLocation}
                  buildingOrientation={buildingOrientation} setBuildingOrientation={setBuildingOrientation} compact={compact} />
              </>
            )}
          </>
        );
      default:
        return null;
    }
  };
  // Send a shortcut to the page's own key handler, so menu items behave
  // exactly like their keys (copy and paste live there).
  const pressKey = (key, extra = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, ...extra }));
  // Zoom in/out in 25% steps (25% to 800%).
  const zoomIn = () => setZoom((z) => Math.min(8, +(z + 0.25).toFixed(2)));
  const zoomOut = () => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)));
  // Show or hide a toolbar group (View menu).
  const toggleGroup = (id) => setLayout((l) => ({ ...l, hidden: l.hidden.includes(id) ? l.hidden.filter((h) => h !== id) : [...l.hidden, id] }));
  // Open a tool category (Tools menu).
  const pickTool = (id) => setCategory(id);
  const fa = fileActions || {};
  const menus = [
    {
      id: 'file', label: 'File', items: [
        { label: 'New from a PDF…', icon: FilePlus, onClick: fa.onNew, disabled: !fa.onNew || fa.busy },
        { label: 'Open…', icon: FolderOpen, shortcut: 'Ctrl+O', onClick: fa.onOpen, disabled: !fa.onOpen || fa.busy },
        { separator: true },
        { label: 'Save', icon: Save, shortcut: 'Ctrl+S', onClick: fa.onSave, disabled: !fa.onSave || fa.busy },
        { label: 'Save As…', shortcut: 'Ctrl+Shift+S', onClick: fa.onSaveAs, disabled: !fa.onSaveAs || fa.busy },
        { separator: true },
        { label: 'Export this floor to AutoCAD (DXF)…', onClick: fa.onExportDxf, disabled: !fa.onExportDxf },
        { label: 'Export all floors to AutoCAD (DXF)…', onClick: fa.onExportAllDxf, disabled: !fa.onExportAllDxf },
        { separator: true },
        { label: 'Close drawing', onClick: fa.onClose, disabled: !fa.onClose || fa.busy },
        { label: 'Exit', onClick: fa.onExit, disabled: !fa.onExit },
      ],
    },
    {
      id: 'edit', label: 'Edit', items: [
        { label: 'Undo', icon: Undo2, shortcut: 'Ctrl+Z', onClick: onUndo, disabled: !canUndo },
        { label: 'Redo', icon: Redo2, shortcut: 'Ctrl+Shift+Z', onClick: onRedo, disabled: !canRedo },
        { separator: true },
        { label: 'Copy', shortcut: 'Ctrl+C', onClick: () => pressKey('c'), disabled: !canDelete },
        { label: 'Paste', shortcut: 'Ctrl+V', onClick: () => pressKey('v') },
        { label: 'Delete', icon: Trash2, shortcut: 'Del', onClick: () => setConfirmDelete(true), disabled: !canDelete },
        { separator: true },
        { label: 'Combine rooms', onClick: onCombine, disabled: !canCombine || !onCombine },
        { label: 'Subtract rooms', onClick: onSubtract, disabled: !canSubtract || !onSubtract },
        { separator: true },
        { label: 'Select', icon: MousePointer2, shortcut: 'Esc', checked: mode === 'select' && !activeOpening, onClick: () => { setMode('select'); setActiveOpening?.(null); } },
        { separator: true },
        { label: 'Clear canvas…', icon: Eraser, onClick: () => setConfirmClear(true), disabled: !hasRooms },
      ],
    },
    {
      id: 'view', label: 'View', items: [
        { label: 'Zoom in', icon: ZoomIn, onClick: zoomIn },
        { label: 'Zoom out', icon: ZoomOut, onClick: zoomOut },
        { label: 'Zoom window', icon: ScanSearch, checked: mode === 'zoom-window', onClick: () => { setMode(mode === 'zoom-window' ? 'select' : 'zoom-window'); setActiveOpening?.(null); } },
        { label: `Actual size (100%)`, onClick: () => setZoom(1) },
        { label: 'Center the work', icon: Crosshair, onClick: () => onCenterView?.(), disabled: !onCenterView },
        { label: '3D view…', icon: Box, onClick: () => onView3D?.(), disabled: !onView3D },
        { separator: true },
        { label: 'Grid', box: true, keepOpen: true, checked: !!gridOn, onClick: () => setGridOn?.(!gridOn) },
        { label: 'Snap to grid', box: true, keepOpen: true, checked: !!snapToGrid, onClick: () => setSnapToGrid?.(!snapToGrid) },
        ...(setShowLayers ? [{ label: 'Floors panel', box: true, keepOpen: true, checked: !!showLayers, onClick: () => setShowLayers?.(!showLayers) }] : []),
        { separator: true },
        { heading: 'Room info (name always shows)' },
        ...[['area', 'Square feet']].map(([k, label]) => ({
          label, box: true, keepOpen: true, checked: roomInfo[k] !== false,
          onClick: () => setRoomInfo?.((prev) => ({ ...prev, [k]: prev[k] === false })),
        })),
        { separator: true },
        { heading: 'Toolbars' },
        ...layout.order.map((id) => ({
          label: TOOLBAR_GROUPS.find((g) => g.id === id).label,
          box: true,
          keepOpen: true,
          checked: !layout.hidden.includes(id),
          onClick: () => toggleGroup(id),
        })),
        ...(setFloorPanel ? [{ label: 'Floor Manager', box: true, keepOpen: true, checked: !!floorPanel, onClick: () => setFloorPanel((v) => !v) }] : []),
        { label: 'Reset toolbars', onClick: () => setLayout(DEFAULT_LAYOUT) },
      ],
    },
    {
      id: 'tools', label: 'Tools', items: [
        ...TOOL_CATEGORIES.map((c) => ({ label: c.label, icon: c.icon, checked: category === c.id ? true : undefined, onClick: () => pickTool(c.id) })),
        ...(setShowLayers ? [{ label: 'Floors', icon: Layers, onClick: () => setShowLayers?.(true) }] : []),
      ],
    },
    {
      id: 'help', label: 'Help', items: [
        { label: 'Keyboard shortcuts', onClick: () => setShortcutsOpen(true) },
        { separator: true },
        { label: 'About Plan to DXF', onClick: () => setAboutOpen(true) },
      ],
    },
  ];
  const isLength = dragSize && dragSize.kind === 'length';
  const hasDrag = dragSize && (isLength ? dragSize.lengthFt > 0 : (dragSize.wCells > 0 || dragSize.hCells > 0));
  return (
    // The readout is rendered outside the toolbar's overflow-x-auto container
    // (as a sibling) so the scroll container can't clip it. It floats on top.
    <div className="relative">
      <div className="bg-card border rounded-lg shadow-sm">
      <div className="relative flex items-center border-b px-1.5 py-1">
        <MenuBar menus={menus} />
        {/* The open drawing's file name, centered; a dot means changes not saved yet. */}
        <div
          className="pointer-events-none absolute left-1/2 top-1/2 max-w-[40%] -translate-x-1/2 -translate-y-1/2 truncate text-sm font-semibold text-foreground"
          title={fileName ? (unsaved ? `${fileName} (changes not saved yet)` : fileName) : 'This drawing has not been saved to a file yet'}
        >
          {fileName || <span className="font-normal italic text-muted-foreground">Not saved yet</span>}
          {fileName && unsaved && <span className="ml-1 text-accent" aria-label="changes not saved yet">•</span>}
          {getJobMs && <JobClock getMs={getJobMs} />}
        </div>
      </div>
      <div
        ref={rowRef}
        className="flex flex-nowrap items-center gap-2 p-2"
        onContextMenu={(e) => { e.preventDefault(); setToolbarMenu({ x: e.clientX, y: e.clientY }); }}
      >
        {/* Save and Export DXF at the start of the tool row (also in the File menu). */}
        <div className="flex items-center rounded-lg border bg-white p-0.5">
          <button
            onClick={fileActions?.onSave}
            disabled={!fileActions?.onSave || fileActions?.busy}
            className={iconBtn}
            title="Save (Ctrl+S)"
            aria-label="Save"
          >
            <Save className="h-4 w-4" />
          </button>
          <span className="mx-0.5 h-5 w-px bg-border" aria-hidden />
          <button
            onClick={fileActions?.onExportDxf}
            disabled={!fileActions?.onExportDxf}
            className={`${iconBtn} inline-flex items-center gap-1 px-2 text-[12px] font-semibold`}
            title="Save this floor as a DXF for Wrightsoft or AutoCAD"
            aria-label="Export DXF"
          >
            <FileText className="h-4 w-4" /> DXF
          </button>
        </div>
        {layout.order.filter((id) => !layout.hidden.includes(id)).map((id) => {
          const g = TOOLBAR_GROUPS.find((x) => x.id === id);
          return (
            <div
              key={id}
              ref={(el) => { groupRefs.current[id] = el; }}
              data-toolbar-group={id}
              aria-label={`${g.label} tools`}
              className={`flex items-center rounded-lg border bg-white p-0.5 transition-shadow ${draggingId === id ? 'ring-2 ring-secondary shadow-md opacity-80' : ''}`}
            >
              <span
                onPointerDown={startGroupDrag(id)}
                title={`Drag to move the ${g.label} group`}
                className="flex cursor-grab touch-none items-center self-stretch rounded px-0.5 text-muted-foreground/50 hover:bg-muted hover:text-muted-foreground active:cursor-grabbing"
              >
                <GripVertical className="h-4 w-4" />
              </span>
              {groupBody(id)}
            </div>
          );
        })}
      </div>
      </div>

      {/* Large live dimension readout while dragging to create a room. Rendered
          outside the toolbar's overflow-x-auto container (as a sibling of it) so
          the scroll box can't clip it; it floats on top below the weather button. */}
      {hasDrag && (
        isLength ? (
          <div
            className="absolute left-3 top-full mt-1 z-50 flex items-center rounded-lg border-2 border-accent bg-card px-4 py-2 shadow-xl"
            style={{ fontFamily: 'var(--font-heading)' }}
          >
            <div className="flex flex-col items-center">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Wall Length</span>
              <span className="text-2xl font-extrabold leading-tight text-accent whitespace-nowrap">
                {fmtLengthFt(dragSize.lengthFt)}
              </span>
            </div>
          </div>
        ) : (
          <div
            className="absolute left-3 top-full mt-1 z-50 flex items-center gap-3 rounded-lg border-2 border-accent bg-card px-4 py-2 shadow-xl"
            style={{ fontFamily: 'var(--font-heading)' }}
          >
            <div className="flex flex-col items-center">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Width</span>
              <span className="text-2xl font-extrabold leading-tight text-accent whitespace-nowrap">
                {fmtFtIn(dragSize.wCells, cellWidthFt)}
              </span>
            </div>
            <span className="text-xl font-bold text-muted-foreground">×</span>
            <div className="flex flex-col items-center">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Height</span>
              <span className="text-2xl font-extrabold leading-tight text-accent whitespace-nowrap">
                {fmtFtIn(dragSize.hCells, cellHeightFt)}
              </span>
            </div>
          </div>
        )
      )}

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Clear the canvas?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes every room, window, door and dimension on all floors. Your floors, plan images, weather location and project details stay. Undo (Ctrl+Z) brings the drawing back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={() => { setConfirmClear(false); onClear?.(); }}>
              Clear canvas
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete selected?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove the selected room, dimension or opening. This action can be undone with Ctrl+D.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setConfirmDelete(false); onDelete(); }}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Keyboard shortcuts</AlertDialogTitle>
          </AlertDialogHeader>
          <table className="w-full text-sm">
            <tbody>
              {[
                ['Save', 'Ctrl+S'], ['Save As', 'Ctrl+Shift+S'], ['Open', 'Ctrl+O'],
                ['Undo', 'Ctrl+Z'], ['Redo', 'Ctrl+Shift+Z or Ctrl+Y'],
                ['Copy / Paste a room or opening', 'Ctrl+C / Ctrl+V'], ['Delete selected', 'Delete'],
                ['Back to Select', 'Esc'], ['Pan', 'Hold Space and drag'],
              ].map(([a, k]) => (
                <tr key={a} className="border-b last:border-0">
                  <td className="py-1.5 pr-4">{a}</td>
                  <td className="py-1.5 text-right font-mono text-xs text-muted-foreground">{k}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <AlertDialogFooter>
            <AlertDialogAction onClick={() => setShortcutsOpen(false)}>Close</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {toolbarMenu && (
        <div
          data-toolbar-menu=""
          role="menu"
          aria-label="Toolbars"
          style={{ position: 'fixed', left: toolbarMenu.x, top: toolbarMenu.y, zIndex: 70 }}
          className="min-w-[13rem] rounded-md border bg-white py-1 text-sm shadow-lg"
        >
          <div className="px-3 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Toolbars</div>
          {layout.order.map((id) => {
            const on = !layout.hidden.includes(id);
            return (
              <button key={id} type="button" role="menuitemcheckbox" aria-checked={on} onClick={() => toggleGroup(id)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted">
                <span className={`flex h-4 w-4 items-center justify-center rounded border ${on ? 'border-secondary bg-secondary text-secondary-foreground' : 'border-muted-foreground/40 bg-white'}`}>
                  {on && <Check className="h-3 w-3" />}
                </span>
                {TOOLBAR_GROUPS.find((g) => g.id === id).label}
              </button>
            );
          })}
          {setFloorPanel && (
            <button type="button" role="menuitemcheckbox" aria-checked={!!floorPanel} onClick={() => setFloorPanel((v) => !v)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted">
              <span className={`flex h-4 w-4 items-center justify-center rounded border ${floorPanel ? 'border-secondary bg-secondary text-secondary-foreground' : 'border-muted-foreground/40 bg-white'}`}>
                {floorPanel && <Check className="h-3 w-3" />}
              </span>
              Floor Manager
            </button>
          )}
          <div className="my-1 h-px bg-border" />
          <button type="button" onClick={() => { setLayout(DEFAULT_LAYOUT); setToolbarMenu(null); }} className="w-full px-3 py-1.5 text-left hover:bg-muted">Reset toolbars</button>
        </div>
      )}
      <About open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}