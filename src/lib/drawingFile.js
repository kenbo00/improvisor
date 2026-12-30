/**
 * drawingFile — the Improvisor drawing file (.ccdraw) and crash recovery.
 *
 * A drawing is saved to a file on the user's computer: where the browser
 * offers a save dialog the user picks the folder and later saves write back to
 * the same file; otherwise a copy is downloaded. Plan underlay images are
 * embedded in the file so a reopened drawing shows its prints again.
 *
 * Separately, the current drawing is kept in this browser (IndexedDB) a moment
 * after every change, so a refresh, crash or closed tab can be recovered.
 */

export const DRAW_FORMAT = 'ccdraw';
export const DRAW_VERSION = 1;
export const DRAW_EXTENSION = '.ccdraw';

const PICKER_TYPES = [
  { description: 'Improvisor drawing', accept: { 'application/json': [DRAW_EXTENSION] } },
];

const NOT_A_DRAWING = 'This file is not an Improvisor drawing (.ccdraw).';
const GEOMETRY_ERROR = 'This drawing contains geometry outside the supported limits and cannot be opened.';

// Limits for geometry read from a file, far above any real drawing, so a
// damaged or hostile file can't stall the drawing.
const MAX_ITEMS = 5000;
const MAX_POINTS = 2000;
const MAX_COORD = 5000;
const MAX_GRID = 1000;
// The largest drawing file read (plan images are embedded, so files can be
// tens of MB); and the longest name or label kept.
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const MAX_TEXT = 200;
// Embedded plan images: only these picture types are loaded back.
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp);base64,/;

// Value checks for validating an opened file.
const isNum = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD;
// A number, or missing.
const isOptNum = (v) => v === undefined || v === null || isNum(v);
// A plain object.
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// A short string, or missing.
const isOptText = (v) => v === undefined || v === null || (typeof v === 'string' && v.length <= MAX_TEXT);
// A plain { col, row } point.
const isPt = (p) => isObj(p) && isNum(p.col) && isNum(p.row);

// Reject a file whose geometry is malformed or absurdly large before any of it
// is loaded (a hand-edited or hostile file can't break the page).
function validateDrawing(d) {
  for (const k of ['rooms', 'openings', 'dimensions', 'angleDimensions', 'floors']) {
    if (d[k] !== undefined && (!Array.isArray(d[k]) || d[k].length > MAX_ITEMS)) throw new Error(GEOMETRY_ERROR);
  }
  for (const room of d.rooms || []) {
    if (!isObj(room)) throw new Error(GEOMETRY_ERROR);
    for (const k of ['col', 'row', 'w', 'h']) if (!isOptNum(room[k])) throw new Error(GEOMETRY_ERROR);
    if (!isOptText(room.label) || !isOptText(room.id)) throw new Error(GEOMETRY_ERROR);
    for (const list of [room.polyPts, room.parts]) {
      if (list == null) continue;
      if (!Array.isArray(list) || list.length > MAX_POINTS) throw new Error(GEOMETRY_ERROR);
      for (const p of list) {
        if (!isObj(p) || !isNum(p.col) || !isNum(p.row) || !isOptNum(p.w) || !isOptNum(p.h)) throw new Error(GEOMETRY_ERROR);
      }
    }
  }
  // Windows and doors: a wall number, a place along it (0–1) and a size.
  for (const o of d.openings || []) {
    if (!isObj(o) || !isOptText(o.id) || !isOptText(o.roomId) || !isOptText(o.type)) throw new Error(GEOMETRY_ERROR);
    for (const k of ['wallIdx', 't', 'width', 'height']) if (!isOptNum(o[k])) throw new Error(GEOMETRY_ERROR);
  }
  // Dimensions: two ends; angle dimensions: three points (or a room corner).
  for (const dim of d.dimensions || []) {
    if (!isObj(dim)) throw new Error(GEOMETRY_ERROR);
    for (const k of ['x1', 'y1', 'x2', 'y2']) if (!isOptNum(dim[k])) throw new Error(GEOMETRY_ERROR);
  }
  for (const a of d.angleDimensions || []) {
    if (!isObj(a) || !isOptNum(a.vertexIdx) || !isOptNum(a.r)) throw new Error(GEOMETRY_ERROR);
    for (const k of ['v', 'a', 'b']) if (a[k] != null && !isPt(a[k])) throw new Error(GEOMETRY_ERROR);
  }
  for (const f of d.floors || []) {
    if (!isObj(f) || !isOptText(f.id) || !isOptText(f.name) || !isOptText(f.color)) throw new Error(GEOMETRY_ERROR);
  }
  if (d.project != null) {
    if (!isObj(d.project)) throw new Error(GEOMETRY_ERROR);
    for (const v of Object.values(d.project)) if (!isOptText(v)) throw new Error(GEOMETRY_ERROR);
  }
  if (d.floorBoundaries != null) {
    if (!isObj(d.floorBoundaries)) throw new Error(GEOMETRY_ERROR);
    const lists = Object.values(d.floorBoundaries);
    if (lists.length > MAX_ITEMS) throw new Error(GEOMETRY_ERROR);
    for (const polys of lists) {
      if (!Array.isArray(polys) || polys.length > MAX_ITEMS) throw new Error(GEOMETRY_ERROR);
      for (const pts of polys) {
        if (!Array.isArray(pts) || pts.length > MAX_POINTS) throw new Error(GEOMETRY_ERROR);
        for (const p of pts) if (!isPt(p)) throw new Error(GEOMETRY_ERROR);
      }
    }
  }
  const g = d.grid || {};
  for (const k of ['gridCols', 'gridRows']) {
    if (g[k] != null && !(Number.isInteger(g[k]) && g[k] > 0 && g[k] <= MAX_GRID)) throw new Error(GEOMETRY_ERROR);
  }
  for (const k of ['cellWidthFt', 'cellHeightFt', 'snapWidthFt', 'snapHeightFt']) {
    if (g[k] != null && !(isNum(g[k]) && g[k] > 0)) throw new Error(GEOMETRY_ERROR);
  }
}

// A safe file name from the project name, e.g. "Smith House" -> "Smith-House.ccdraw".
export function suggestDrawingFileName(name) {
  const base = String(name || 'drawing')
    .trim()
    .replace(/[^a-z0-9\-_ ]/gi, '')
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'drawing';
  return `${base}${DRAW_EXTENSION}`;
}

// ── Underlay images ─────────────────────────────────────────────────────────

const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

// Turn a base64 data: URL (an embedded plan image) back into a Blob, without a
// network request (so the page's security policy can forbid data: fetches).
const dataUrlToBlob = (dataUrl) => {
  const comma = dataUrl.indexOf(',');
  const type = dataUrl.slice(5, dataUrl.indexOf(';'));
  const bin = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
};

// Underlay fields that describe placement and look, without the image itself.
const UNDERLAY_FIELDS = ['name', 'widthPx', 'heightPx', 'page', 'pageCount', 'ptsPerPx', 'ftPerPx', 'yScale', 'xFt', 'yFt', 'opacity', 'visible', 'calibrated'];
// Only the placement/look fields of an underlay.
const pickUnderlay = (u) => Object.fromEntries(UNDERLAY_FIELDS.filter((k) => u[k] !== undefined).map((k) => [k, u[k]]));

// ── Serialize / parse ───────────────────────────────────────────────────────

/** The text of a picked .ccdraw file, refusing one too large to be a drawing. */
export async function readDrawingText(file) {
  if (file?.size > MAX_FILE_BYTES) throw new Error('This file is too large to be an Improvisor drawing.');
  return file.text();
}

/**
 * Build the file text. `state` is the drawing snapshot from the page;
 * `state.underlays` maps floorId -> underlay object carrying its image `blob`.
 */
export async function serializeDrawing(state) {
  const underlays = {};
  for (const [floorId, u] of Object.entries(state.underlays || {})) {
    if (!u?.blob) continue;
    underlays[floorId] = { ...pickUnderlay(u), image: await blobToDataUrl(u.blob) };
  }
  return JSON.stringify({
    _format: DRAW_FORMAT,
    _version: DRAW_VERSION,
    _saved_at: new Date().toISOString(),
    drawing: { ...state.drawing, underlays },
  });
}

/** Parse file text into a drawing snapshot; underlay images come back as Blobs. */
export async function parseDrawing(text) {
  if (typeof text !== 'string' || text.length > MAX_FILE_BYTES) throw new Error(NOT_A_DRAWING);
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(NOT_A_DRAWING); }
  if (data?._format !== DRAW_FORMAT || !isObj(data.drawing)) throw new Error(NOT_A_DRAWING);
  if (Number(data._version) > DRAW_VERSION) {
    throw new Error('This drawing was saved by a newer version of Improvisor. Reload the page to update, then open it again.');
  }
  const d = data.drawing;
  validateDrawing(d);
  const underlays = {};
  for (const [floorId, u] of Object.entries(isObj(d.underlays) ? d.underlays : {})) {
    if (!isObj(u) || typeof u.image !== 'string' || !IMAGE_DATA_URL.test(u.image)) continue;
    try {
      underlays[floorId] = { ...pickUnderlay(u), blob: dataUrlToBlob(u.image) };
    } catch { /* a damaged image is dropped; the drawing still opens */ }
  }
  return { drawing: { ...d, underlays: undefined }, underlays, savedAt: data._saved_at || null };
}

// ── Disk ────────────────────────────────────────────────────────────────────

const isEmbedded = () => { try { return window.self !== window.top; } catch { return true; } };
// The browser can show a real Save dialog (not inside an embedded frame).
export const canUseSaveDialog = () =>
  typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function' && !isEmbedded();

/** Ask where to save. Returns a file handle, or null when the browser has no save dialog. */
export async function pickDrawingSaveHandle(fileName) {
  if (!canUseSaveDialog()) return null;
  try {
    return await window.showSaveFilePicker({ id: 'ccdraw-files', suggestedName: fileName, types: PICKER_TYPES, startIn: 'documents' });
  } catch (error) {
    if (error?.name === 'SecurityError') return null;
    throw error; // AbortError = the user cancelled
  }
}

// Write the file text through a file handle, asking for permission if needed.
export async function writeDrawingToHandle(handle, text) {
  if (typeof handle.queryPermission === 'function') {
    const ok = (await handle.queryPermission({ mode: 'readwrite' })) === 'granted'
      || (await handle.requestPermission({ mode: 'readwrite' })) === 'granted';
    if (!ok) throw new Error('Permission to write the file was not granted.');
  }
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
}

// Fallback save: download the file through the browser.
export function downloadDrawing(text, fileName) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** Let the user pick a .ccdraw file. Resolves { file, handle } or null if cancelled. */
export async function pickDrawingToOpen() {
  if (typeof window.showOpenFilePicker === 'function' && !isEmbedded()) {
    try {
      const [handle] = await window.showOpenFilePicker({ id: 'ccdraw-files', types: PICKER_TYPES, multiple: false });
      return { file: await handle.getFile(), handle };
    } catch (error) {
      if (error?.name === 'AbortError') return null;
      if (error?.name !== 'SecurityError') throw error;
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = `${DRAW_EXTENSION},application/json,.json`;
    input.onchange = () => resolve(input.files?.[0] ? { file: input.files[0], handle: null } : null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

// ── Recovery (IndexedDB) ────────────────────────────────────────────────────

// Recovery keeps one copy per drawing, keyed by the drawing's id (docId, saved
// in the file), so two tabs or two drawings never overwrite each other. Each
// copy also records the file it came from and whether it has changes that were
// never saved to that file.
const DB_NAME = 'improvisor-recovery';
const STORE = 'drafts';
// Key used by older versions, which kept a single copy.
const LEGACY_KEY = 'current';
// How many drawings' copies to keep (most recently changed first).
const MAX_COPIES = 5;

// A new random drawing id.
export const newDocId = () => `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Open (creating if needed) the IndexedDB store that holds the recovery copies.
function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Run one request against the recovery store and resolve with its result.
function tx(mode, run) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = run(t.objectStore(STORE));
    let out;
    req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => { db.close(); resolve(out); };
    t.onerror = () => { db.close(); reject(t.error); };
  }));
}

// Every stored copy as [key, record] pairs.
async function allCopies() {
  const keys = (await tx('readonly', (s) => s.getAllKeys())) || [];
  const vals = (await tx('readonly', (s) => s.getAll())) || [];
  return keys.map((k, i) => [k, vals[i]]).filter(([, v]) => v && v.drawing);
}

/**
 * Store the working drawing (underlay images kept as Blobs). Never throws.
 * meta: { docId, fileName, handle (file handle, when the browser has one),
 *         unsaved (true when it has changes not yet saved to the file) }.
 */
export async function saveRecovery(state, meta = {}) {
  try {
    const underlays = {};
    for (const [floorId, u] of Object.entries(state.underlays || {})) {
      if (u?.blob) underlays[floorId] = { ...pickUnderlay(u), blob: u.blob };
    }
    const docId = meta.docId || state.drawing?.docId || LEGACY_KEY;
    const rec = {
      drawing: state.drawing, underlays, savedAt: new Date().toISOString(),
      docId, fileName: meta.fileName || null, unsaved: meta.unsaved !== false,
    };
    try {
      await tx('readwrite', (s) => s.put({ ...rec, handle: meta.handle || null }, docId));
    } catch {
      // Some browsers can't store a file handle; keep the copy without it.
      await tx('readwrite', (s) => s.put(rec, docId));
    }
    // Keep only the most recently changed copies.
    const copies = await allCopies();
    copies.sort((a, b) => String(b[1].savedAt).localeCompare(String(a[1].savedAt)));
    for (const [k] of copies.slice(MAX_COPIES)) await tx('readwrite', (s) => s.delete(k));
  } catch { /* recovery is best-effort */ }
}

/** The recovery copies, most recently changed first (empty drawings left out). */
export async function listRecovery() {
  try {
    const copies = (await allCopies()).map(([, v]) => v)
      .filter((v) => (v.drawing.rooms?.length || 0) > 0 || Object.keys(v.underlays || {}).length > 0);
    return copies.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
  } catch { return []; }
}

/** Delete one drawing's copy, or every copy when no id is given. */
export async function clearRecovery(docId) {
  try {
    if (docId) {
      await tx('readwrite', (s) => s.delete(docId));
    } else {
      await tx('readwrite', (s) => s.clear());
    }
  } catch { /* ignore */ }
}

/**
 * Read a drawing back from a remembered file handle (asks the browser for
 * permission to read it if needed). Resolves the parsed drawing, or null when
 * the file can't be read.
 */
export async function readDrawingFromHandle(handle) {
  try {
    if (!handle || typeof handle.getFile !== 'function') return null;
    if (typeof handle.queryPermission === 'function') {
      const ok = (await handle.queryPermission({ mode: 'read' })) === 'granted'
        || (await handle.requestPermission({ mode: 'read' })) === 'granted';
      if (!ok) return null;
    }
    const file = await handle.getFile();
    return { ...(await parseDrawing(await readDrawingText(file))), fileName: file.name };
  } catch { return null; }
}

// ── Recent files (IndexedDB) ────────────────────────────────────────────────

// The last few drawing files saved or opened in this browser, with the file
// handle where the browser gives one, so the start screen can reopen them.
const RECENT_DB = 'improvisor-recent';
const RECENT_STORE = 'files';
const MAX_RECENT = 5;

// The recent-files database (file names and, where the browser allows,
// handles to reopen them without a picker).
function openRecentDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(RECENT_DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(RECENT_STORE)) req.result.createObjectStore(RECENT_STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
// Run one request on the recent-files store and resolve its result.
function recentTx(mode, run) {
  return openRecentDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(RECENT_STORE, mode);
    const req = run(t.objectStore(RECENT_STORE));
    let out;
    req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => { db.close(); resolve(out); };
    t.onerror = () => { db.close(); reject(t.error); };
  }));
}

/** The recent files, newest first: [{ key, fileName, projectName, at, handle }]. */
export async function listRecentFiles() {
  try {
    const keys = (await recentTx('readonly', (s) => s.getAllKeys())) || [];
    const vals = (await recentTx('readonly', (s) => s.getAll())) || [];
    return keys.map((key, i) => ({ key, ...vals[i] })).filter((r) => r.fileName)
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  } catch { return []; }
}

/**
 * Note a file just saved or opened. The same file (by handle, or by name
 * when there's no handle) moves to the top. Never throws.
 */
export async function noteRecentFile({ fileName, projectName = '', handle = null }) {
  if (!fileName) return;
  try {
    const list = await listRecentFiles();
    let same = null;
    for (const r of list) {
      if (handle && r.handle && typeof handle.isSameEntry === 'function') {
        try { if (await handle.isSameEntry(r.handle)) { same = r; break; } } catch { /* ignore */ }
      } else if (!handle && !r.handle && r.fileName === fileName) { same = r; break; }
    }
    const key = same?.key || `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const rec = { fileName, projectName, at: new Date().toISOString() };
    try { await recentTx('readwrite', (s) => s.put({ ...rec, handle }, key)); } catch { await recentTx('readwrite', (s) => s.put(rec, key)); }
    const all = await listRecentFiles();
    for (const r of all.slice(MAX_RECENT)) await recentTx('readwrite', (s) => s.delete(r.key));
  } catch { /* best effort */ }
}

/** Forget one recent file (it couldn't be opened). */
export async function forgetRecentFile(key) {
  try { await recentTx('readwrite', (s) => s.delete(key)); } catch { /* ignore */ }
}
