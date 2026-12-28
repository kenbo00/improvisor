// SimpleModal: A small modal dialog that never locks the page (see below).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Minimal modal used by the plan-underlay dialogs. Deliberately not the Radix
 * Dialog: opening a Radix modal from a canvas pointer event (or while a
 * popover is closing) can leave `pointer-events: none` on <body>, which makes
 * the whole app look frozen. This one never touches <body>.
 *
 * movable: drag it by any part marked data-drag-handle (not its buttons or
 * boxes), and resize it from its bottom-right corner; width: its first width. storeKey: remember
 * where it was and its size, in this browser, for next time.
 */
// The dialog's remembered place and size (storeKey k), or null.
const readBox = (k) => { try { return k ? JSON.parse(localStorage.getItem(`improvisor.dlg.${k}`) || 'null') : null; } catch { return null; } };
// Remember the dialog's place and size for next time.
const saveBox = (k, b) => { try { if (k) localStorage.setItem(`improvisor.dlg.${k}`, JSON.stringify(b)); } catch { /* storage off */ } };

// The modal: a backdrop and a centred box in a portal; Esc or a click on
// the backdrop closes it.
export default function SimpleModal({ open, onClose, className = '', children, movable = false, storeKey = null, width = 820 }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null); // { x, y } once placed (movable only)
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  // Keep it on screen: inside the window, its title bar always reachable.
  const clamp = (x, y, el) => {
    const vw = window.innerWidth, vh = window.innerHeight;
    const w = el?.offsetWidth || 400;
    return { x: Math.max(8 - w + 120, Math.min(x, vw - 120)), y: Math.max(8, Math.min(y, vh - 60)) };
  };
  // Placed where it was last time (or centered), sized as it was.
  useLayoutEffect(() => {
    if (!open || !movable) { setPos(null); return; }
    const el = ref.current;
    if (!el) return;
    const saved = readBox(storeKey);
    el.style.width = `${Math.min(saved?.w || width, window.innerWidth - 16)}px`;
    if (saved?.h) el.style.height = `${Math.min(saved.h, window.innerHeight - 16)}px`;
    const r = el.getBoundingClientRect();
    const p = saved && Number.isFinite(saved.x)
      ? clamp(saved.x, saved.y, el)
      : { x: Math.max(8, (window.innerWidth - r.width) / 2), y: Math.max(8, (window.innerHeight - r.height) / 2) };
    setPos(p);
  }, [open, movable]); // eslint-disable-line react-hooks/exhaustive-deps
  // Remember a new size.
  useEffect(() => {
    if (!open || !movable || !storeKey || typeof ResizeObserver === 'undefined') return undefined;
    const el = ref.current;
    if (!el) return undefined;
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) { first = false; return; }
      const r = el.getBoundingClientRect();
      saveBox(storeKey, { ...(readBox(storeKey) || {}), w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, movable, storeKey]);

  if (!open) return null;
  // Drag the dialog by a data-drag-handle part (movable dialogs only).
  const onDragStart = (e) => {
    if (!movable || e.button !== 0) return;
    if (!e.target.closest('[data-drag-handle]') || e.target.closest('button, input, select, textarea, a, label')) return;
    const el = ref.current;
    const r = el.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    e.preventDefault();
    let last = null;
    const move = (ev) => { last = clamp(ev.clientX - dx, ev.clientY - dy, el); setPos(last); };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (last) saveBox(storeKey, { ...(readBox(storeKey) || {}), x: Math.round(last.x), y: Math.round(last.y) });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return createPortal(
    <div
      className={`fixed inset-0 z-[100] bg-black/50 ${movable ? '' : 'flex items-center justify-center p-4'}`}
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        onPointerDown={onDragStart}
        className={`w-full rounded-lg border bg-background p-5 shadow-xl ${className}`}
        style={movable ? {
          position: 'fixed', left: pos?.x ?? 0, top: pos?.y ?? 0, visibility: pos ? 'visible' : 'hidden',
          resize: 'both', overflow: 'auto', minWidth: 420, minHeight: 200, maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)',
        } : undefined}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
