import React from 'react';

// Eight-point compass rose for picking the building's orientation relative to
// true north. Each point is a selectable triangle; the selected point is
// outlined in the accent color. North is red, the other points alternate
// grey/white clockwise, with a yellow hexagon hub — matching the project
// reference. The chosen direction feeds the window solar-gain calc.
const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const POINT_COLORS = {
  N: '#FFFFFF',
  NE: '#808080',
  E: '#FFFFFF',
  SE: '#808080',
  S: '#FFFFFF',
  SW: '#808080',
  W: '#FFFFFF',
  NW: '#808080',
};

// Eight-point compass for picking which way the front of the house faces.
// readOnly: just shows the direction (no picking, plain cursor).
export default function Compass({ value, onChange, size = 104, readOnly = false }) {
  const cx = size / 2;
  const cy = size / 2;
  const Rtip = size * 0.44;        // tip radius
  const Rh = size * 0.14;          // hexagon hub radius (covers triangle bases)
  // Each point spans 45° so adjacent points meet at the hub edges.
  const halfWidth = (22.5 * Math.PI) / 180;

  // The triangle for compass point i (0 = N, clockwise in 45° steps).
  const pointAt = (i) => {
    const a = (i * 45 * Math.PI) / 180;
    const tip = { x: cx + Rtip * Math.sin(a), y: cy - Rtip * Math.cos(a) };
    const left = { x: cx + Rh * Math.sin(a - halfWidth), y: cy - Rh * Math.cos(a - halfWidth) };
    const right = { x: cx + Rh * Math.sin(a + halfWidth), y: cy - Rh * Math.cos(a + halfWidth) };
    return { tip, left, right };
  };

  const hexPts = Array.from({ length: 6 }, (_, k) => {
    const a = ((k * 60 + 30) * Math.PI) / 180;
    return `${cx + Rh * Math.cos(a)},${cy + Rh * Math.sin(a)}`;
  }).join(' ');

  return (
    <div className="flex flex-col items-center gap-0.5 p-0.5">
      <span className="text-[11px] font-bold leading-none text-black">N</span>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {DIRECTIONS.map((dir, i) => {
          const { tip, left, right } = pointAt(i);
          const selected = value === dir;
          return (
            <polygon
              key={dir}
              points={`${left.x},${left.y} ${tip.x},${tip.y} ${right.x},${right.y}`}
              fill={selected ? '#FF0000' : POINT_COLORS[dir]}
              stroke="#000000"
              strokeWidth={selected ? 1.5 : 1}
              style={{ cursor: readOnly ? 'inherit' : 'pointer' }}
              onClick={readOnly ? undefined : () => onChange?.(dir)}
            >
              <title>{dir}</title>
            </polygon>
          );
        })}
        <polygon points={hexPts} fill="#FFFF00" stroke="#000000" strokeWidth={1} pointerEvents="none" />
      </svg>
      <span className="text-[10px] font-semibold text-foreground">
        Facing: {value || '—'}
      </span>
    </div>
  );
}