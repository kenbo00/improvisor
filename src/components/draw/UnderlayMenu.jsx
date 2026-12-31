// UnderlayMenu: Plan picture controls: load a PDF or image, set its scale, move, hide, remove.
import React, { useRef } from 'react';
import { Ruler, Move, Eye, EyeOff, Trash2, Upload, Layers } from 'lucide-react';
import { PAPER_SCALES, fmtFeet } from '@/lib/planUnderlay';

/**
 * Toolbar menu for the plan underlay of the ACTIVE floor: load a PDF page or
 * an image, set its scale (two-point calibration or the print's stated paper
 * scale), fade it, move it, hide it or remove it. Each floor keeps its own
 * underlay, so page 1 can sit under the first floor and page 2 under the second.
 */
/**
 * The plan-underlay controls without a popover around them, so they can sit in
 * the Plan tool card. onDone is called after an action that hands control to
 * the canvas (set scale, move, remove), to let a wrapping popover close.
 */
export function UnderlayPanel({
  underlay, floorName, busy, error,
  onLoadFile, onChangePage, onStartCalibrate, onStartCalibrateY, onPaperScale,
  floorChoices = null, activeFloorId = null, onSelectFloor,
  onSetOpacity, onToggleVisible, onRemove, mode, setMode, onDone,
  floorBelowName = null, alignStep = null, row = false,
}) {
  const fileRef = useRef(null);
  const has = !!underlay;
  // Open the file picker, and load the chosen plan.
  const pick = () => fileRef.current?.click();
  const onFile = (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) { onLoadFile(f); onDone?.(); }
  };
  // One-line version for the tools row under the toolbar.
  if (row) {
    const btn = 'flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[12px] leading-none hover:bg-muted disabled:opacity-50';
    const align = floorBelowName && mode === 'underlay-align';
    return (
      <div className="flex shrink-0 items-center gap-1.5 text-xs">
        <input ref={fileRef} type="file" accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" className="hidden" onChange={onFile} />
        {floorChoices && onSelectFloor && (
          <select value={activeFloorId || ''} onChange={(e) => onSelectFloor(e.target.value)}
            className="h-7 rounded-md border bg-white px-1.5 text-[12px]" title="This job was saved with several floors: pick the one to work on and export">
            {floorChoices.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        )}
        {busy && <span className="text-muted-foreground">Loading…</span>}
        {error && <span className="max-w-xs truncate rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-red-600" title={error}>{error}</span>}
        {!has ? (
          <button onClick={pick} disabled={busy} className={btn}><Upload className="h-4 w-4" /> Load PDF or image…</button>
        ) : (
          <>
            <span className="max-w-[10rem] truncate font-medium" title={underlay.name}>{underlay.name}</span>
            <button onClick={pick} disabled={busy} className={btn}>Replace…</button>
            {underlay.pageCount > 1 && (
              <button onClick={() => { onChangePage(); onDone?.(); }} disabled={busy} className={btn}>Page {underlay.page}/{underlay.pageCount}</button>
            )}
            <span className="mx-0.5 h-5 w-px bg-border" />
            <button onClick={() => { setMode('calibrate'); onStartCalibrate(); onDone?.(); }}
              className={`${btn} ${mode === 'calibrate' ? 'bg-secondary text-secondary-foreground' : underlay.calibrated ? '' : 'border-amber-400 bg-amber-50'}`}
              title="Click both ends of a long dimension on the print (kept horizontal or vertical), then type its length. Longer is more accurate. Works again any time to re-set the scale.">
              <Ruler className="h-4 w-4" /> {mode === 'calibrate' ? 'Scale: click both ends of a dimension (Esc cancels)' : `Scale: ${underlay.calibrated ? 'set' : 'not set'}`}
            </button>
            {underlay.calibrated && onStartCalibrateY && (
              <button onClick={() => { setMode('calibrate'); onStartCalibrateY(); onDone?.(); }} className={btn}
                title="For a scanned sheet that's a little stretched: with the scale set across, click both ends of a long up-and-down dimension and type its length. Only the up-and-down size changes.">
                <Ruler className="h-4 w-4 rotate-90" /> Up &amp; down{underlay.yScale && Math.abs(underlay.yScale - 1) > 1e-4 ? ` (${underlay.yScale > 1 ? '+' : ''}${((underlay.yScale - 1) * 100).toFixed(1)}%)` : ''}
              </button>
            )}
            {underlay.ptsPerPx && (
              <select defaultValue="" onChange={(e) => { const sc = PAPER_SCALES[Number(e.target.value)]; if (sc) onPaperScale(sc); e.target.value = ''; }}
                className="h-6 shrink-0 rounded border bg-white px-1 text-[12px]" title="Only correct if the PDF is the original vector print at its stated scale (not a scan)">
                <option value="" disabled>Print scale…</option>
                {PAPER_SCALES.map((sc, i) => <option key={sc.label} value={i}>{sc.label}</option>)}
              </select>
            )}
            <label className="flex shrink-0 items-center gap-1" title="Fade the plan">
              <span>Fade</span>
              <input type="range" min={10} max={100} step={5} value={Math.round(underlay.opacity * 100)}
                onChange={(e) => onSetOpacity(Number(e.target.value) / 100)} className="w-20 accent-[hsl(var(--accent))]" />
            </label>
            <span className="mx-0.5 h-5 w-px bg-border" />
            <button onClick={() => { setMode(mode === 'underlay-move' ? 'select' : 'underlay-move'); onDone?.(); }}
              className={`${btn} ${mode === 'underlay-move' ? 'bg-secondary text-secondary-foreground' : ''}`} title="Drag the plan to line it up with your rooms or the grid">
              <Move className="h-4 w-4" /> Move
            </button>
            <button onClick={onToggleVisible} className={btn}>{underlay.visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />} {underlay.visible ? 'Hide' : 'Show'}</button>
            <button onClick={() => { onRemove(); onDone?.(); }} className={`${btn} text-red-600 hover:bg-red-50`}><Trash2 className="h-4 w-4" /> Remove</button>
            {floorBelowName && (
              <button onClick={() => { setMode(mode === 'underlay-align' ? 'select' : 'underlay-align'); onDone?.(); }}
                className={`${btn} ${align ? 'bg-secondary text-secondary-foreground' : ''}`}
                title={`Line this plan up with ${floorBelowName}: click a corner on this plan, then the same corner on ${floorBelowName}. It only moves the plan; its scale stays as set.`}>
                <Layers className="h-4 w-4" /> {align ? 'Done aligning' : `Align to ${floorBelowName}`}
              </button>
            )}
            {align && (
              <span className="whitespace-nowrap rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-900">
                {[
                  'Click an outside corner on this floor’s plan.',
                  `Click the same corner on ${floorBelowName}.`,
                ][alignStep || 0]}
              </span>
            )}
          </>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-3">
        <input ref={fileRef} type="file" accept="application/pdf,.pdf,image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" className="hidden" onChange={onFile} />
        <div>
          <div className="text-sm font-semibold">Plan underlay</div>
          <div className="text-xs text-muted-foreground">
            {floorName ? `${floorName} · ` : ''}Load a print, sketch or photo, set its scale, then trace rooms over it.
          </div>
        </div>

        {busy && <div className="text-xs text-muted-foreground">Loading the plan…</div>}
        {error && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded p-2">{error}</div>}

        {!has && (
          <button onClick={pick} disabled={busy} className="w-full flex items-center justify-center gap-2 rounded-md border-2 border-dashed py-4 text-sm text-muted-foreground hover:bg-muted disabled:opacity-50">
            <Upload className="h-4 w-4" /> Load PDF or image…
          </button>
        )}

        {has && (
          <>
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium" title={underlay.name}>{underlay.name}</span>
              <button onClick={pick} disabled={busy} className="shrink-0 text-accent hover:underline disabled:opacity-50">Replace…</button>
            </div>

            {underlay.pageCount > 1 && (
              <div className="flex items-center justify-between text-xs">
                <span>Page {underlay.page} of {underlay.pageCount}</span>
                <button
                  onClick={() => { onChangePage(); onDone?.(); }}
                  disabled={busy}
                  className="rounded border px-2 py-1 font-semibold hover:bg-muted disabled:opacity-50"
                >
                  Choose page…
                </button>
              </div>
            )}

            <div className="rounded-md border p-2 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">Scale</span>
                <span className={`text-[11px] font-semibold ${underlay.calibrated ? 'text-green-700' : 'text-amber-600'}`}>
                  {underlay.calibrated ? 'Set' : 'Not set'}
                </span>
              </div>
              <button
                onClick={() => { setMode('calibrate'); onStartCalibrate(); onDone?.(); }}
                className="w-full flex items-center justify-center gap-2 rounded-md bg-accent text-accent-foreground py-1.5 text-xs font-semibold hover:opacity-90"
              >
                <Ruler className="h-3.5 w-3.5" /> Set scale from a known dimension
              </button>
              <div className="text-[11px] text-muted-foreground leading-snug">
                Click both ends of a long dimension on the print (the line stays horizontal or vertical), then type its length. Longer is more accurate.
              </div>
              {underlay.ptsPerPx && (
                <label className="flex items-center justify-between gap-2 text-xs">
                  <span className="shrink-0">or print scale</span>
                  <select
                    defaultValue=""
                    onChange={(e) => { const s = PAPER_SCALES[Number(e.target.value)]; if (s) onPaperScale(s); e.target.value = ''; }}
                    className="border rounded px-1.5 py-1 bg-white min-w-0"
                    title="Only correct if the PDF is the original vector print at its stated scale (not a scan)"
                  >
                    <option value="" disabled>Choose…</option>
                    {PAPER_SCALES.map((s, i) => <option key={s.label} value={i}>{s.label}</option>)}
                  </select>
                </label>
              )}
              {underlay.calibrated && (
                <div className="text-[11px] text-muted-foreground">
                  Sheet covers {fmtFeet(underlay.widthPx * underlay.ftPerPx)} × {fmtFeet(underlay.heightPx * underlay.ftPerPx * (underlay.yScale || 1))}
                </div>
              )}
            </div>

            <label className="block text-xs space-y-1">
              <span className="flex justify-between"><span>Fade</span><span>{Math.round(underlay.opacity * 100)}%</span></span>
              <input
                type="range" min={10} max={100} step={5}
                value={Math.round(underlay.opacity * 100)}
                onChange={(e) => onSetOpacity(Number(e.target.value) / 100)}
                className="w-full accent-[hsl(var(--accent))]"
              />
            </label>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={() => { setMode(mode === 'underlay-move' ? 'select' : 'underlay-move'); onDone?.(); }}
                className={`flex flex-col items-center gap-0.5 rounded-md border py-1.5 text-[11px] hover:bg-muted ${mode === 'underlay-move' ? 'bg-secondary text-secondary-foreground' : ''}`}
                title="Drag the plan to line it up with your rooms or the grid"
              >
                <Move className="h-4 w-4" /> Move
              </button>
              <button onClick={onToggleVisible} className="flex flex-col items-center gap-0.5 rounded-md border py-1.5 text-[11px] hover:bg-muted">
                {underlay.visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />} {underlay.visible ? 'Hide' : 'Show'}
              </button>
              <button onClick={() => { onRemove(); onDone?.(); }} className="flex flex-col items-center gap-0.5 rounded-md border py-1.5 text-[11px] text-red-600 hover:bg-red-50">
                <Trash2 className="h-4 w-4" /> Remove
              </button>
            </div>

            {floorBelowName && (
              <div className="space-y-1">
                <button
                  onClick={() => { setMode(mode === 'underlay-align' ? 'select' : 'underlay-align'); onDone?.(); }}
                  className={`flex w-full items-center justify-center gap-1.5 rounded-md border py-1.5 text-xs hover:bg-muted ${mode === 'underlay-align' ? 'bg-secondary text-secondary-foreground' : ''}`}
                  title={`Line this plan up with ${floorBelowName}: click a corner on this plan, then the same corner on ${floorBelowName}. It only moves the plan; its scale stays as set.`}
                >
                  <Layers className="h-4 w-4" /> {mode === 'underlay-align' ? 'Done aligning' : `Align to ${floorBelowName}`}
                </button>
                {mode === 'underlay-align' && (
                  <p className="rounded bg-amber-50 px-2 py-1 text-[11px] leading-snug text-amber-900">
                    {[
                      'Click an outside corner on this floor’s plan.',
                      `Click the same corner on ${floorBelowName} (dashed outline). The plan moves into place.`,
                    ][alignStep || 0]}
                  </p>
                )}
              </div>
            )}

            <div className="text-[11px] text-muted-foreground leading-snug border-t pt-2">
              Tip: for tracing, set the snap to 1–6 in (Drawing Options → Grid Settings) or turn snap off, and use the Wall tool for odd shapes.
            </div>
          </>
        )}
    </div>
  );
}
