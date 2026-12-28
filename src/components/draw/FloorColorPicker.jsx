// FloorColorPicker: The floor color swatch in the Floor Manager and its palette.
import React, { useState } from 'react';

// Standard floor color palette — distinct, CAD-friendly hues cycled across
// floors so each floor reads as its own layer on the canvas.
export const FLOOR_COLOR_PALETTE = [
  '#3b82f6', // blue
  '#ef4444', // red
  '#22c55e', // green
  '#f59e0b', // amber
  '#a855f7', // purple
  '#14b8a6', // teal
  '#ec4899', // pink
  '#6366f1', // indigo
  '#0ea5e9', // sky
  '#84cc16', // lime
];

// Small swatch button that opens a standard color palette popover. Lets the
// builder assign a distinct color to each floor so rooms on different floors
// are visually distinguishable. A dashed swatch clears the color (default).
export default function FloorColorPicker({ color, onChange }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative shrink-0">
      <button
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        className="w-3.5 h-3.5 rounded-full border shadow-sm shrink-0"
        style={{
          background: color || 'transparent',
          borderColor: color || 'hsl(var(--border))',
          borderWidth: 1,
          borderStyle: color ? 'solid' : 'dashed',
        }}
        title="Set floor color"
      />
      {open && (
        <>
          <button
            type="button"
            aria-label="Close color picker"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 w-full h-full cursor-default"
          />
          <div className="absolute z-20 mt-1 right-0 bg-white border border-border rounded-md shadow-lg p-1.5 grid grid-cols-5 gap-1">
            {FLOOR_COLOR_PALETTE.map((c) => (
              <button
                key={c}
                onClick={(e) => { e.stopPropagation(); onChange(c); setOpen(false); }}
                className="w-4 h-4 rounded-full border shadow-sm"
                style={{
                  background: c,
                  borderColor: c.toLowerCase() === (color || '').toLowerCase() ? 'hsl(var(--accent))' : c,
                  outline: c.toLowerCase() === (color || '').toLowerCase() ? '2px solid hsl(var(--accent))' : 'none',
                }}
                title={c}
              />
            ))}
            <button
              onClick={(e) => { e.stopPropagation(); onChange(null); setOpen(false); }}
              className="w-4 h-4 rounded-full border border-dashed border-border bg-white"
              title="Default"
            />
          </div>
        </>
      )}
    </div>
  );
}