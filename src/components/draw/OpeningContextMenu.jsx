/**
 * Right-click menu for a window or door: door swing, quick sizes, a custom
 * size, edit and delete.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Ruler, Trash2 } from 'lucide-react';

const SWINGS = [
  { id: 'top-left', label: 'Opening Top Left' },
  { id: 'top-right', label: 'Opening Top Right' },
  { id: 'bottom-left', label: 'Opening Bottom Left' },
  { id: 'bottom-right', label: 'Opening Bottom Right' },
];

const DOOR_TYPES = [
  { id: 'single', label: 'Single Door' },
  { id: 'double', label: 'Double Door' },
  { id: 'sliding', label: 'Sliding Door' },
  { id: 'garage', label: 'Garage Door' },
  { id: 'opening', label: 'Wall Opening' },
];

// A menu row that expands a flyout submenu to the right on hover (or click).
function SubmenuRow({ label, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted"
        onClick={() => setOpen((o) => !o)}
      >
        <span>{label}</span>
        <ChevronRight className="h-4 w-4 text-muted-foreground" />
      </button>
      {open && (
        <div className="absolute left-full top-0 min-w-[170px] rounded-md border bg-card py-1 text-sm shadow-lg">
          {children}
        </div>
      )}
    </div>
  );
}

// One choice in the menu, ticked when active.
function Option({ label, active, onClick }) {
  return (
    <button
      className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-muted"
      onClick={onClick}
    >
      <span>{label}</span>
      {active && <Check className="h-4 w-4 text-accent" />}
    </button>
  );
}


/**
 * Right-click context menu for a placed door. "Swing Direction" and "Door
 * Type" expand into flyout submenus to the right; the current value in each
 * is checkmarked. Also offers Edit Size and Delete. Closes on outside
 * pointer-down or Escape.
 */
export default function OpeningContextMenu({ x, y, opening, onSetSwing, onSetDoorType, onEditSize, onDelete, onClose }) {
  const ref = useRef(null);

  useEffect(() => {
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      className="fixed z-50 min-w-[180px] rounded-md border bg-card py-1 text-sm shadow-lg"
      style={{ left: x, top: y }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted"
        onClick={() => { onEditSize(); onClose(); }}
      >
        <Ruler className="h-4 w-4" /> Edit Size…
      </button>
      {opening?.type === 'door' && (
        <>
          <div className="my-1 border-t" />
          <SubmenuRow label="Swing Direction">
            {SWINGS.map((s) => (
              <Option key={s.id} label={s.label} active={opening?.swing === s.id} onClick={() => onSetSwing(s.id)} />
            ))}
          </SubmenuRow>
          <SubmenuRow label="Door Type">
            {DOOR_TYPES.map((d) => (
              <Option key={d.id} label={d.label} active={(opening?.doorType || 'single') === d.id} onClick={() => onSetDoorType(d.id)} />
            ))}
          </SubmenuRow>
        </>
      )}
      <div className="my-1 border-t" />
      <button
        className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-destructive hover:bg-muted"
        onClick={() => { onDelete(); onClose(); }}
      >
        <Trash2 className="h-4 w-4" /> Delete Door
      </button>
    </div>
  );
}