// PlanQuickActions: Hide PDF / Remove PDF buttons on the canvas corner.
import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Trash2 } from 'lucide-react';

/**
 * Buttons on the canvas's top-right corner while a plan (PDF or image) is on
 * the floor: hide/show it, and remove it once the rooms are drawn. Remove asks
 * for a second click, since the plan can't be brought back with Undo.
 */
export default function PlanQuickActions({ underlay, onToggleVisible, onRemove }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);
  if (!underlay?.src) return null;
  const what = /\.pdf$/i.test(underlay.name || '') ? 'PDF' : 'plan';
  const btn = 'flex items-center gap-1.5 rounded-md border bg-white/95 px-2.5 py-1.5 text-xs font-semibold shadow-sm backdrop-blur hover:bg-muted';
  return (
    <div className="absolute right-6 top-6 z-10 flex gap-1.5" style={{ position: 'absolute', right: 24, top: 24, zIndex: 10 }}>
      <button type="button" onClick={onToggleVisible} className={btn} title={underlay.visible === false ? `Show the ${what} again` : `Hide the ${what} (it stays on this floor)`}>
        {underlay.visible === false ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
        {underlay.visible === false ? `Show ${what}` : `Hide ${what}`}
      </button>
      <button
        type="button"
        onClick={() => { if (armed) { setArmed(false); onRemove(); } else setArmed(true); }}
        className={`${btn} ${armed ? 'border-red-600 bg-red-600 text-white hover:bg-red-700' : 'text-red-600'}`}
        title={`Take the ${what} off this floor (the rooms stay)`}
      >
        <Trash2 className="h-3.5 w-3.5" />
        {armed ? 'Click again to remove' : `Remove ${what}`}
      </button>
    </div>
  );
}
