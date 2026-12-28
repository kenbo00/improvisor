/**
 * The large measurement card that follows the cursor while a boundary
 * dimension is placed or its endpoint is stretched, so the live length stays
 * readable at a glance.
 */
import React from 'react';

// A small label on the canvas showing a live distance.
export default function DistanceReadoutCard({ x, y, label }) {
  // Wide enough for the label (a length and an angle need more room).
  const w = Math.max(140, String(label).length * 15 + 28);
  return (
    <foreignObject
      x={x - w / 2} y={y - 26} width={w} height={48}
      style={{ overflow: 'visible', pointerEvents: 'none' }}
    >
      <div
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: w, height: 48, borderRadius: 8,
          background: 'hsl(var(--card))',
          border: '2px solid hsl(var(--accent))',
          boxShadow: '0 4px 12px rgba(0,0,0,0.18)',
          fontSize: 24, fontWeight: 800,
          color: 'hsl(var(--accent))',
          fontFamily: 'var(--font-heading)',
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </div>
    </foreignObject>
  );
}