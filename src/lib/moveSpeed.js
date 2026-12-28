// Movement speed: how fast the mouse wheel zooms and Ctrl/Space+drag pans
// the canvas. A setting from 1 (slowest) to 9 (fastest); 5, the middle, is
// the original speed. Kept per browser.

const KEY = 'improvisor.moveSpeed';
export const MOVE_SPEED_MIN = 1;
export const MOVE_SPEED_MAX = 9;
// The middle (5) is the original speed; a new user starts at 2, next to the
// slowest.
export const MOVE_SPEED_DEFAULT = 2;
const MOVE_SPEED_MIDDLE = 5;

// The saved speed (1–9), or the default.
export const getMoveSpeed = () => {
  try {
    const v = Number(localStorage.getItem(KEY));
    if (Number.isFinite(v) && v >= MOVE_SPEED_MIN && v <= MOVE_SPEED_MAX) return v;
  } catch { /* storage off */ }
  return MOVE_SPEED_DEFAULT;
};

// Save a new speed.
export const setMoveSpeed = (v) => {
  try { localStorage.setItem(KEY, String(v)); } catch { /* storage off */ }
};

// Multiplier for the setting: each step either side of the middle halves or
// doubles every two steps, so 1 → 1/4 speed, 5 → normal, 9 → 4×.
export const moveSpeedFactor = (v = getMoveSpeed()) => 2 ** ((v - MOVE_SPEED_MIDDLE) / 2);
