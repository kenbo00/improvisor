// Where a movable window may go: never up under the site's top navigation bar,
// never off the bottom or the sides, so its title bar can always be grabbed.

/** The lowest a window's top edge may rise to, in viewport pixels. */
export function minDialogTop() {
  const nav = typeof document !== 'undefined' ? document.querySelector('[data-ccdraw-nav]') : null;
  const bottom = nav ? nav.getBoundingClientRect().bottom : 0;
  return Math.max(0, bottom) + 4;
}

/**
 * Clamp a window's top-left corner (viewport pixels) so its title bar stays
 * below the toolbar and on screen. width/height are the window's size.
 */
export function clampDialog(left, top, width = 0, height = 0) {
  const minTop = minDialogTop();
  const maxTop = Math.max(minTop, window.innerHeight - Math.min(height || 40, 40));
  const maxLeft = Math.max(0, window.innerWidth - Math.min(width || 60, 60));
  return {
    left: Math.max(Math.min(0, -width + 60), Math.min(left, maxLeft)),
    top: Math.max(minTop, Math.min(top, maxTop)),
  };
}

/** The bottom of the drawing canvas (viewport pixels): windows stay above it. */
export function canvasBottom() {
  const el = typeof document !== 'undefined' ? document.querySelector('[data-ccdraw-canvas]') : null;
  return el ? el.getBoundingClientRect().bottom : (typeof window !== 'undefined' ? window.innerHeight : 0);
}
