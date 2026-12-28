// RoomLabelEditor: Rename a room right on the canvas.
import React, { useEffect, useRef } from 'react';

/**
 * Inline editor for a room's name, rendered inside the floor-plan SVG.
 * It only appears after the user clicks the room label, so it focuses itself
 * on mount (in response to that action) instead of relying on autofocus.
 * Enter or blur commits the new name; Escape cancels.
 */
export default function RoomLabelEditor({ label, x, y, width, height, fontSize = 24, onRename, onDone }) {
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  return (
    <foreignObject x={x} y={y} width={width} height={height} style={{ overflow: 'visible' }}>
      <input
        ref={inputRef}
        defaultValue={label}
        onFocus={(e) => e.target.select()}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { onRename?.(e.target.value); onDone?.(); }
          else if (e.key === 'Escape') { onDone?.(); }
        }}
        onBlur={(e) => { onRename?.(e.target.value); onDone?.(); }}
        style={{
          width: '100%', height: '100%', fontSize, fontWeight: 600, textAlign: 'center',
          border: '2px solid hsl(var(--accent))', borderRadius: 6, outline: 'none',
          padding: '2px 6px', background: 'hsl(var(--card))', color: 'hsl(var(--foreground))',
        }}
      />
    </foreignObject>
  );
}