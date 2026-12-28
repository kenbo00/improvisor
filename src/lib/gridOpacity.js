// Grid opacity: how strongly the canvas grid is drawn, 10–100 % (55, the
// slider's middle, by default). Kept per browser; the canvas redraws as the Settings slider
// moves (the change is announced with a window event).

const KEY = 'improvisor.gridOpacity';
const EVENT = 'improvisor-grid-opacity';
export const GRID_OPACITY_MIN = 10;
export const GRID_OPACITY_MAX = 100;
export const GRID_OPACITY_DEFAULT = 55; // the middle of the slider

// The saved opacity, or the default when none (or a bad value) is stored.
export const getGridOpacity = () => {
  try {
    const v = Number(localStorage.getItem(KEY));
    if (localStorage.getItem(KEY) != null && Number.isFinite(v) && v >= GRID_OPACITY_MIN && v <= GRID_OPACITY_MAX) return v;
  } catch { /* storage off */ }
  return GRID_OPACITY_DEFAULT;
};

// Save a new opacity and tell the canvas to redraw.
export const setGridOpacity = (v) => {
  try { localStorage.setItem(KEY, String(v)); } catch { /* storage off */ }
  try { window.dispatchEvent(new CustomEvent(EVENT, { detail: v })); } catch { /* old browser */ }
};

// Call fn(value) whenever the setting changes; returns the unsubscribe.
export const onGridOpacityChange = (fn) => {
  const h = (e) => fn(e.detail);
  window.addEventListener(EVENT, h);
  return () => window.removeEventListener(EVENT, h);
};
