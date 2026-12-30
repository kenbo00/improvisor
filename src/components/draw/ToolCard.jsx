// ToolCard: The row of tools under the toolbar for the picked category.
import React, { useState } from 'react';
import {
  Layers, Minus, Ruler, FileImage, House, SquarePen,
  SquareDashed, Spline, SquarePlus, Trash2, Wand2, Footprints, Lasso, Info, TriangleRight, ScanLine, DoorOpen, FileText, ChevronRight,
} from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { RoomIcon, WallByWallIcon, WindowIcon, DoorIcon, DimensionIcon, DimsToRoomIcon } from '@/components/draw/RoomToolIcons';

import EditPointsIcon from '@/components/draw/EditPointsIcon';
import { UnderlayPanel } from '@/components/draw/UnderlayMenu';

// Angle tile icon: two sides meeting at a corner with an arc between them.
function AngleIcon(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M4 20 L20 20" />
      <path d="M4 20 L16 6" />
      <path d="M11 20 A7 7 0 0 0 8.6 14.7" />
    </svg>
  );
}

// The tool card: shows the tools of the category picked in the top bar, as a
// row of icon tiles under the toolbar, and stays until another category is
// picked.

// The work goes in steps, left to right in the toolbar: each step's tools
// show in the tool card, with a Next button to the step after. Measure sits
// apart from the steps.
export const TOOL_CATEGORIES = [
  { id: 'plan', label: 'Plan', step: 1, icon: FileImage },
  { id: 'boundary', label: 'Outline', step: 2, icon: SquareDashed },
  { id: 'draw', label: 'Rooms', step: 3, icon: House },
  { id: 'openings', label: 'Windows & Doors', step: 4, icon: DoorOpen },
  { id: 'export', label: 'Export', step: 5, icon: FileText },
  { id: 'measure', label: 'Measure', icon: Ruler },
];
export const STEP_CATEGORIES = TOOL_CATEGORIES.filter((c) => c.step);

// Row layout (the tools in a strip under the toolbar) or the stacked card.
const RowLayout = React.createContext(false);

// One tool button in the card's grid.
function Tile({ icon: Icon, image, label, active = false, disabled = false, onClick, title }) {
  const row = React.useContext(RowLayout);
  if (row) {
    return (
      <button type="button" onClick={disabled ? undefined : onClick} disabled={disabled} title={title || label}
        className={`flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 py-1 text-[12px] leading-none transition-colors ${
          active ? 'border-secondary bg-secondary text-secondary-foreground'
            : disabled ? 'opacity-40 cursor-not-allowed' : 'bg-white hover:bg-muted text-foreground'}`}>
        {image ? <img src={image} alt="" className="h-4 w-5 object-contain" /> : Icon ? <Icon className="h-4 w-4" /> : null}
        <span>{label}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      title={title || label}
      className={`flex flex-col items-center justify-center gap-1 rounded-md border px-1 py-2 text-[11px] leading-tight text-center transition-colors ${
        active
          ? 'border-secondary bg-secondary text-secondary-foreground'
          : disabled
            ? 'opacity-40 cursor-not-allowed'
            : 'bg-white hover:bg-muted text-foreground'
      }`}
    >
      {image
        ? <img src={image} alt="" className="h-6 w-8 object-contain" />
        : Icon ? <Icon className="h-5 w-5" /> : null}
      <span>{label}</span>
    </button>
  );
}

// Three-column grid of tiles, and the hint text under them.
const Grid = ({ children }) => {
  const row = React.useContext(RowLayout);
  return <div className={row ? 'flex shrink-0 items-center gap-1' : 'grid grid-cols-3 gap-1.5'}>{children}</div>;
};
// How-to text for each category, shown in a dialog from the card's (i) button
// so the card itself stays small. Each entry is [tool, how to use it].
const HELP = {
  boundary: [
    ['Auto Boundary', 'Click the building on the plan (inside or just outside it); its outside walls become the boundary.'],
    ['Boundary Box', 'Before there is a boundary: drag a rectangle around the whole floor.'],
    ['Boundary Walls', 'Before there is a boundary: click each outside corner, then the first corner again.'],
    ['Leftover → Rooms', 'Makes the unassigned parts of the boundary into rooms. Click one unassigned area first to make just that one a room; press Delete on it if it isn\'t part of the house.'],
    ['Edit Boundary', 'Any boundary (Auto Boundary, Box or Walls) can be adjusted: pick Edit Boundary, then drag its dark corner squares, or the white squares mid-side to move a whole side.'],
    ['Inner Box / Inner Walls', 'Once the outside boundary is set, Boundary Box and Boundary Walls become Inner Box and Inner Walls: trace one room at a time, as a rectangle or corner by corner. They show as orange dashed outlines and can be stretched, moved or deleted like rooms; they never change the outside boundary. Auto Scan turns each into its room, named from the plan, with its windows and doors, and reads the rest of the floor around them. To redo the outside boundary, use Auto Boundary again or Remove Boundary first.'],
    ['Next', 'Once the boundary is set, draw the rooms with the Draw tools; they snap to it and take their space out of it.'],
  ],
  draw: [
    ['Room', 'Drag corner to corner, or type a size and click where it goes. Drawn over a room, it asks whether to cut it out of that room.'],
    ['Wall by Wall', 'Click each corner, then the first corner again. Drawn over a room, it asks whether to cut it out of that room.'],
    ['Window / Door', 'Drag a box around one on the plan to size it from the plan, or click an outside wall.'],
    ['Auto Scan', 'Finds every room inside the boundary in one go, as rectangles (an L-shaped room comes out as two). Then add windows and doors with Auto Openings. Rooms you already drew stay as they are. Then stretch walls to fit, Combine the pieces of a room, Delete or Undo.'],
    ['Auto Room', 'Click inside a room on the plan and it fills out to the walls, or drag a box around an open area.'],
    ['Auto Outline', 'For an odd-shaped room: click roughly around its corners, then the first corner again; the room is read from the plan inside your outline.'],
    ['Auto Stairs', 'Like Auto Room, for a stairway: click it or box it. Treads are drawn every 12".'],
    ['Combine', 'Click a room, Ctrl+click the rooms beside it, then Combine: they become one room and the walls between them go. Works on any shape, including rooms from Auto Room. Undo splits them again.'],
    ['Tip', 'Trace the floor with Boundary first and rooms will fill it in. Esc cancels.'],
    ['Edit Points', 'Drag a room\'s corners or walls.'],
    ['Subtract', 'Ctrl+click rooms; the later ones are cut out of the first.'],
    ['Edit Angle', 'Click the wall that stays put, then the wall it meets at the corner, and type the angle inside the room (135° for a bay corner). The second wall turns about the corner and keeps its length.'],
  ],
  openings: [
    ['Auto Window', 'Drag a box around a window on the plan (or around several): it is read up close and put on the room\'s wall at its real width. If the plan doesn\'t show it clearly, it goes in sized to your box. A click on one works too.'],
    ['Auto Door', 'Drag a box around a whole door, its swing too: it goes on the room\'s wall at its real width, hinged and opening the way the plan shows (a double door when two leaves show; a door between two rooms goes on both). A door with no swing drawn goes in as a sliding door.'],
    ['Window / Door', 'Place one by hand: drag a box around it on the plan, or click a wall.'],
  ],
  export: [
    ['DXF', 'Saves the rooms (named), windows and doors on their own layers, sized for Wrightsoft or AutoCAD. Inner boundaries not yet scanned are left out.'],
  ],
  measure: [
    ['Dimension', 'Click a wall near one end of what you want measured, then a wall near the other end (click the same wall near each end for that wall\'s length). The dimension measures between those corners, across or up and down, and goes 2 grids outside the house on that side. Drag it to slide it in or out (a horizontal one moves up and down, a vertical one side to side); its ends stay on the corners.'],
    ['Free dimension (toolbar)', 'The slanted dimension button next to Select: press, drag and release to draw one dimension, at any angle. Hold Shift to keep it horizontal or vertical. Ends snap to other dimensions and to room corners, so you can lay them end to end around a house.'],
    ['Angle', 'Click a line (a wall, a dimension or a traced boundary), then the line it meets. Move into the corner you want measured; the arc follows the pointer and shows the angle. Click to place it. Select it to delete it. Esc starts over.'],
    ['Dimensions → Room', 'Turns a closed loop of free dimensions into a room and removes those dimensions. To pick which ones, drag a box around them with Select (in an empty area); otherwise the loop on this floor is used.'],
  ],
};

// The (i) button in a card's title and the help dialog it opens.
function HelpButton({ title, items }) {
  const [open, setOpen] = useState(false);
  if (!items) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="ml-auto rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        title="How to use these tools"
        aria-label={`How to use the ${title} tools`}
      >
        <Info className="h-4 w-4" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{title} tools</DialogTitle>
            <DialogDescription className="sr-only">How to use the {title} tools</DialogDescription>
          </DialogHeader>
          <dl className="space-y-2 text-sm">
            {items.map(([term, text]) => (
              <div key={term}>
                <dt className="font-semibold text-foreground">{term}</dt>
                <dd className="text-muted-foreground">{text}</dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </>
  );
}

// Short status line under the tiles.
const Hint = ({ children }) => {
  const row = React.useContext(RowLayout);
  if (row && typeof children === 'string' && children.length <= 60) {
    // A short note (like the unassigned area) reads inline.
    return <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">{children}</span>;
  }
  if (row) {
    return (
      <span title={typeof children === 'string' ? children : undefined} className="inline-flex shrink-0 cursor-help items-center text-muted-foreground">
        <Info className="h-3.5 w-3.5" />
      </span>
    );
  }
  return <p className="text-[11px] leading-snug text-muted-foreground">{children}</p>;
};

// The tool card under the toolbar: the tools of the category picked in the
// toolbar (plan, boundary, draw, edit, measure).
export default function ToolCard(p) {
  const {
    category, mode, setMode, activeOpening, setActiveOpening,
    roomSize = { w: '', h: '' }, setRoomSize, roomSizeValid = false,
    hasRooms,
    canCombine, onCombine, canSubtract, onSubtract, selectedRoomCount,
    canConvertBoundary, onConvertBoundaryToRoom,
    underlayProps,
    drawTarget = 'room', setDrawTarget, hasBoundary, leftoverCount = 0, leftoverSqFt = 0, leftoverSelected,
    onLeftoverToRooms, onRemoveBoundary, hasUnderlay = false, autoBusy = false,
    onAutoScan, onPickCategory, exportInfo, onExportDxf, onExportAllDxf,
  } = p;
  // Room tools and boundary tools share the two drawing modes; drawTarget
  // says which one the next shape becomes.
  const pickDraw = (target, m) => {
    const on = mode === m && drawTarget === target;
    setDrawTarget?.(on ? 'room' : target);
    setMode(on ? 'select' : m);
    setActiveOpening(null);
  };
  const cat = TOOL_CATEGORIES.find((c) => c.id === category) || TOOL_CATEGORIES.find((c) => c.id === 'draw');
  const stepTitle = cat.step ? `${cat.step}. ${cat.label}` : cat.label;
  // Toggle a canvas tool (clicking it again goes back to Select).
  const pickMode = (v) => { setMode(mode === v ? 'select' : v); setActiveOpening(null); };
  // Toggle the window or door tool.
  const pickOpening = (v) => { setActiveOpening(activeOpening === v ? null : v); setMode('select'); };


  let body = null;
  switch (cat.id) {
    case 'plan':
      body = <UnderlayPanel {...underlayProps} mode={mode} setMode={setMode} row={p.layout === 'row'} />;
      break;
    case 'boundary':
      body = (
        <>
          <Grid>
            <Tile icon={Wand2} label={autoBusy && drawTarget === 'auto-boundary' ? 'Finding…' : 'Auto Boundary'} disabled={!hasUnderlay}
              active={mode === 'draw' && drawTarget === 'auto-boundary'} onClick={() => pickDraw('auto-boundary', 'draw')}
              title={hasUnderlay ? 'Click the building on the plan: its outside walls become the boundary' : 'Import a plan first'} />
            {/* Once the outside boundary is set, these draw inner boundaries
                (one room each, for Auto Scan); they never replace it. */}
            <Tile icon={SquareDashed} label={hasBoundary ? 'Inner Box' : 'Boundary Box'} active={mode === 'draw' && drawTarget === 'boundary'} onClick={() => pickDraw('boundary', 'draw')}
              title={hasBoundary ? 'Inner boundary: drag a rectangle over one room. Auto Scan makes it that room, named from the plan, with its windows and doors' : 'Drag a rectangle around the whole floor'} />
            <Tile icon={Spline} label={hasBoundary ? 'Inner Walls' : 'Boundary Walls'} active={mode === 'wall' && drawTarget === 'boundary'} onClick={() => pickDraw('boundary', 'wall')}
              title={hasBoundary ? 'Inner boundary: click each corner of one room, then the first corner again. Auto Scan makes it that room' : 'Click each outside corner of the floor; click the first corner to close'} />
            <Tile icon={SquarePen} label="Edit Boundary" active={mode === 'select'} disabled={!hasBoundary} onClick={() => { setDrawTarget?.('room'); setMode('select'); setActiveOpening(null); }}
              title="Drag the dark corner squares to move a corner, or the white squares in the middle of a side to move that side" />
            <Tile icon={SquarePlus}
              label={leftoverSelected ? 'Leftover → Room' : 'Leftover → Rooms'}
              disabled={!hasBoundary || !leftoverCount}
              onClick={onLeftoverToRooms}
              title={leftoverSelected ? 'Make the clicked leftover area a room' : 'Make every leftover area on this floor a room'} />
            <Tile icon={Trash2} label="Remove Boundary" disabled={!hasBoundary} onClick={onRemoveBoundary} title="Remove this floor's boundary (rooms stay)" />
          </Grid>
          {hasBoundary && mode === 'select' && (
            <Hint>Drag the dark corner squares or the white side squares on the boundary to adjust it.</Hint>
          )}
          {hasBoundary && (
            <Hint>
              {leftoverCount
                ? `Unassigned: ${Math.round(leftoverSqFt)} sq ft${leftoverCount > 1 ? ` in ${leftoverCount} areas` : ''}.`
                : 'The whole boundary is covered by rooms.'}
            </Hint>
          )}
        </>
      );
      break;
    case 'draw':
      body = (
        <>
          <Grid>
            <Tile icon={RoomIcon} label="Room" active={mode === 'draw' && drawTarget === 'room'} onClick={() => pickDraw('room', 'draw')} title="Drag a rectangle to draw a room" />
            <Tile icon={WallByWallIcon} label="Wall by Wall" active={mode === 'wall' && drawTarget === 'room'} onClick={() => pickDraw('room', 'wall')} title="Click each corner; click the first corner to close" />
            <Tile icon={ScanLine} label={autoBusy && !drawTarget.startsWith('auto') ? 'Scanning…' : 'Auto Scan'}
              disabled={!hasUnderlay || !hasBoundary || autoBusy}
              onClick={onAutoScan}
              title={!hasUnderlay ? 'Load a plan (Import) first' : !hasBoundary ? 'Set the boundary first (Auto Boundary)' : 'Find every room inside the boundary at once, as rectangles; rooms already drawn are left alone'} />
            <Tile icon={Wand2} label={autoBusy ? 'Reading plan…' : 'Auto Room'}
              active={mode === 'draw' && drawTarget === 'auto'}
              disabled={!hasUnderlay || autoBusy}
              onClick={() => pickDraw('auto', 'draw')}
              title={!hasUnderlay ? 'Load a plan (Import) first' : 'Click inside a room on the plan to fill it out to its walls, or drag a box around it for an open area'} />
            <Tile icon={Lasso} label="Auto Outline"
              active={mode === 'wall' && drawTarget === 'auto-outline'}
              disabled={!hasUnderlay || autoBusy}
              onClick={() => pickDraw('auto-outline', 'wall')}
              title={!hasUnderlay ? 'Load a plan (Import) first' : 'Click around the room\'s corners (roughly), then the first corner again; the room is read from the plan inside your outline'} />
            <Tile icon={Footprints} label="Auto Stairs"
              active={mode === 'draw' && drawTarget === 'auto-stairs'}
              disabled={!hasUnderlay || autoBusy}
              onClick={() => pickDraw('auto-stairs', 'draw')}
              title={!hasUnderlay ? 'Load a plan (Import) first' : 'Like Auto Room, for a stairway: click it or box it; treads are drawn every 12"'} />
            <Tile icon={Layers} label={`Combine${selectedRoomCount > 0 ? ` (${selectedRoomCount})` : ''}`} disabled={!canCombine} onClick={onCombine} title="Join the selected rooms that share walls into one room (click a room, then Ctrl+click the rooms beside it)" />
            <Tile icon={EditPointsIcon} label="Edit Points" active={mode === 'edit-points'} disabled={!hasRooms} onClick={() => pickMode('edit-points')} title="Drag a room's corners or walls" />
            <Tile icon={Minus} label={`Subtract${selectedRoomCount > 0 ? ` (${selectedRoomCount})` : ''}`} disabled={!canSubtract} onClick={onSubtract} title="Cut the selected rooms out of the first one" />
            <Tile icon={TriangleRight} label="Edit Angle" active={mode === 'angle-edit'} disabled={!hasRooms} onClick={() => pickMode('angle-edit')} title="Click two walls that meet at a corner, then type the angle between them" />
          </Grid>
          {mode === 'draw' && drawTarget === 'room' && setRoomSize && (
            <div className="space-y-1 rounded-md border bg-muted/30 p-2">
              <div className="flex items-center gap-1 text-xs">
                <span className="text-muted-foreground">Size</span>
                <input value={roomSize.w} onChange={(e) => setRoomSize({ ...roomSize, w: e.target.value })} placeholder="W"
                  className="h-6 w-16 rounded border bg-background px-1 text-right text-xs" aria-label="Room width (ft)" />
                <span>×</span>
                <input value={roomSize.h} onChange={(e) => setRoomSize({ ...roomSize, h: e.target.value })} placeholder="L"
                  className="h-6 w-16 rounded border bg-background px-1 text-right text-xs" aria-label="Room length (ft)" />
                <span className="text-muted-foreground">ft</span>
                {(roomSize.w || roomSize.h) && (
                  <button type="button" onClick={() => setRoomSize({ w: '', h: '' })} className="ml-auto text-[11px] text-muted-foreground underline">Clear</button>
                )}
              </div>
              <Hint>{roomSizeValid
                ? 'Click where the top-left corner goes.'
                : 'Optional: type a size in feet.inches (10.3 = 10\'-3") and click to place it. Or drag; hold Alt for grid only.'}</Hint>
            </div>
          )}
        </>
      );
      break;
    case 'openings':
      body = (
        <>
          <Grid>
            <Tile icon={WindowIcon} label="Auto Window"
              active={mode === 'draw' && drawTarget === 'auto-openings'}
              disabled={!hasUnderlay || !hasRooms || autoBusy}
              onClick={() => pickDraw('auto-openings', 'draw')}
              title={!hasUnderlay ? 'Load a plan (Import) first' : !hasRooms ? 'Make the rooms first' : 'Drag a box around each window on the plan to add it'} />
            <Tile icon={DoorOpen} label="Auto Door"
              active={mode === 'draw' && drawTarget === 'auto-door'}
              disabled={!hasUnderlay || !hasRooms || autoBusy}
              onClick={() => pickDraw('auto-door', 'draw')}
              title={!hasUnderlay ? 'Load a plan (Import) first' : !hasRooms ? 'Make the rooms first' : 'Drag a box around each whole door, swing and all, to add it'} />
            <Tile icon={WindowIcon} label="Window" active={activeOpening === 'window'} onClick={() => pickOpening('window')} title="Drag a box around a window on the plan, or click an outside wall" />
            <Tile icon={DoorIcon} label="Door" active={activeOpening === 'door'} onClick={() => pickOpening('door')} title="Drag a box around a door on the plan, or click an outside wall" />
          </Grid>
          <Hint>{hasRooms ? 'Auto Window: drag a box around each window. Auto Door: drag a box around each whole door, swing and all.' : 'Make the rooms first (Rooms).'}</Hint>
        </>
      );
      break;
    case 'export': {
      const x = exportInfo || {};
      body = (
        <>
          <Grid>
            <Tile icon={FileText} label="DXF (this floor)" disabled={!onExportDxf || !x.rooms} onClick={onExportDxf} title="Save this floor as a DXF for Wrightsoft or AutoCAD" />
            <Tile icon={FileText} label="DXF (all floors)" disabled={!onExportAllDxf || !x.rooms} onClick={onExportAllDxf} title="Save every floor as DXF files" />
          </Grid>
          <Hint>{[
            `${x.rooms || 0} room${x.rooms === 1 ? '' : 's'}, ${x.openings || 0} window${x.openings === 1 ? '' : 's'}/door${x.openings === 1 ? '' : 's'}`,
            x.unnamed ? `${x.unnamed} still named "Room #"` : null,
            x.guides ? `${x.guides} inner boundar${x.guides === 1 ? 'y' : 'ies'} not scanned yet (not exported)` : null,
            x.leftoverSqFt >= 1 ? `${Math.round(x.leftoverSqFt)} sq ft of the boundary is no room` : null,
          ].filter(Boolean).join(' · ')}</Hint>
        </>
      );
      break;
    }
    case 'measure':
      body = (
        <Grid>
          <Tile icon={DimensionIcon} label="Dimension" active={mode === 'dimension'} onClick={() => pickMode('dimension')}
            title="Click a wall at one end of what you're measuring, then a wall at the other end: the dimension goes outside the house. Drag it in or out." />
          <Tile icon={DimsToRoomIcon} label="Dimensions → Room" disabled={!canConvertBoundary} onClick={onConvertBoundaryToRoom}
            title="Turn a closed loop of dimensions into a room (the dimensions are removed)" />
          <Tile icon={AngleIcon} label="Angle" active={mode === 'angle-measure'} onClick={() => pickMode('angle-measure')}
            title="Measure an angle: click two lines, then click in the corner to place it" />
        </Grid>
      );
      break;
    default:
      body = null;
  }

  // Next: the step after this one.
  const nextStep = cat.step ? STEP_CATEGORIES.find((c) => c.step === cat.step + 1) : null;
  if (nextStep && onPickCategory) {
    body = (
      <>
        {body}
        <button type="button" onClick={() => onPickCategory(nextStep.id)}
          className="ml-1 flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-md bg-primary px-2 py-1 text-[12px] font-semibold leading-none text-primary-foreground hover:opacity-90"
          title={`Go on to step ${nextStep.step}: ${nextStep.label}`}>
          Next: {nextStep.label} <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </>
    );
  }
  if (p.layout === 'row') {
    return (
      <RowLayout.Provider value>
        <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-2 py-1 shadow-sm">
          <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-x-auto [&_p]:hidden [&>div]:flex [&>div]:shrink-0 [&>div]:items-center [&>div]:gap-1.5 [&>div]:space-y-0 [&>div]:py-1">{body}</div>
          <div className="shrink-0"><HelpButton title={stepTitle} items={HELP[cat.id]} /></div>
        </div>
      </RowLayout.Provider>
    );
  }
  return (
    <div className="rounded-lg border border-border bg-card p-3 shadow-sm space-y-2">
      <div className="flex items-center">
        <h3 className="flex items-center gap-1.5 font-heading text-sm font-bold uppercase tracking-wide text-foreground">
          <cat.icon className="h-4 w-4 text-secondary" /> {stepTitle}
        </h3>
        <HelpButton title={stepTitle} items={HELP[cat.id]} />
      </div>
      {body}
    </div>
  );
}
