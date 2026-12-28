import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings, X, CloudSun, Grid3x3, Maximize, Navigation, Gauge, Grid2x2, TriangleRight } from 'lucide-react';
import { getMoveSpeed, setMoveSpeed, MOVE_SPEED_MIN, MOVE_SPEED_MAX, MOVE_SPEED_DEFAULT } from '@/lib/moveSpeed';
import { getGridOpacity, setGridOpacity, GRID_OPACITY_MIN, GRID_OPACITY_MAX, GRID_OPACITY_DEFAULT } from '@/lib/gridOpacity';
import { getAngleStep, setAngleStep, ANGLE_STEP_MIN, ANGLE_STEP_MAX, ANGLE_STEP_DEFAULT } from '@/lib/angleSnap';
import GridSizeDialog from '@/components/draw/GridSizeDialog';
import GridSettingsDialog from '@/components/draw/GridSettingsDialog';
import SimpleModal from '@/components/draw/SimpleModal';
import { Button } from '@/components/ui/button';

/**
 * Settings dropdown in the top bar: grid, snap and canvas size
 * (the compass), grid & snap, canvas size, and sliders for movement speed
 * and grid opacity.
 *
 * Built without the Radix dropdown on purpose. A Radix menu that opens a
 * Radix dialog can leave `pointer-events: none` on <body> when it closes,
 * which locks the whole app. The menu and the dialogs it opens stay mounted
 * here, and each dialog opens only after the menu has closed.
 */
export default function SettingsMenu({
  designLocation, setDesignLocation,
  gridCols, setGridCols, gridRows, setGridRows,
  snapToGrid, setSnapToGrid,
  cellWidthFt, setCellWidthFt, cellHeightFt, setCellHeightFt,
  snapWidthFt, setSnapWidthFt, snapHeightFt, setSnapHeightFt,
  applyGridSize,
  buildingOrientation, setBuildingOrientation,
  compact = false, // icon only (the toolbar is short of room)
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState(null); // 'weather' | 'orientation' | 'grid' | 'canvas'
  // Movement speed (wheel zoom and Ctrl/Space+drag panning), kept per browser.
  const [speed, setSpeed] = useState(getMoveSpeed);
  // Grid opacity (percent), kept per browser.
  const [gridOp, setGridOp] = useState(getGridOpacity);
  // Dimension angle snap (degrees), kept per browser.
  const [angleStep, setAngleStepState] = useState(getAngleStep);
  const wrapRef = useRef(null);
  const panelRef = useRef(null); // the menu itself (rendered on <body>, centred)

  // Close on a click outside or Esc.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (e) => {
      if (wrapRef.current?.contains(e.target) || panelRef.current?.contains(e.target)) return;
      setMenuOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Close the menu, then open a dialog (next tick, so focus isn't fought over).
  const openDialog = (which) => {
    setMenuOpen(false);
    setTimeout(() => setDialog(which), 0);
  };

  // Feet shown as inches.
  const fmtIn = (ft) => `${Math.round(ft * 12 * 100) / 100}"`;
  const items = [
    {
      id: 'grid', icon: Grid3x3, label: 'Grid & snap',
      detail: `${fmtIn(cellWidthFt)} cells · snap ${snapToGrid ? fmtIn(snapWidthFt) : 'off'}`,
    },
    { id: 'canvas', icon: Maximize, label: 'Canvas size', detail: `${gridCols} × ${gridRows} cells` },
  ];

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => setMenuOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title="Settings: grid and canvas"
        className={`flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-semibold transition-colors ${
          menuOpen ? 'bg-secondary text-secondary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
        }`}
      >
        <Settings className="h-4 w-4" />
        {!compact && <span>Settings</span>}
      </button>

      {/* The menu opens in the centre of the screen (on <body>, so a toolbar
          near the edge can't push it off screen). */}
      {menuOpen && createPortal(
        <div
          ref={panelRef}
          role="menu"
          aria-label="Settings"
          className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-80 max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-white p-1 shadow-2xl"
        >
          <div className="flex items-center gap-2 border-b px-2 pb-1.5 pt-1">
            <Settings className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-semibold">Settings</span>
            <button
              onClick={() => setMenuOpen(false)}
              aria-label="Close settings"
              className="ml-auto rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {items.map((it) => (
            <button
              key={it.id}
              role="menuitem"
              onClick={() => openDialog(it.id)}
              className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-muted"
            >
              <it.icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{it.label}…</span>
                <span className={`block truncate text-xs ${it.warn ? 'text-amber-700' : 'text-muted-foreground'}`}>{it.detail}</span>
              </span>
            </button>
          ))}
          {/* Movement speed: how fast the wheel zooms and Ctrl/Space+drag pans. */}
          <div className="mt-1 border-t px-2 pb-1 pt-2">
            <div className="flex items-center gap-2">
              <Gauge className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-sm font-medium">Movement speed</span>
              {speed !== MOVE_SPEED_DEFAULT && (
                <button
                  type="button"
                  className="ml-auto text-xs text-muted-foreground underline hover:text-foreground"
                  onClick={() => { setSpeed(MOVE_SPEED_DEFAULT); setMoveSpeed(MOVE_SPEED_DEFAULT); }}
                >
                  Reset
                </button>
              )}
            </div>
            <input
              type="range"
              aria-label="Movement speed"
              min={MOVE_SPEED_MIN}
              max={MOVE_SPEED_MAX}
              step={1}
              value={speed}
              onChange={(e) => { const v = Number(e.target.value); setSpeed(v); setMoveSpeed(v); }}
              className="mt-1 w-full accent-[hsl(var(--primary))]"
            />
            <div className="flex justify-between text-[11px] text-muted-foreground">
              <span>Slower</span>
              <span>Faster</span>
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">Mouse-wheel zoom and Ctrl/Space + drag.</p>
          </div>
          {/* Grid opacity: how strongly the grid is drawn. */}
          <div className="mt-1 border-t px-2 pb-1 pt-2">
            <div className="flex items-center gap-2">
              <Grid2x2 className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-sm font-medium">Grid opacity</span>
              <span className="text-xs text-muted-foreground">{gridOp}%</span>
              {gridOp !== GRID_OPACITY_DEFAULT && (
                <button
                  type="button"
                  className="ml-auto text-xs text-muted-foreground underline hover:text-foreground"
                  onClick={() => { setGridOp(GRID_OPACITY_DEFAULT); setGridOpacity(GRID_OPACITY_DEFAULT); }}
                >
                  Reset
                </button>
              )}
            </div>
            <input
              type="range"
              aria-label="Grid opacity"
              min={GRID_OPACITY_MIN}
              max={GRID_OPACITY_MAX}
              step={5}
              value={gridOp}
              onChange={(e) => { const v = Number(e.target.value); setGridOp(v); setGridOpacity(v); }}
              className="mt-1 w-full accent-[hsl(var(--primary))]"
            />
            <div className="flex justify-between text-[11px] text-muted-foreground">
              <span>Fainter</span>
              <span>Stronger</span>
            </div>
          </div>
          {/* Dimension angle snap: the steps a free dimension turns in. */}
          <div className="mt-1 border-t px-2 pb-1 pt-2">
            <div className="flex items-center gap-2">
              <TriangleRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="text-sm font-medium">Dimension angle snap</span>
              <span className="text-xs text-muted-foreground">{angleStep}°</span>
              {angleStep !== ANGLE_STEP_DEFAULT && (
                <button
                  type="button"
                  className="ml-auto text-xs text-muted-foreground underline hover:text-foreground"
                  onClick={() => { setAngleStepState(ANGLE_STEP_DEFAULT); setAngleStep(ANGLE_STEP_DEFAULT); }}
                >
                  Reset
                </button>
              )}
            </div>
            <input
              type="range"
              aria-label="Dimension angle snap"
              min={ANGLE_STEP_MIN}
              max={ANGLE_STEP_MAX}
              step={1}
              value={angleStep}
              onChange={(e) => { const v = Number(e.target.value); setAngleStepState(v); setAngleStep(v); }}
              className="mt-1 w-full accent-[hsl(var(--primary))]"
            />
            <div className="flex justify-between text-[11px] text-muted-foreground">
              <span>1°</span>
              <span>5°</span>
            </div>
            <p className="mt-0.5 text-[11px] text-muted-foreground">Free dimensions turn in these steps. Alt: any angle.</p>
          </div>
        </div>,
        document.body,
      )}

      <GridSizeDialog
        open={dialog === 'grid'}
        onOpenChange={(o) => setDialog(o ? 'grid' : null)}
        cellWidthFt={cellWidthFt}
        cellHeightFt={cellHeightFt}
        snapWidthFt={snapWidthFt}
        snapHeightFt={snapHeightFt}
        snapOn={snapToGrid}
        onApply={(v) => {
          // The page rescales the drawing so it keeps its real size.
          if (applyGridSize) { applyGridSize(v); return; }
          setCellWidthFt(v.widthFt);
          setCellHeightFt(v.heightFt);
          setSnapWidthFt(v.snapWidthFt);
          setSnapHeightFt(v.snapHeightFt);
          setSnapToGrid(v.snapOn);
        }}
      />
      <GridSettingsDialog
        open={dialog === 'canvas'}
        onOpenChange={(o) => setDialog(o ? 'canvas' : null)}
        gridCols={gridCols}
        gridRows={gridRows}
        onApply={(v) => { setGridCols(v.gridCols); setGridRows(v.gridRows); }}
      />
    </div>
  );
}
