/**
 * App color schemes.
 *
 * Every palette is three HSL anchors — primary (the menu bar, headers and
 * primary buttons), secondary (icons, highlights) and accent (calls to action).
 * The remaining design tokens (sidebar/menu tones, rings, charts) are derived
 * from them, so a palette is a few numbers rather than a hand-tuned theme.
 *
 * The choice is applied by writing the tokens onto <html> as inline custom
 * properties: inline values beat both the :root and .dark rules in index.css,
 * so a chosen scheme wins everywhere without touching the stylesheet.
 */
const STORAGE_KEY = 'cc-theme-v1';

export const PALETTES = [
  { id: 'custom-comfort', name: 'Custom Comfort', primary: [213, 72, 20], secondary: [211, 60, 48], accent: [207, 90, 54] },
  { id: 'midnight', name: 'Midnight Blue', primary: [222, 65, 20], secondary: [220, 55, 45], accent: [205, 90, 58] },
  { id: 'ocean', name: 'Ocean', primary: [200, 75, 22], secondary: [200, 65, 42], accent: [190, 85, 50] },
  { id: 'steel', name: 'Steel', primary: [215, 28, 26], secondary: [215, 22, 45], accent: [200, 65, 55] },
  { id: 'graphite', name: 'Graphite', primary: [220, 12, 18], secondary: [220, 10, 40], accent: [210, 18, 58] },
  { id: 'charcoal', name: 'Charcoal & Copper', primary: [20, 12, 18], secondary: [22, 60, 42], accent: [30, 85, 55] },
  { id: 'forest', name: 'Forest', primary: [152, 45, 20], secondary: [152, 45, 36], accent: [145, 65, 45] },
  { id: 'emerald', name: 'Emerald', primary: [160, 55, 22], secondary: [160, 50, 38], accent: [150, 70, 45] },
  { id: 'teal', name: 'Teal', primary: [185, 60, 20], secondary: [185, 55, 36], accent: [180, 68, 45] },
  { id: 'mint', name: 'Mint', primary: [168, 40, 24], secondary: [168, 45, 42], accent: [160, 62, 50] },
  { id: 'indigo', name: 'Indigo', primary: [245, 55, 26], secondary: [245, 48, 48], accent: [255, 80, 62] },
  { id: 'violet', name: 'Violet', primary: [270, 48, 28], secondary: [270, 48, 48], accent: [280, 75, 60] },
  { id: 'plum', name: 'Plum', primary: [310, 42, 24], secondary: [310, 42, 44], accent: [320, 65, 56] },
  { id: 'rose', name: 'Rose', primary: [340, 52, 28], secondary: [340, 52, 46], accent: [345, 75, 58] },
  { id: 'crimson', name: 'Crimson', primary: [352, 62, 28], secondary: [352, 58, 44], accent: [355, 80, 55] },
  { id: 'brick', name: 'Brick', primary: [10, 58, 28], secondary: [10, 52, 44], accent: [15, 75, 55] },
  { id: 'sunset', name: 'Sunset', primary: [22, 70, 34], secondary: [22, 68, 48], accent: [35, 90, 55] },
  { id: 'amber', name: 'Amber', primary: [35, 75, 30], secondary: [35, 72, 44], accent: [45, 95, 52] },
  { id: 'bronze', name: 'Bronze', primary: [32, 42, 26], secondary: [32, 40, 42], accent: [38, 62, 52] },
  { id: 'olive', name: 'Olive', primary: [80, 40, 24], secondary: [80, 38, 38], accent: [90, 55, 45] },
];

export const DEFAULT_PALETTE_ID = PALETTES[0].id;

// An [h, s, l] colour as a CSS variable value.
export const hsl = ([h, s, l]) => `${h} ${s}% ${l}%`;
// Nudge a colour lighter/darker and/or more/less saturated, clamped to valid HSL.
const shift = ([h, s, l], dl = 0, ds = 0) => [h, Math.min(100, Math.max(0, s + ds)), Math.min(96, Math.max(4, l + dl))];

// A palette by id (the first one when the id is unknown).
export function getPalette(id) {
  return PALETTES.find((p) => p.id === id) || PALETTES[0];
}

// Apply a palette by setting the app's colour CSS variables.
export function applyTheme(id) {
  const palette = getPalette(id);
  const root = document.documentElement;
  const { primary, secondary, accent } = palette;
  // Set one CSS variable on the document.
  const set = (token, value) => root.style.setProperty(token, value);

  set('--primary', hsl(primary));
  set('--primary-foreground', '0 0% 100%');
  set('--secondary', hsl(secondary));
  set('--secondary-foreground', '0 0% 100%');
  set('--accent', hsl(accent));
  set('--accent-foreground', '0 0% 100%');
  set('--ring', hsl(primary));

  // Menu bar / sidebar tones derived from the primary colour.
  set('--sidebar-background', hsl(shift(primary, -6)));
  set('--sidebar-foreground', '210 20% 94%');
  set('--sidebar-primary', hsl(accent));
  set('--sidebar-primary-foreground', '0 0% 100%');
  set('--sidebar-accent', hsl(shift(primary, 10, -6)));
  set('--sidebar-accent-foreground', '210 20% 94%');
  set('--sidebar-border', hsl(shift(primary, 16, -8)));
  set('--sidebar-ring', hsl(accent));

  set('--chart-1', hsl(primary));
  set('--chart-2', hsl(secondary));
  set('--chart-3', hsl(accent));
  set('--chart-4', hsl(shift(accent, 14, -10)));
  set('--chart-5', hsl(shift(secondary, 22, -10)));
}

// The colour scheme saved in this browser.
export function loadThemeId() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && PALETTES.some((p) => p.id === stored)) return stored;
  } catch { /* storage unavailable */ }
  return DEFAULT_PALETTE_ID;
}

// Remember the chosen colour scheme in this browser.
export function saveThemeId(id) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch { /* storage unavailable */ }
}