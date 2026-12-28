// Project starting points for rooms, set per floor (Project details ▸ Room
// defaults). A room uses its floor's defaults for anything it hasn't set
// itself: ceiling height, wall insulation, attic ceiling insulation and what
// is under the floor. Setting a room (Room properties, the Insulation tools)
// overrides just that room.
//
// Stacked floors need nothing here: the part of a ceiling under a room above,
// and the part of a floor over a conditioned room below, carry no load (the
// engine works that out from the drawing). The floor defaults below cover the
// rest: floor over a basement, crawl space, garage or slab.
//
// A floor with no `defaults` (drawings made before this) keeps the old
// behaviour: nothing is filled in.

// Labels match the heat-load engine's U-value tables.
export const WALL_R = ['None', 'R-11', 'R-13', 'R-15', 'R-17', 'R-19', 'R-21', 'R-25', 'R-30'];
export const CEILING_R = ['None', 'R-7', 'R-11', 'R-13', 'R-15', 'R-19', 'R-21', 'R-25', 'R-28', 'R-30', 'R-38', 'R-44', 'R-50', 'R-56', 'R-60'];
export const FLOOR_R = ['None', 'R-2', 'R-4', 'R-5', 'R-7', 'R-10', 'R-11', 'R-13', 'R-15', 'R-19', 'R-21', 'R-25', 'R-28', 'R-30', 'R-38'];
export const FLOOR_BELOW = [
  { id: 'conditioned', label: 'Conditioned space (between floors)' },
  { id: 'over_unconditioned_space', label: 'Unconditioned basement / enclosed crawl' },
  { id: 'open_crawlspace', label: 'Open crawl space / outdoors' },
  { id: 'unconditioned_garage', label: 'Unconditioned garage' },
  { id: 'slab_on_grade', label: 'Slab on grade' },
  { id: '', label: 'Not set (no floor load)' },
];

// Starting values for a new floor: the lowest floor sits over a basement or
// crawl space; the ones above it over conditioned rooms.
export const newFloorDefaults = (lowest) => ({
  ceilingHeight: 9,
  wall: 'R-13',
  ceiling: 'R-38',
  floorBelow: lowest ? 'over_unconditioned_space' : 'conditioned',
  floorR: lowest ? 'R-19' : 'None',
  vented: false,
});

// What a drawing made before defaults existed behaves as (nothing set).
export const blankFloorDefaults = () => ({ ceilingHeight: 9, wall: 'None', ceiling: 'None', floorBelow: '', floorR: 'None', vented: false, belowGrade: 0, basementWall: '' });

// A basement's starting point: 8 ft walls of 8 in poured concrete, no
// insulation (Manual J 15B0-0), 7 ft of it below grade, on a slab.
export const basementDefaults = () => ({ ceilingHeight: 8, wall: 'None', ceiling: 'None', floorBelow: 'slab_on_grade', floorR: 'None', vented: false, belowGrade: 7, basementWall: '15B0-0' });

const wallOf = (d) => ({
  cavity: d.wall || 'None',
  // Foundation walls (Manual J construction 15) when the floor has a basement wall type.
  ...(d.basementWall ? { basementWall: d.basementWall, belowGradeFt: Number(d.belowGrade) || 0 } : {}),
});
const ceilingOf = (d) => ({ ceilingType: 'attic', ceilingInsulation: d.ceiling || 'None' });
const floorOf = (d) => ({
  insulation: d.floorR || 'None',
  ...(d.floorBelow ? { spaceBelowType: d.floorBelow } : {}),
  spaceBelowVented: !!d.vented,
  // Slab on grade / basement floor (Manual J constructions 22 and 21).
  ...(d.floorBelow === 'slab_on_grade' ? { slab: d.slab || '22A', soil: d.soil || 'm', radiant: !!d.radiant, belowGradeFt: Number(d.belowGrade) || 0 } : {}),
});

// Each room's wall, ceiling and floor settings with its floor's defaults under
// what the room set itself. Rooms on floors without defaults are left as set.
export function effectiveFrames(rooms, floors, raw) {
  const defs = new Map(floors.filter((f) => f.defaults).map((f) => [f.id, f.defaults]));
  if (!defs.size) return raw;
  const out = { wall: { ...raw.wall }, ceiling: { ...raw.ceiling }, floor: { ...raw.floor } };
  for (const r of rooms) {
    const d = defs.get(r.floorId);
    if (!d) continue;
    out.wall[r.id] = { ...wallOf(d), ...(raw.wall[r.id] || {}) };
    out.ceiling[r.id] = { ...ceilingOf(d), ...(raw.ceiling[r.id] || {}) };
    out.floor[r.id] = { ...floorOf(d), ...(raw.floor[r.id] || {}) };
  }
  return out;
}

// The ceiling height a room uses: its own, else its floor's default.
export const defaultCeilingHeight = (room, floors) => {
  if (room?.ceilingHeight != null) return room.ceilingHeight;
  const d = floors.find((f) => f.id === room?.floorId)?.defaults;
  return d && Number(d.ceilingHeight) > 0 ? Number(d.ceilingHeight) : null;
};
