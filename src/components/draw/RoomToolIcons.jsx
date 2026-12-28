// RoomToolIcons: Small icons for the tool buttons (window, door, dimension, and more).
import React from 'react';

// Thin-line, technical/minimal icon set for the Room Tools menu — inspired by
// old CAD toolbar glyphs. Each accepts a className and inherits `currentColor`.
// 16×16 viewBox so they drop in at h-4 w-4.

const base = (children) => function Icon({ className }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth={1.4} strokeLinecap="square" strokeLinejoin="miter"
      className={className} shapeRendering="geometricPrecision">
      {children}
    </svg>
  );
};

// Room: a square footprint with a small corner tab (the classic "room w/
// closet" glyph), distinct from a plain square.
export const RoomIcon = base(
  <>
    <rect x="2.5" y="2.5" width="11" height="11" />
    <path d="M9.5 2.5 L13.5 2.5 L13.5 6.5" />
    <rect x="9.5" y="2.5" width="4" height="4" />
  </>
);

// Wall by Wall: an L-shaped block with a depth offset behind it — reading as
// walls assembled piece-by-piece rather than a single span. The back copy is
// filled muted to convey the layered depth.
export const WallByWallIcon = base(
  <>
    <path d="M4 4.5 L12 4.5 L12 6.5 L14 6.5 L14 13.5 L4 13.5 Z"
      fill="hsl(var(--muted-foreground))" fillOpacity={0.35} stroke="currentColor" />
    <path d="M2.5 6 L10 6 L10 8 L12 8 L12 14.5 L2.5 14.5 Z" />
  </>
);

// Window: a divided lite — outer frame with a vertical mullion and a sill tick.
export const WindowIcon = base(
  <>
    <rect x="2.5" y="3" width="11" height="10" />
    <path d="M8 3 L8 13 M2.5 8 L13.5 8" />
    <path d="M2 13.5 L14 13.5" />
  </>
);

// Door: plan-view swing — a wall opening with a leaf and a quarter swing arc.
export const DoorIcon = base(
  <>
    <path d="M2 5 L6 5 M10 5 L14 5" />
    <path d="M6 5 L6 11" />
    <path d="M6 11 A6 6 0 0 1 12 5" />
  </>
);
// Dimension: a measuring line with arrowheads and end ticks, as drawn on a
// plan.
export const DimensionIcon = base(
  <>
    <path d="M2 4.5 L2 11.5 M14 4.5 L14 11.5" />
    <path d="M2.5 8 L13.5 8" />
    <path d="M4.5 6.3 L2.6 8 L4.5 9.7 M11.5 6.3 L13.4 8 L11.5 9.7" strokeLinecap="round" strokeLinejoin="round" />
  </>
);

// Dimensions → Room: a dimensioned loop with a room square inside.
export const DimsToRoomIcon = base(
  <>
    <rect x="4.5" y="4.5" width="7" height="7" />
    <path d="M2 2.5 L14 2.5 M2 1.2 L2 3.8 M14 1.2 L14 3.8" />
    <path d="M2.5 2 L2.5 14 M1.2 14 L3.8 14" />
  </>
);

// Free dimension (toolbar): a dimension line drawn at an angle, end ticks
// square to it — any direction, one at a time.
export const FreeDimensionIcon = base(
  <>
    <path d="M3.2 12.8 L12.8 3.2" />
    <path d="M1.6 11.2 L4.8 14.4 M11.2 1.6 L14.4 4.8" />
    <path d="M3.2 10.2 L3.2 12.8 L5.8 12.8 M10.2 3.2 L12.8 3.2 L12.8 5.8" strokeLinecap="round" strokeLinejoin="round" />
  </>
);
