import { clampDialog } from '@/lib/dialogBounds';
import React, { useState, useRef, useEffect } from 'react';
import { Plus, Trash2, ChevronDown, ChevronRight, Layers, Minus, GripVertical, Flame, Snowflake, Lock, Unlock, Pencil } from 'lucide-react';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Settings2, MousePointerClick } from 'lucide-react';
import FloorColorPicker from '@/components/draw/FloorColorPicker';
import InlineRenameInput from '@/components/draw/InlineRenameInput';

// Classic square checkbox matching the CAD-style reference dialog.
const Box = ({ checked, onChange }) => (
  <button
    onClick={(e) => { e.stopPropagation(); onChange?.(); }}
    className="w-4 h-4 border border-border bg-white flex items-center justify-center shrink-0"
    title={checked ? 'Visible' : 'Hidden'}
  >
    {checked && <span className="block w-2.5 h-2.5 bg-foreground" />}
  </button>
);

// Conditioned checkbox: ticked = inside the conditioned space (loads
// worked out); unticked = unconditioned (no load, no fill on the canvas).
const CondBox = ({ checked, disabled, onChange, title }) => (
  <button
    onClick={(e) => { e.stopPropagation(); if (!disabled) onChange?.(); }}
    className={`w-[18px] h-[18px] border flex items-center justify-center shrink-0 rounded-sm ${checked ? 'border-emerald-600 bg-emerald-50' : 'border-slate-400 bg-white'} ${disabled ? 'opacity-50 cursor-not-allowed' : ''}`}
    title={title}
    aria-pressed={checked}
    aria-label={title}
  >
    {checked && (
      <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-emerald-700" aria-hidden>
        <path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )}
  </button>
);

// Lock checkbox: a square box matching the visibility checkbox, with a lock
// glyph shown when locked. Pins a room (or a whole floor's rooms) in place so
// it can't be dragged or reshaped. Uses explicit slate/amber colors so it
// stays visible on the white panel in both light and dark themes.
const LockToggle = ({ locked, onChange, title }) => (
  <button
    onClick={(e) => { e.stopPropagation(); onChange?.(); }}
    className="w-[18px] h-[18px] border border-slate-400 bg-white flex items-center justify-center shrink-0"
    title={title || (locked ? 'Locked' : 'Unlocked')}
  >
    {locked
      ? <Lock className="h-3.5 w-3.5 text-amber-600" />
      : <Unlock className="h-3.5 w-3.5 text-slate-500" />}
  </button>
);

/**
 * Draggable Floor Manager panel. Lists floors as a collapsible tree with
 * per-floor visibility checkboxes and the floor's rooms as nested children.
 * The active floor (green label) is where new rooms are placed; other visible
 * floors render faded on the canvas. Drag the header to reposition.
 */
export default function LayerManager({
  floors, rooms, activeFloorId, selectedRoomId,
  onAddFloor, onDeleteFloor, onRenameFloor, onSetActiveFloor,
  onToggleFloorVisible, onToggleFloorExpanded, onToggleFloorNotations,
  onToggleRoomVisible, onToggleFloorLocked, onToggleRoomConditioned, onToggleFloorConditioned, onSelectRoom, onRenameRoom, onClose,
  onReorderFloors, onSetFloorColor,
  designLocation, wallFrames, floorFrames, ceilingFrames, openings = [], uValues = [], wallConstants = [],
  cellWidthFt = 1, cellHeightFt = 1, buildingOrientation, blowerCfm = null, hvac = null,
  // Pinned in the page's right column (always open, not moved or resized).
  docked = false,
  // Air handlers and zones (lib/zones): the list at the top, and each room's
  // tag. onAssignRoom(roomId, { systemId, zoneId }); onNewZone(systemId,
  // roomId) makes a zone and puts the room in it.
  onAddAirHandler, onOpenAhSettings, onPickRooms, onAssignRoom, onNewZone,
  // Manual D designs ({ bySystem }): each room's ducts are edited in its
  // load card. onOpenDuctDesign: the Duct Design window (for rooms on no
  // air handler, whose friction rate is set there).
  ductDesign = null, onDuctDesign, onOpenDuctDesign,
  onOpenZones,
  // Changes with each new project or opened file.
  resetKey = 0,
}) {
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState('');
  const [editingRoomId, setEditingRoomId] = useState(null);
  const [roomDraft, setRoomDraft] = useState('');
  const rowEls = useRef([]);
  const dragInfo = useRef(null);
  const overRef = useRef(-1);
  const [dragOver, setDragOver] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  // Floating panel position. Defaults to the top-right corner so it opens where
  // it used to live, then the header drag moves it freely around the canvas.
  const panelRef = useRef(null);
  const panelPos = useRef(null);
  const [pos, setPos] = useState(null);

  // Start dragging the whole panel by its header. We capture the pointer's
  // start position and the panel's current offsetLeft/Top (relative to its
  // offset parent), then on every move apply the cursor's delta to that
  // initial offset. Pure-delta movement avoids any viewport↔parent frame
  // conversion, so the header stays exactly under the cursor.
  // Panel size, stretched from its edges or bottom-right corner and remembered
  // in this browser. null height = fit the floors list (up to 20rem).
  const [size, setSize] = useState(() => {
    try {
      const v = JSON.parse(localStorage.getItem('ccdraw-floor-panel-size') || 'null');
      if (v && v.w > 0) return v;
    } catch { /* storage unavailable */ }
    return { w: 412, h: null };
  });
  // Docked in the right column: 300 px, stretched from its left edge up to
  // 375 px (25% more). Back to 300 px when the app opens, and for each new
  // project or opened file.
  const DOCK_MIN = 300, DOCK_MAX = 375;
  const [dockW, setDockW] = useState(DOCK_MIN);
  useEffect(() => { setDockW(DOCK_MIN); }, [resetKey]);
  const onDockResizeDown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = { x: e.clientX, w: dockW };
    let latest = dockW;
    const move = (ev) => { latest = Math.max(DOCK_MIN, Math.min(DOCK_MAX, Math.round(start.w + start.x - ev.clientX))); setDockW(latest); };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Text size in the panel (zoom 70%-160%): 100% when the app opens, and
  // again for each new project or opened file (resetKey changes).
  const [zoom, setZoomState] = useState(100);
  useEffect(() => { setZoomState(100); }, [resetKey]);
  // setZoom(n), or setZoom((z) => z + 10) for a step.
  const setZoom = (v) => setZoomState((cur) => {
    const raw = typeof v === 'function' ? v(cur) : v;
    const z = Math.max(70, Math.min(160, Math.round(raw / 10) * 10));
    return z;
  });

  // Drag a panel edge to resize the Floor Manager.
  const onResizeDown = (dir) => (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = panelRef.current;
    if (!el) return;
    // Pin the panel by its top-left first so it grows to the right and down.
    if (!pos) setPos({ x: el.offsetLeft, y: el.offsetTop });
    const start = { x: e.clientX, y: e.clientY, w: el.offsetWidth, h: el.offsetHeight };
    let latest = { w: start.w, h: size.h };
    const move = (ev) => {
      const r = el.getBoundingClientRect();
      const w = dir.includes('e') ? Math.max(240, Math.min(start.w + ev.clientX - start.x, window.innerWidth - r.left - 8)) : start.w;
      const h = dir.includes('s') ? Math.max(160, Math.min(start.h + ev.clientY - start.y, window.innerHeight - r.top - 8)) : size.h;
      latest = { w, h };
      setSize(latest);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      try { localStorage.setItem('ccdraw-floor-panel-size', JSON.stringify(latest)); } catch { /* storage unavailable */ }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Drag the header to move the Floor Manager.
  const onHeaderDown = (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = panelRef.current;
    if (!el) return;
    panelPos.current = { startX: e.clientX, startY: e.clientY, left: el.offsetLeft, top: el.offsetTop };
    const move = (ev) => {
      const cur = panelPos.current;
      if (!cur) return;
      let x = cur.left + (ev.clientX - cur.startX);
      let y = cur.top + (ev.clientY - cur.startY);
      // Keep the header on-screen (convert to viewport via offsetParent rect).
      const parent = el.offsetParent;
      const pr = parent ? parent.getBoundingClientRect() : { left: 0, top: 0 };
      // Never up under the toolbar, never off screen.
      const c = clampDialog(x + pr.left, y + pr.top, el.offsetWidth, el.offsetHeight);
      setPos({ x: c.left - pr.left, y: c.top - pr.top });
    };
    const up = () => {
      panelPos.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Drag a floor row by its grip handle to reorder it within the list.
  const onGripDown = (e, idx) => {
    e.stopPropagation();
    e.preventDefault();
    dragInfo.current = { from: idx };
    const move = (ev) => {
      if (!dragInfo.current) return;
      let over = -1;
      rowEls.current.forEach((el, i) => {
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (ev.clientY >= r.top && ev.clientY <= r.bottom) over = i;
      });
      overRef.current = over;
      setDragOver(over);
    };
    const up = () => {
      const { from } = dragInfo.current || {};
      const over = overRef.current;
      dragInfo.current = null;
      overRef.current = -1;
      setDragOver(null);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (from == null || over < 0 || over === from) return;
      const next = [...floors];
      const [moved] = next.splice(from, 1);
      next.splice(over, 0, moved);
      onReorderFloors?.(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // Start renaming a floor.
  const startRename = (f) => {
    setEditing(f.id);
    setDraft(f.name);
  };
  // Save a floor's new name (blank names are ignored).
  const commitRename = (id) => {
    const name = (draft || '').trim();
    if (name) onRenameFloor?.(id, name);
    setEditing(null);
  };

  // Rooms share the same commit path from Enter and from blur, so both ends of
  // the edit close the editor the same way.
  const commitRoomRename = (id) => {
    const name = (roomDraft || '').trim();
    if (name) onRenameRoom?.(id, name);
    setEditingRoomId(null);
  };

  return (
    <div
      ref={panelRef}
      className={docked
        ? 'relative shrink-0 flex flex-col self-stretch max-h-[calc(100vh-11rem)] bg-white border rounded-md shadow-sm select-none'
        : 'absolute z-30 flex flex-col bg-white border rounded-md shadow-xl select-none'}
      style={docked ? { width: dockW } : {
        marginTop: 0, width: size.w, ...(size.h ? { height: size.h } : {}),
        ...(pos ? { left: pos.x, top: pos.y } : { right: '0.5rem', top: '0.5rem' }),
      }}
    >
      {docked && (
        <div
          onPointerDown={onDockResizeDown}
          onDoubleClick={() => setDockW(DOCK_MIN)}
          className="absolute -left-1 top-0 bottom-0 z-10 w-2 cursor-ew-resize hover:bg-accent/30"
          title="Drag to widen (double-click for the standard width)"
        />
      )}
      <div
        onPointerDown={docked ? undefined : onHeaderDown}
        className={`flex shrink-0 items-center justify-between px-2.5 py-1.5 border-b bg-secondary text-secondary-foreground rounded-t-md ${docked ? '' : 'cursor-move'}`}
      >
        <div className="flex items-center gap-1.5 text-[13px] font-bold tracking-wide">
          <Layers className="h-4 w-4" /> FLOOR MANAGER
        </div>
        {/* Text size: smaller, the current size (click for 100%), larger. */}
        <div className="ml-auto mr-1 flex items-center gap-0.5" onPointerDown={(e) => e.stopPropagation()}>
          <span className="mr-0.5 text-[11px] font-semibold">Zoom</span>
          <button type="button" onClick={() => setZoom((z) => z - 10)} disabled={zoom <= 70} className="flex h-5 w-5 items-center justify-center rounded text-[11px] font-bold hover:bg-foreground/15 disabled:opacity-40" title="Smaller text" aria-label="Smaller text"><Minus className="h-3 w-3" /></button>
          <button type="button" onClick={() => setZoom(100)} className="min-w-[3.1rem] rounded px-0.5 text-[11px] font-semibold tabular-nums hover:bg-foreground/15" title="Text size (click for 100%)">({zoom}%)</button>
          <button type="button" onClick={() => setZoom((z) => z + 10)} disabled={zoom >= 160} className="flex h-5 w-5 items-center justify-center rounded text-[13px] font-bold hover:bg-foreground/15 disabled:opacity-40" title="Larger text" aria-label="Larger text"><Plus className="h-3 w-3" /></button>
        </div>
        {!docked && <button onClick={onClose} className="hover:bg-foreground/15 rounded p-0.5" title="Minimize">
          <Minus className="h-4 w-4" />
        </button>}
      </div>

      <div className={`${docked || size.h ? 'flex-1 min-h-0' : 'max-h-80'} ${docked ? 'overflow-y-auto overflow-x-hidden font-sans text-[11px]' : 'overflow-auto font-mono text-[13px]'} py-1 leading-tight`} style={zoom !== 100 ? { zoom: zoom / 100 } : undefined}>
        {floors.map((f, i) => {
          const floorRooms = rooms.filter((r) => r.floorId === f.id && !r.openToBelow);
          const active = f.id === activeFloorId;
          return (
            <div key={f.id}>
              <div
                ref={(el) => { rowEls.current[i] = el; }}
                className={`group flex items-center ${docked ? 'gap-0.5 px-1' : 'gap-1 px-1.5'} py-1 mx-1 rounded ${active ? 'bg-accent/10' : 'hover:bg-muted'} ${dragOver === i ? 'ring-2 ring-accent' : ''}`}
                role="button"
                tabIndex={0}
                aria-pressed={active}
                aria-label={`Floor ${f.name}`}
                onClick={() => onSetActiveFloor(f.id)}
                onKeyDown={(e) => {
                  // Only the row itself activates; keys inside its own controls
                  // must not re-trigger floor selection.
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSetActiveFloor(f.id);
                  }
                }}
              >
                <button
                  type="button"
                  onPointerDown={(e) => onGripDown(e, i)}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    // Keyboard equivalent of the drag: arrow keys move this
                    // floor one slot up or down in the list.
                    const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
                    if (!dir) return;
                    const target = i + dir;
                    if (target < 0 || target >= floors.length) return;
                    e.preventDefault();
                    e.stopPropagation();
                    const next = [...floors];
                    const [moved] = next.splice(i, 1);
                    next.splice(target, 0, moved);
                    onReorderFloors?.(next);
                  }}
                  aria-label={`Reorder ${f.name}`}
                  className="cursor-grab active:cursor-grabbing text-muted-foreground/60 hover:text-foreground shrink-0"
                  title="Drag to reorder"
                >
                  <GripVertical className="h-4 w-4" />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); onToggleFloorExpanded(f.id); }}
                  className="w-4 h-4 flex items-center justify-center border border-border bg-white shrink-0"
                  title={f.expanded ? 'Collapse' : 'Expand'}
                >
                  {f.expanded
                    ? <ChevronDown className="h-2.5 w-2.5" />
                    : <ChevronRight className="h-2.5 w-2.5" />}
                </button>
                <Box checked={f.visible} onChange={() => onToggleFloorVisible(f.id)} />
                <LockToggle
                  locked={!!f.locked}
                  onChange={() => onToggleFloorLocked?.(f.id)}
                  title={f.locked ? 'Unlock floor (all rooms pinned)' : 'Lock floor (pin all rooms)'}
                />
                <CondBox
                  checked={!f.unconditioned}
                  onChange={() => onToggleFloorConditioned?.(f.id)}
                  title={f.unconditioned ? 'Unconditioned floor: tick to make it conditioned' : 'Conditioned floor: untick to make the whole floor unconditioned'}
                />
                <FloorColorPicker
                  color={f.color}
                  onChange={(c) => onSetFloorColor?.(f.id, c)}
                />
                {editing === f.id ? (
                  <InlineRenameInput
                    value={draft}
                    onChange={setDraft}
                    onCommit={() => commitRename(f.id)}
                    onCancel={() => setEditing(null)}
                    onBlur={() => commitRename(f.id)}
                    stopClickPropagation
                    className="flex-1 px-1 border border-accent outline-none bg-white"
                  />
                ) : (
                  <span
                    className={`flex-1 min-w-0 ${docked ? 'flex flex-col' : 'truncate'} ${active ? 'text-green-600 font-bold' : 'text-black'} ${f.unconditioned ? 'italic opacity-70' : ''}`}
                    title={docked ? `${f.name}${f.unconditioned ? ' (unconditioned)' : ''}` : (f.unconditioned ? 'Unconditioned' : undefined)}
                  >
                    {docked ? <span className="truncate">{f.name}</span> : f.name}
                    {docked && floors.length > 1 && (
                      <span className="truncate text-[9px] font-normal text-muted-foreground" title={i === 0 ? 'The bottom floor (first in this list)' : `Sits on ${floors[i - 1].name}. Drag the grip to change the order.`}>
                        {i === 0 ? 'bottom floor' : `on ${floors[i - 1].name}`}
                      </span>
                    )}
                  </span>
                )}
                {/* Stacking order: the list runs bottom floor first; loads and
                    the upper-floor guide go by it. */}
                {!docked && editing !== f.id && floors.length > 1 && (
                  <span
                    className="shrink-0 rounded bg-muted px-1 font-sans text-[10px] text-muted-foreground"
                    title={i === 0 ? 'The bottom floor (first in this list)' : `Sits on ${floors[i - 1].name}. Drag the grip to change the order.`}
                  >
                    {i === 0 ? 'bottom' : `on ${floors[i - 1].name}`}
                  </span>
                )}
                <button
                  onClick={(e) => { e.stopPropagation(); startRename(f); }}
                  className={`hover:text-accent shrink-0 ${docked ? 'hidden group-hover:block' : ''}`}
                  title="Rename floor"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={(e) => { e.stopPropagation(); setPendingDelete(f.id); }}
                  className={`hover:text-destructive shrink-0 ${docked ? 'hidden group-hover:block' : ''}`}
                  title="Delete floor"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {f.expanded && (
                <div className={`${docked ? 'ml-3' : 'ml-5'} border-l border-dotted border-border`}>
                  {floorRooms.length === 0 && (
                    <div className="pl-5 py-0.5 italic text-muted-foreground">No rooms</div>
                  )}
                  {floorRooms.map((r) => (
                    <div key={r.id}>
                    <div
                      role="button"
                      tabIndex={0}
                      aria-pressed={selectedRoomId === r.id}
                      aria-label={`Room ${r.label}`}
                      onClick={() => onSelectRoom(r.id)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onSelectRoom(r.id);
                        }
                      }}
                      className={`group flex items-center ${docked ? 'gap-1 pl-1.5 pr-1' : 'gap-1.5 pl-2 pr-2'} py-0.5 hover:bg-muted cursor-pointer ${
                        selectedRoomId === r.id ? 'text-accent font-semibold' : ''
                      }`}
                    >
                      <Box
                        checked={f.visible && r.visible !== false}
                        onChange={() => { if (f.visible) onToggleRoomVisible?.(r.id); }}
                      />
                      <CondBox
                        checked={!f.unconditioned && !r.unconditioned}
                        disabled={!!f.unconditioned}
                        onChange={() => onToggleRoomConditioned?.(r.id)}
                        title={f.unconditioned
                          ? 'Unconditioned (the whole floor is)'
                          : r.unconditioned ? 'Unconditioned room: tick to make it conditioned' : 'Conditioned room: untick to make it unconditioned'}
                      />
                      {editingRoomId === r.id ? (
                        <InlineRenameInput
                          value={roomDraft}
                          onChange={setRoomDraft}
                          onCommit={() => commitRoomRename(r.id)}
                          onCancel={() => setEditingRoomId(null)}
                          onBlur={() => commitRoomRename(r.id)}
                          stopClickPropagation
                          stopPointerDownPropagation
                          className="flex-1 px-1 border border-accent outline-none bg-white text-[13px]"
                        />
                      ) : (
                        <>
                          <span className={`flex-1 min-w-0 truncate ${(f.unconditioned || r.unconditioned) ? 'italic text-muted-foreground' : ''}`} title={docked ? r.label : undefined}>
                            {r.label}
                          </span>
                          {/* Its air handler (and zone): click to move it. */}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingRoomId(r.id);
                              setRoomDraft(r.label);
                            }}
                            className={`hover:text-accent shrink-0 ${docked ? 'hidden group-hover:block' : ''}`}
                            title="Rename room"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                    </div>
                  ))}
                  {/* NOTATIONS: per-floor toggle controlling dimension (linear
                      + angle) visibility on the canvas for this floor. */}
                  <div className="flex items-center gap-1.5 pl-2 pr-2 py-0.5 hover:bg-muted">
                    <span className="w-3 h-px border-t border-dotted border-border" />
                    <Box
                      checked={f.notationsVisible !== false}
                      onChange={() => onToggleFloorNotations?.(f.id)}
                    />
                    <span className="truncate italic text-muted-foreground">NOTATIONS</span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="shrink-0 border-t p-1.5 pr-4">
        <button
          onClick={onAddFloor}
          className={`w-full ${docked ? 'text-[12px]' : 'text-[13px]'} flex items-center justify-center gap-1 border rounded py-1 hover:bg-muted`}
        >
          <Plus className="h-3.5 w-3.5" /> Add Floor
        </button>
      </div>

      {/* Stretch handles: right edge, bottom edge, bottom-right corner. */}
      {!docked && <>
      <div onPointerDown={onResizeDown('e')} className="absolute top-8 -right-1 bottom-3 w-2 cursor-ew-resize" title="Drag to widen" />
      <div onPointerDown={onResizeDown('s')} className="absolute -bottom-1 left-0 right-3 h-2 cursor-ns-resize" title="Drag to make taller" />
      <div
        onPointerDown={onResizeDown('se')}
        className="absolute bottom-0 right-0 h-4 w-4 cursor-nwse-resize text-muted-foreground/70"
        title="Drag to resize"
      >
        <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
          <path d="M14 6 6 14M14 10l-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </div>
      </>}

      <AlertDialog open={!!pendingDelete} onOpenChange={(o) => { if (!o) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete floor?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete {pendingDelete && floors.find((fl) => fl.id === pendingDelete)?.name} and all rooms on it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => { onDeleteFloor?.(pendingDelete); setPendingDelete(null); }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}