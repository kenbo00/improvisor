// Dimension angle snap: the step, in degrees (1 to 5), a free dimension turns
// in while it's dragged. Kept per browser.

const KEY = 'improvisor.dimAngleStep';
export const ANGLE_STEP_MIN = 1;
export const ANGLE_STEP_MAX = 5;
export const ANGLE_STEP_DEFAULT = 5;

// The saved step in degrees, or the default.
export const getAngleStep = () => {
  try {
    const v = Number(localStorage.getItem(KEY));
    if (Number.isFinite(v) && v >= ANGLE_STEP_MIN && v <= ANGLE_STEP_MAX) return v;
  } catch { /* storage off */ }
  return ANGLE_STEP_DEFAULT;
};

// Save a new step.
export const setAngleStep = (v) => {
  try { localStorage.setItem(KEY, String(v)); } catch { /* storage off */ }
};
