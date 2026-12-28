// Grid opacity: how strongly the canvas grid is drawn, 10–100 % (55, the
// slider's middle, by default). Kept per browser; the canvas redraws as the Settings slider
// moves (the change is announced with a window event).

const KEY = 'ccdraw.gridOpacity';
const EVENT = 'ccdraw-grid-opacity';
export const GRID_OPACITY_MIN = 10;
export const GRID_OPACITY_MAX = 100;
export const GRID_OPACITY_DEFAULT = 55; // the middle of the slider

export const getGridOpacity = () => {
  try {
    const v = Number(localStorage.getItem(KEY));
    if (localStorage.getItem(KEY) != null && Number.isFinite(v) && v >= GRID_OPACITY_MIN && v <= GRID_OPACITY_MAX) return v;
  } catch { /* storage off */ }
  return GRID_OPACITY_DEFAULT;
};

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
