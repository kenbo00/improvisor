# Improvisor

Turn PDF floor plans into DXF files for Wrightsoft and CAD.

Import a PDF plan, set its scale, find the outside walls (Auto Boundary), click
each room (Auto Room), add windows and doors, and export an AutoCAD DXF (R12)
of each floor. Everything runs in the browser: there is no server, no account
and no database. Plans and drawings never leave the computer they're opened on.

Live at <https://improvisor.netlify.app> (Netlify builds every push to `main`).

## Working on it

    npm install
    npm run dev        # http://localhost:5173
    npm test           # unit tests (Node's built-in test runner)
    npm run lint       # ESLint: undefined names, unused code, React hook rules
    npm run build      # static site in dist/

Node 20.19 or newer (Netlify uses 22).

## How the code is laid out

| Path | What it is |
| --- | --- |
| `src/main.jsx` | Entry point: mounts the page. |
| `src/takeoff/Takeoff.jsx` | The page. Holds the whole drawing in React state (floors, rooms, windows and doors, dimensions, boundary, plan pictures), undo/redo, open/save, DXF export, and wires the components together. |
| `src/components/draw/DrawCanvas.jsx` | The SVG canvas and every pointer tool. It holds only the gesture in progress and reports changes through `on…` props. |
| `src/components/draw/DrawToolbar.jsx`, `MenuBar.jsx`, `ToolCard.jsx` | Menu bar, toolbar groups, and the row of tools for the picked category. |
| `src/components/draw/LayerManager.jsx` | The Floor Manager panel. |
| `src/components/draw/*Dialog.jsx` | Small dialogs (scale, grid, angles, windows and doors, PDF page picker). |
| `src/lib/autoRooms.js` | Reads the plan picture: Auto Boundary, Auto Room, windows and doors, room names from the PDF's text. |
| `src/lib/planUnderlay.js` | Loads PDFs (pdf.js) and images as the plan picture; scale and placement math. |
| `src/lib/dxfExport.js` | Writes the DXF. |
| `src/lib/drawingFile.js` | The `.ccdraw` file format (save, open, checks on opened files) and the crash-recovery copy kept in the browser. |
| `src/lib/drawingHelpers.js`, `polygonOps.js`, `geometry.js`, `cornerAngle.js` | Geometry helpers. |
| `src/components/ui/` | Generic UI pieces (buttons, dialogs, toasts) from shadcn/ui. |
| `test/` | Unit tests for the DXF export, file checks, stair trim and areas. |

Grid units: the drawing is stored in grid cells (`col`, `row`); the grid's
cell size in feet (`cellWidthFt`, `cellHeightFt`) turns cells into feet. The
DXF is written in inches.

## Security

- Plans are read in the browser with pdf.js (code from PDFs is not compiled,
  XFA forms are off) and never uploaded.
- Opened `.ccdraw` files are checked before anything loads: sizes, numbers and
  text lengths are limited, and only PNG, JPEG or WebP plan pictures are read
  back.
- `netlify.toml` sends a strict Content-Security-Policy (only the site's own
  scripts, no outside requests) and the usual security headers.
- Fonts are bundled, so the page makes no requests to other sites.

---

AutoCAD and DXF are trademarks of Autodesk, Inc. Wrightsoft is a trademark of
its owner. Improvisor is not affiliated with, sponsored by or endorsed by
Autodesk or Wrightsoft.
