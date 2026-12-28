// MenuBar: The File / Edit / View / Tools / Help menu bar (keyboard friendly).
import React, { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';

/**
 * Desktop-style menu bar (File, Edit, View, …).
 *
 * menus: [{ id, label, items: [item] }]
 * item:  { label, onClick, shortcut, disabled, checked, box, keepOpen, icon }  (box: draw a checkbox)
 *        | { separator: true }
 *        | { heading: 'Text' }
 *
 * Click a menu to open it; while one is open, pointing at another switches to
 * it. Clicking an item runs it and closes the menu. Escape or a click outside
 * closes it; arrow keys move between items and menus.
 */
export default function MenuBar({ menus }) {
  const [openId, setOpenId] = useState(null);
  const [active, setActive] = useState(-1);
  const barRef = useRef(null);

  useEffect(() => {
    if (!openId) return undefined;
    const onDown = (e) => { if (barRef.current && !barRef.current.contains(e.target)) setOpenId(null); };
    const onKey = (e) => {
      const menu = menus.find((m) => m.id === openId);
      if (!menu) return;
      const usable = menu.items.map((it, i) => (it.separator || it.heading || it.disabled ? -1 : i)).filter((i) => i >= 0);
      if (e.key === 'Escape') { e.preventDefault(); setOpenId(null); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!usable.length) return;
        const at = usable.indexOf(active);
        const next = e.key === 'ArrowDown' ? usable[(at + 1) % usable.length] : usable[(at - 1 + usable.length) % usable.length];
        setActive(next);
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const i = menus.findIndex((m) => m.id === openId);
        const n = menus[(i + (e.key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length];
        setOpenId(n.id); setActive(-1);
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        const it = menu.items[active];
        setOpenId(null);
        it?.onClick?.();
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey, true); };
  }, [openId, active, menus]);

  // Run a menu item and close the menu (checkbox items marked keepOpen leave
  // it open, so several can be ticked in a row).
  const run = (it) => { if (it.disabled) return; if (!it.keepOpen) setOpenId(null); it.onClick?.(); };

  return (
    <div ref={barRef} role="menubar" className="flex items-center gap-0.5 text-sm select-none">
      {menus.map((m) => {
        const open = openId === m.id;
        return (
          <div key={m.id} className="relative">
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => { setOpenId(open ? null : m.id); setActive(-1); }}
              onPointerEnter={() => { if (openId && !open) { setOpenId(m.id); setActive(-1); } }}
              className={`rounded px-2.5 py-1 font-medium transition-colors ${open ? 'bg-secondary text-secondary-foreground' : 'text-foreground hover:bg-muted'}`}
            >
              {m.label}
            </button>
            {open && (
              <div role="menu" aria-label={m.label} style={{ zIndex: 70 }} className="absolute left-0 top-full mt-1 min-w-[15rem] rounded-md border bg-white py-1 shadow-lg">
                {m.items.map((it, i) => {
                  if (it.separator) return <div key={`s${i}`} className="my-1 h-px bg-border" />;
                  if (it.heading) return <div key={`h${i}`} className="px-3 pb-0.5 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{it.heading}</div>;
                  const Icon = it.icon;
                  return (
                    <button
                      key={it.label}
                      type="button"
                      role={it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                      aria-checked={it.checked !== undefined ? !!it.checked : undefined}
                      aria-disabled={it.disabled || undefined}
                      onClick={() => run(it)}
                      onPointerEnter={() => setActive(i)}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${
                        it.disabled ? 'cursor-default text-muted-foreground/50' : active === i ? 'bg-muted' : ''
                      }`}
                    >
                      <span className="flex w-4 shrink-0 justify-center">
                        {it.box ? (
                          <span className={`flex h-4 w-4 items-center justify-center rounded border ${it.checked ? 'border-secondary bg-secondary text-secondary-foreground' : 'border-muted-foreground/40 bg-white'}`}>
                            {it.checked && <Check className="h-3 w-3" />}
                          </span>
                        ) : it.checked ? <Check className="h-3.5 w-3.5" /> : Icon ? <Icon className="h-3.5 w-3.5 text-muted-foreground" /> : null}
                      </span>
                      <span className="flex-1 whitespace-nowrap">{it.label}</span>
                      {it.shortcut && <span className="ml-6 whitespace-nowrap text-xs text-muted-foreground">{it.shortcut}</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
