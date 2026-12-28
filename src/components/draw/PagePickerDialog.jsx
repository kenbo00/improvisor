// PagePickerDialog: Pick which page of a PDF plan set to trace.
import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import SimpleModal from '@/components/draw/SimpleModal';
import { renderPdfPreview, closePdfPreviews } from '@/lib/planUnderlay';

// How long the pointer rests on a page before its big preview opens.
const HOVER_DELAY_MS = 200;

/**
 * Pick which page of a multi-page PDF to trace. Thumbnails fill in as they
 * render; pages whose printed title reads like a floor plan get a green
 * border and a "Floor plan" badge. Order stays by page number. Resting the
 * pointer on a page shows it large on the other half of the screen.
 */
export default function PagePickerDialog({ open, file, fileName, pages, pageCount, loading, currentPage, onPick, onCancel }) {
  const anyPlan = pages.some((p) => p.likelyPlan);
  // Hover preview: { page, thumb, side } while the pointer rests on a page.
  const [hover, setHover] = useState(null);
  const [bigSrc, setBigSrc] = useState({}); // page -> object URL
  const bigRef = useRef({});
  const timer = useRef(null);

  // Previews belong to one file: free them when it changes or the picker closes.
  useEffect(() => () => {
    Object.values(bigRef.current).forEach((u) => { try { URL.revokeObjectURL(u); } catch { /* ignore */ } });
    bigRef.current = {};
    setBigSrc({});
    setHover(null);
    closePdfPreviews();
  }, [file, open]);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Hovering a page for a moment shows a large preview beside the grid,
  // rendered once per page and kept until the picker closes.
  const enter = (p, e) => {
    clearTimeout(timer.current);
    const r = e.currentTarget.getBoundingClientRect();
    const side = r.left + r.width / 2 < window.innerWidth / 2 ? 'right' : 'left';
    timer.current = setTimeout(() => {
      setHover({ page: p.page, thumb: p.thumb, side });
      if (!file || bigRef.current[p.page]) return;
      bigRef.current[p.page] = 'pending';
      renderPdfPreview(file, p.page).then((url) => {
        bigRef.current[p.page] = url;
        setBigSrc((m) => ({ ...m, [p.page]: url }));
      }).catch(() => { delete bigRef.current[p.page]; });
    }, HOVER_DELAY_MS);
  };
  // Pointer left the page: cancel or hide the preview.
  const leave = () => { clearTimeout(timer.current); setHover(null); };
  // Load page n.
  const pick = (n) => { leave(); onPick(n); };

  return (
    <SimpleModal open={open} onClose={onCancel} className="max-w-4xl">
        <div className="mb-3 pr-8 relative">
          <h2 className="text-lg font-semibold">Which page has the floor plan?</h2>
          <button onClick={onCancel} className="absolute right-0 top-0 rounded px-2 text-xl leading-none text-muted-foreground hover:bg-muted" aria-label="Close">×</button>
          <p className="text-sm text-muted-foreground">
            {fileName}{pageCount ? ` · ${pageCount} pages` : ''}. Pick the dimensioned plan for this floor. You can load another page on each floor.
            {anyPlan && ' Pages marked "Floor plan" have a plan title on them.'}
          </p>
        </div>
        <div className="max-h-[65vh] overflow-y-auto grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 p-1">
          {pages.map((p) => (
            <button
              key={p.page}
              onClick={() => pick(p.page)}
              onMouseEnter={(e) => enter(p, e)}
              onMouseLeave={leave}
              className={`group relative flex flex-col rounded-lg border-2 bg-white p-1.5 text-left transition-colors hover:border-accent ${
                currentPage === p.page ? 'border-accent' : p.likelyPlan ? 'border-green-500' : 'border-border'
              }`}
            >
              <div className="aspect-[4/3] w-full flex items-center justify-center overflow-hidden bg-muted/30 rounded">
                <img src={p.thumb} alt={`Page ${p.page}`} className="max-h-full max-w-full object-contain" />
              </div>
              <div className="mt-1 flex items-center justify-between gap-1">
                <span className="text-xs font-semibold">Page {p.page}</span>
                {p.likelyPlan && <span className="text-[10px] font-bold uppercase rounded bg-green-100 text-green-800 px-1.5 py-0.5">Floor plan</span>}
              </div>
              {p.title && <span className="text-[10px] text-muted-foreground truncate" title={p.title}>{p.title}</span>}
            </button>
          ))}
          {loading && (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed aspect-[4/3] text-xs text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin" />
              {pageCount ? `Reading page ${pages.length + 1} of ${pageCount}…` : 'Opening PDF…'}
            </div>
          )}
        </div>
        {hover && (
          <div
            className={`pointer-events-none fixed top-[3vh] z-[1000] flex h-[94vh] w-[48vw] flex-col rounded-xl border-2 border-accent bg-white p-2 shadow-2xl ${hover.side === 'right' ? 'right-[1vw]' : 'left-[1vw]'}`}
          >
            <div className="mb-1 flex items-center justify-between px-1 text-sm font-semibold">
              <span>Page {hover.page}</span>
              <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
                {!bigSrc[hover.page] && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Click to import this page
              </span>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden">
              <img src={bigSrc[hover.page] || hover.thumb} alt={`Page ${hover.page}, enlarged`} className="max-h-full max-w-full object-contain" />
            </div>
          </div>
        )}
    </SimpleModal>
  );
}
