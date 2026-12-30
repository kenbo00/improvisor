// Plan underlay: load an architectural print, sketch or photo (PDF, PNG, JPG)
// as a faint background image on the canvas so rooms can be traced
// over it at the correct scale.
//
// Geometry is kept in FEET so it is independent of the grid's cell size:
//   xFt, yFt   – where the image's top-left corner sits on the canvas
//   ftPerPx    – real-world feet per rendered image pixel (set by calibration)
//   yScale     – extra stretch up and down (1 = even), for a scanned sheet
//
// PDF pages are rendered with pdf.js, bundled with the app and loaded the
// first time a PDF is opened (works offline; no CDN).

// Longest side of the rendered page, in pixels. Large enough to read small
// dimension text on a 24×36 print when zoomed in, small enough to stay light.
const MAX_RENDER_PX = 4000;

let pdfjsPromise = null;
// Load the PDF.js library once, on first use.
export const loadPdfJs = () => {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    }).catch((err) => {
      pdfjsPromise = null;
      throw new Error(`Could not load the PDF reader (${err?.message || 'unknown error'}). Save the page as a PNG/JPG and load that instead.`);
    });
  }
  return pdfjsPromise;
};

// The largest plan file opened (PDF or image). Real plan sets are a few to a
// few dozen MB; this stops a huge file from freezing the page.
const MAX_PLAN_BYTES = 150 * 1024 * 1024;

/**
 * Open a PDF with pdf.js, safely. The file stays in this browser (nothing is
 * uploaded). isEvalSupported: false keeps pdf.js from compiling code out of
 * a PDF's fonts, and XFA forms (which can carry scripts) are left off.
 * Returns pdf.js's loading task; `await task.promise` gives the document.
 */
export async function openPdf(file) {
  if (file?.size > MAX_PLAN_BYTES) throw new Error('That PDF is larger than 150 MB. Save just the plan pages as a smaller PDF and load that.');
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());
  return pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false });
}

// File type checks for the plan picker.
export const isPdfFile = (file) =>
  !!file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));

// The file is an image the browser can show.
export const isImageFile = (file) =>
  !!file && (/^image\/(png|jpe?g|webp|gif|bmp)$/i.test(file.type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || ''));

// type/quality: PNG for small thumbnails; full plan pages are kept as JPEG,
// which is several times smaller for line drawings at this resolution and is
// what gets embedded in a saved .ccdraw file.
const canvasToBlob = (canvas, type = 'image/png', quality) => new Promise((resolve, reject) => {
  canvas.toBlob((blob) => {
    if (!blob) { reject(new Error('Could not render the page.')); return; }
    resolve(blob);
  }, type, quality);
});
// A rendered canvas as an object URL (cheaper to hold than a data URL).
const canvasToObjectUrl = async (canvas) => URL.createObjectURL(await canvasToBlob(canvas));

// Pixel size of an image.
const imageSize = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve({ widthPx: img.naturalWidth, heightPx: img.naturalHeight });
  img.onerror = () => reject(new Error('Could not read that image.'));
  img.src = src;
});

/**
 * Render one page of a PDF (1-based) or load an image file.
 * Returns { src, blob, widthPx, heightPx, page, pageCount, ptsPerPx } where src
 * is an object URL (of blob) the caller must revoke (releaseUnderlay) when
 * replaced, and blob is the image data saved into a .ccdraw file.
 * ptsPerPx is PDF points (1/72 in on paper) per rendered pixel, so a print's
 * stated paper scale (e.g. 1/4" = 1'-0") can set the scale without clicking.
 */
export async function renderPlanFile(file, page = 1) {
  if (isPdfFile(file)) {
    const task = await openPdf(file);
    const doc = await task.promise;
    try {
      const pageCount = doc.numPages;
      const pageNo = Math.min(Math.max(1, page), pageCount);
      const pdfPage = await doc.getPage(pageNo);
      const base = pdfPage.getViewport({ scale: 1 });
      const scale = Math.min(4, MAX_RENDER_PX / Math.max(base.width, base.height));
      const viewport = pdfPage.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvasContext: ctx, viewport }).promise;
      const blob = await canvasToBlob(canvas, 'image/jpeg', 0.9);
      const src = URL.createObjectURL(blob);
      return { src, blob, widthPx: canvas.width, heightPx: canvas.height, page: pageNo, pageCount, ptsPerPx: 1 / scale };
    } finally {
      task.destroy();
    }
  }
  if (isImageFile(file)) {
    if (file.size > MAX_PLAN_BYTES) throw new Error('That image is larger than 150 MB. Save it smaller and load it again.');
    const src = URL.createObjectURL(file);
    try {
      const { widthPx, heightPx } = await imageSize(src);
      return { src, blob: file, widthPx, heightPx, page: 1, pageCount: 1, ptsPerPx: null };
    } catch (err) {
      URL.revokeObjectURL(src);
      throw err;
    }
  }
  throw new Error('Unsupported file. Load a PDF, PNG or JPG.');
}

// Free an underlay image's memory.
export const releaseUnderlay = (u) => {
  if (u?.src && u.src.startsWith('blob:')) {
    try { URL.revokeObjectURL(u.src); } catch { /* already released */ }
  }
};

// Sheet titles that usually mean a plan view worth tracing.
const PLAN_TITLE = /\b(?:(?:FIRST|SECOND|THIRD|MAIN|UPPER|LOWER|GROUND|BASEMENT|1ST|2ND|3RD)\s+(?:FLOOR|LEVEL)(?:\s+PLAN)?|FLOOR\s+PLANS?|BASEMENT\s+PLAN|(?:PROPOSED|EXISTING)\s+PLAN|LEVEL\s+\d+\s+PLAN|DIMENSION(?:ED)?\s+PLAN)\b/i;
// A cover sheet's drawing index lists every plan title, so it would match
// above; treat index / cover pages as not-a-plan.
const INDEX_PAGE = /\b(?:SHEET\s+INDEX|DRAWING\s+(?:INDEX|LIST)|LIST\s+OF\s+DRAWINGS|INDEX\s+OF\s+DRAWINGS|COVER\s+SHEET|TITLE\s+SHEET)\b/i;

/**
 * Thumbnails of every page of a PDF, for the page picker. Each page also gets
 * a guess at whether it is a floor plan, from the words printed on it.
 * onPage(entry) is called as each page finishes so the picker fills in live.
 * Returns { pageCount, pages: [{ page, thumb, likelyPlan, title }] }; release
 * the thumbs with releaseThumbs when the picker closes.
 */
export async function listPdfPages(file, { maxPages = 80, thumbPx = 220, onPage, isCancelled } = {}) {
  const task = await openPdf(file);
  const doc = await task.promise;
  try {
    const pageCount = doc.numPages;
    const pages = [];
    for (let n = 1; n <= Math.min(pageCount, maxPages); n++) {
      if (isCancelled?.()) break;
      // Give the browser a breath between pages so a big set never stalls it.
      await new Promise((r) => setTimeout(r, 0));
      const pdfPage = await doc.getPage(n);
      const base = pdfPage.getViewport({ scale: 1 });
      const viewport = pdfPage.getViewport({ scale: thumbPx / Math.max(base.width, base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await pdfPage.render({ canvasContext: ctx, viewport }).promise;
      const thumb = await canvasToObjectUrl(canvas);
      let text = '';
      try {
        const tc = await pdfPage.getTextContent();
        text = tc.items.map((i) => i.str).join(' ').replace(/\s+/g, ' ');
      } catch { /* scanned page: no text layer */ }
      const m = text.match(PLAN_TITLE);
      const likelyPlan = !!m && !INDEX_PAGE.test(text);
      const entry = { page: n, thumb, likelyPlan, title: m ? m[0].toUpperCase() : '' };
      pages.push(entry);
      onPage?.(entry, pageCount);
    }
    return { pageCount, pages };
  } finally {
    task.destroy();
  }
}

// Free the PDF page thumbnails.
export const releaseThumbs = (pages) => {
  (pages || []).forEach((p) => { try { URL.revokeObjectURL(p.thumb); } catch { /* ignore */ } });
};

/**
 * Initial placement before calibration: fit the image's width to ~90% of the
 * grid so the whole sheet is visible, 1 ft in from the top-left corner.
 */
export function initialPlacement({ widthPx }, gridWidthFt) {
  const ftPerPx = (gridWidthFt * 0.9) / Math.max(1, widthPx);
  return { xFt: 1, yFt: 1, ftPerPx };
}

/** Canvas feet → image pixel. */
export const ftToPx = (u, x, y) => ({ px: (x - u.xFt) / u.ftPerPx, py: (y - u.yFt) / (u.ftPerPx * (u.yScale || 1)) });

/**
 * Two-point calibration. a and b are canvas points in feet that the user
 * clicked on a known dimension; realFt is its true length. The image is
 * rescaled about point a, so a stays exactly where it was clicked.
 */
export function calibrateUnderlay(u, a, b, realFt) {
  const pa = ftToPx(u, a.x, a.y);
  const pb = ftToPx(u, b.x, b.y);
  // (A sheet stretched up and down keeps its stretch.)
  const ys = u.yScale || 1;
  const dPx = Math.hypot(pb.px - pa.px, (pb.py - pa.py) * ys);
  if (!(dPx > 0) || !(realFt > 0)) return u;
  const ftPerPx = realFt / dPx;
  return {
    ...u,
    ftPerPx,
    xFt: a.x - pa.px * ftPerPx,
    yFt: a.y - pa.py * ftPerPx * ys,
    calibrated: true,
  };
}

/**
 * Scale from the print's stated paper scale, for vector PDFs printed to a
 * standard architectural scale. inchesOnPaper : feetReal, e.g. 0.25 : 1 for
 * 1/4" = 1'-0". Keeps the image's top-left corner fixed.
 */
export function applyPaperScale(u, inchesOnPaper, feetReal) {
  if (!u?.ptsPerPx || !(inchesOnPaper > 0) || !(feetReal > 0)) return u;
  const inchesPerPx = u.ptsPerPx / 72;
  return { ...u, ftPerPx: inchesPerPx * (feetReal / inchesOnPaper), yScale: 1, calibrated: true };
}

// Common architectural scales: inches on paper per foot in reality.
export const PAPER_SCALES = [
  { label: '1/8" = 1\'-0"', inches: 0.125, feet: 1 },
  { label: '3/16" = 1\'-0"', inches: 0.1875, feet: 1 },
  { label: '1/4" = 1\'-0"', inches: 0.25, feet: 1 },
  { label: '3/8" = 1\'-0"', inches: 0.375, feet: 1 },
  { label: '1/2" = 1\'-0"', inches: 0.5, feet: 1 },
];

/** Grid size (cells) needed so the whole underlay fits, with a 2 ft margin. */
// The most grid cells the canvas grows to across (or down): 400, or as many
// as make 250 ft with small cells, up to the 1000 a drawing file holds.
export const maxGridCells = (cellFt) => Math.min(1000, Math.max(400, Math.ceil(250 / (cellFt || 1))));

export function gridToFit(u, cellWidthFt, cellHeightFt) {
  const rightFt = u.xFt + u.widthPx * u.ftPerPx + 2;
  const bottomFt = u.yFt + u.heightPx * u.ftPerPx * (u.yScale || 1) + 2;
  return {
    cols: Math.ceil(rightFt / cellWidthFt),
    rows: Math.ceil(bottomFt / cellHeightFt),
  };
}

/** Parse a length typed as 24, 24.5, 24' 6", 24'-6", 24-6 or 294" into feet. */
export function parseFeet(text) {
  const s = String(text || '').trim().replace(/[′’]/g, "'").replace(/[″”]/g, '"');
  if (!s) return null;
  let m = s.match(/^(\d+(?:\.\d+)?)\s*'?\s*[- ]?\s*(\d+(?:\.\d+)?)\s*"?$/);
  if (m && (s.includes("'") || s.includes('-') || /\s/.test(s))) {
    return Number(m[1]) + Number(m[2]) / 12;
  }
  m = s.match(/^(\d+(?:\.\d+)?)\s*"$/);
  if (m) return Number(m[1]) / 12;
  m = s.match(/^(\d+(?:\.\d+)?)\s*'?$/);
  if (m) return Number(m[1]);
  return null;
}

// A room length as typed, in feet. Feet.inches is read the way it's written
// on a plan: "10.3" is 10'-3" and "10.11" is 10'-11" (inches 0-11). Also
// 10'3", 10' 3", 10-3, 10'-3" and plain feet ("10"). Null when unreadable.
export function parseFtIn(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d+)\.(\d{1,2})$/);
  if (m) {
    const inch = Number(m[2]);
    return inch <= 11 ? Number(m[1]) + inch / 12 : null;
  }
  return parseFeet(s);
}

// Feet as feet-inches, e.g. 12.5 -> 12'-6".
export const fmtFeet = (ft) => {
  const totalIn = Math.round(ft * 12);
  return `${Math.floor(totalIn / 12)}'-${totalIn % 12}"`;
};

// The PDF last opened for big page previews, kept open while the page picker
// hovers over its pages so each preview needn't read the file again.
let previewDoc = null; // { file, task, docPromise }

/**
 * A large picture of one PDF page (longest side about px pixels), for the
 * page picker's hover preview. Returns an object URL; revoke it when done.
 */
export async function renderPdfPreview(file, page, px = 1600) {
  if (!previewDoc || previewDoc.file !== file) {
    closePdfPreviews();
    const task = await openPdf(file);
    previewDoc = { file, task, docPromise: task.promise };
  }
  const doc = await previewDoc.docPromise;
  const pdfPage = await doc.getPage(page);
  const base = pdfPage.getViewport({ scale: 1 });
  const viewport = pdfPage.getViewport({ scale: px / Math.max(base.width, base.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({ canvasContext: ctx, viewport }).promise;
  return URL.createObjectURL(await canvasToBlob(canvas, 'image/jpeg', 0.85));
}

// Close the PDF kept open for previews.
export function closePdfPreviews() {
  if (previewDoc) {
    try { previewDoc.task.destroy(); } catch { /* already closed */ }
    previewDoc = null;
  }
}
