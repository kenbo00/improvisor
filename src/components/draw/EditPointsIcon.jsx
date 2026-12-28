// EditPointsIcon: Icon for the Edit Points tool.
import React from 'react';

/**
 * Edit Points icon: an open polygon of five square nodes. Solid lines form
 * the left, top, and bottom edges; dashed lines pull the two right-hand nodes
 * toward a central fifth node — communicating "grab a point to reshape".
 */
export default function EditPointsIcon({ className = '' }) {
  const nodes = [
    { x: 4, y: 4 },   // top-left
    { x: 4, y: 20 },  // bottom-left
    { x: 17, y: 4 },  // top-right
    { x: 17, y: 20 }, // bottom-right
    { x: 21, y: 12 }, // center pull node
  ];
  const s = 2.6;
  return (
    <svg viewBox="0 0 26 24" fill="none" className={className} aria-hidden="true">
      {/* solid edges: left vertical, top, bottom */}
      <line x1="4" y1="4" x2="4" y2="20" stroke="currentColor" strokeWidth="1.6" />
      <line x1="4" y1="4" x2="17" y2="4" stroke="currentColor" strokeWidth="1.6" />
      <line x1="4" y1="20" x2="17" y2="20" stroke="currentColor" strokeWidth="1.6" />
      {/* dashed pull lines to the center node */}
      <line x1="17" y1="4" x2="21" y2="12" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2.2 2" />
      <line x1="17" y1="20" x2="21" y2="12" stroke="currentColor" strokeWidth="1.4" strokeDasharray="2.2 2" />
      {/* nodes */}
      {nodes.map((n, i) => (
        <rect key={i} x={n.x - s / 2} y={n.y - s / 2} width={s} height={s} rx="0.4" fill="currentColor" />
      ))}
    </svg>
  );
}