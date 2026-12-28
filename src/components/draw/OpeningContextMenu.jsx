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

// Inline numeric editor for the door's U-value. Commits on Enter or blur so the
// flyout closing on mouse-leave still captures a typed value.
function UValueInput({ defaultValue, onCommit }) {
  const [val, setVal] = useState(String(defaultValue ?? ''));
  const inputRef = useRef(null);
  // This field only mounts once the user opens the flyout, so focusing it here
  // follows their action instead of an autoFocus attribute on a rendered input.
  useEffect(() => { inputRef.current?.focus(); }, []);
  // Apply the typed size if it is a positive number.
  const commit = () => {
    const n = Number.parseFloat(val);
    if (!Number.isNaN(Number(n)) && n > 0) onCommit(n);
  };
  return (
    <div className="px-3 py-2">
      <div className="mb-1 text-xs text-muted-foreground">Door U-Value</div>
      <input
        ref={inputRef}
        type="number"
        step="0.01"
        min="0"
        value={val}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') e.target.blur();
        }}
        onBlur={commit}
        className="w-24 rounded border bg-background px-2 py-1 text-sm outline-none focus:border-accent"
      />
    </div>
  );
}

/**
 * Right-click context menu for a placed door. "Swing Direction" and "Door
 * Type" expand into flyout submenus to the right; the current value in each
 * is checkmarked. Also offers Edit Size and Delete. Closes on outside
 * pointer-down or Escape.
 */
export default function OpeningContextMenu({ x, y, opening, onSetSwing, onSetDoorType, onSetUValue, onEditSize, onDelete, onClose }) {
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
          <SubmenuRow label={`U-Value (${opening?.uFactor != null ? opening.uFactor : 0.39})`}>
            <UValueInput defaultValue={opening?.uFactor != null ? opening.uFactor : 0.39} onCommit={onSetUValue} />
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