// CanvasScroller: The scrolling box around the canvas, with scrollbars that never disappear.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

const BAR = 14; // scroll bar thickness, px (matches .cc-scroll in index.css)

/**
 * The canvas's scroll box with scroll bars on all four sides: the usual ones
 * on the bottom and right, and matching ones on the top and left, all kept in
 * step (with each other, with panning and with zoom). All four always show,
 * even when the drawing fits (they're then empty tracks), so they never
 * vanish as the canvas or zoom changes.
 *
 * The child (the canvas SVG) must stay the scroll box's direct child: the
 * canvas pans and zooms by scrolling its parent element.
 */
export default function CanvasScroller({ className = '', boxClassName = '', children }) {
  const mainRef = useRef(null);
  const topRef = useRef(null);
  const leftRef = useRef(null);
  const [size, setSize] = useState({ sw: 0, sh: 0, cw: 0, ch: 0 });

  // Size the scroll bars to the canvas's scroll area.
  const measure = () => {
    const m = mainRef.current;
    if (!m) return;
    const next = { sw: m.scrollWidth, sh: m.scrollHeight, cw: m.clientWidth, ch: m.clientHeight };
    setSize((s) => (s.sw === next.sw && s.sh === next.sh && s.cw === next.cw && s.ch === next.ch ? s : next));
  };

  useLayoutEffect(measure);
  useEffect(() => {
    const m = mainRef.current;
    if (!m || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(m);
    if (m.firstElementChild) ro.observe(m.firstElementChild);
    return () => ro.disconnect();
  }, []);

  // Copy one bar's position to the others. Setting a bar to where it already
  // is fires nothing, so the copies can't echo back and fight a drag.
  const follow = (from) => {
    const m = mainRef.current, t = topRef.current, l = leftRef.current;
    if (!m || !t || !l) return;
    const put = (el, key, v) => { if (Math.abs(el[key] - v) >= 1) el[key] = v; };
    if (from === 'main') { put(t, 'scrollLeft', m.scrollLeft); put(l, 'scrollTop', m.scrollTop); }
    if (from === 'top') put(m, 'scrollLeft', t.scrollLeft);
    if (from === 'left') put(m, 'scrollTop', l.scrollTop);
  };

  // After a zoom or resize the main box may have moved: bring the copies along.
  useEffect(() => {
    const m = mainRef.current, t = topRef.current, l = leftRef.current;
    if (m && t && l) { t.scrollLeft = m.scrollLeft; l.scrollTop = m.scrollTop; }
  }, [size]);

  return (
    // overflowAnchor none: when the canvas stretches while a room is dragged,
    // the browser must not scroll the page to "keep its place", which would
    // slide the canvas under the pointer.
    <div className={`grid ${className}`} style={{ gridTemplateColumns: `${BAR}px minmax(0, 1fr)`, gridTemplateRows: `${BAR}px auto`, overflowAnchor: 'none' }}>
      <div />
      {/* Top: scrolls left and right. Stops short of the right-hand bar. */}
      <div
        ref={topRef}
        className="cc-scroll"
        style={{ overflowX: 'scroll', overflowY: 'hidden', height: BAR, width: size.cw || '100%' }}
        onScroll={() => follow('top')}
        aria-hidden
      >
        <div style={{ width: size.sw, height: 1 }} />
      </div>
      {/* Left: scrolls up and down. Stops short of the bottom bar. */}
      <div
        ref={leftRef}
        className="cc-scroll"
        style={{ overflowY: 'scroll', overflowX: 'hidden', width: BAR, height: size.ch || '100%', direction: 'rtl' }}
        onScroll={() => follow('left')}
        aria-hidden
      >
        <div style={{ height: size.sh, width: 1 }} />
      </div>
      <div ref={mainRef} data-ccdraw-canvas className={`cc-scroll ${boxClassName}`} style={{ overflow: 'scroll', overflowAnchor: 'none' }} onScroll={() => follow('main')}>
        {children}
      </div>
    </div>
  );
}
