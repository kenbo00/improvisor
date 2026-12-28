import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// Default width/height (inches) per door type.
const DOOR_DEFAULTS = {
  single: { width: 36, height: 84 },
  double: { width: 72, height: 84 },
  sliding: { width: 72, height: 84 },
  garage: { width: 96, height: 108 },
  opening: { width: 36, height: 84 },
};
const DOOR_TYPES = [
  { id: 'single', label: 'Single' },
  { id: 'double', label: 'Double' },
  { id: 'sliding', label: 'Sliding' },
  { id: 'garage', label: 'Garage' },
  { id: 'opening', label: 'Wall Opening' },
];

// Swing direction options — match the right-click context menu's set so the
// dialog and the menu stay in sync.
const SWINGS = [
  { id: 'top-left', label: 'Top Left' },
  { id: 'top-right', label: 'Top Right' },
  { id: 'bottom-left', label: 'Bottom Left' },
  { id: 'bottom-right', label: 'Bottom Right' },
];

// Property editor for a placed window/door opening. For doors, the type
// (single / double / garage) and the width & height (inches) are chosen here;
// width drives the on-canvas symbol size, height is stored for takeoff.
export default function OpeningEditDialog({ open, opening, onClose, onSave, onDelete, count = 1 }) {
  const [widthIn, setWidthIn] = useState('');
  const [heightIn, setHeightIn] = useState('');
  const [doorType, setDoorType] = useState('single');
  const [swing, setSwing] = useState('bottom-right');
  const [uFactor, setUFactor] = useState('');
  const [shgc, setShgc] = useState('');

  useEffect(() => {
    if (opening) {
      // Windows are edited in feet; doors in inches. Storage stays in inches
      // (the heat-load engine and on-canvas symbol both divide by 12), so a
      // window's stored inch value is converted to feet for display and back
      // to inches on save.
      const isWin = opening.type === 'window';
      const toDisplay = (v) => v != null ? (isWin ? String(+(v / 12).toFixed(2)) : String(v)) : '';
      setWidthIn(toDisplay(opening.width));
      setHeightIn(toDisplay(opening.height));
      setDoorType(opening.doorType || 'single');
      setSwing(opening.swing || 'bottom-right');
      setUFactor(opening.uFactor != null ? String(opening.uFactor) : (opening.isNew ? '0.31' : ''));
      setShgc(opening.shgc != null ? String(opening.shgc) : (opening.isNew ? '0.32' : ''));
    }
  }, [opening?.id]);

  if (!opening) return null;

  const isDoor = opening.type === 'door';

  // Switching door type loads that type's default dimensions so the size
  // fields match the chosen door without forcing a manual edit.
  const pickDoorType = (t) => {
    setDoorType(t);
    // Glass doors take window values until set.
    if (t === 'sliding') { if (!shgc) setShgc('0.32'); if (uFactor === '' || uFactor === '0.39') setUFactor('0.31'); }
    const d = DOOR_DEFAULTS[t];
    // A door measured off the plan keeps its measured width.
    if (d) { if (!opening.measured) setWidthIn(String(d.width)); setHeightIn(String(d.height)); }
  };

  // Save the size, U-value and SHGC.
  const handleSave = () => {
    // Windows are entered in feet → convert to inches for storage; doors are
    // already in inches. Storage stays in inches for the heat-load engine.
    const scale = isDoor ? 1 : 12;
    const w = Number.parseFloat(widthIn) * scale;
    const h = Number.parseFloat(heightIn) * scale;
    const uf = Number.parseFloat(uFactor);
    const sh = Number.parseFloat(shgc);
    onSave(opening.id, {
      width: Number.isNaN(Number(w)) ? 0 : w,
      height: Number.isNaN(Number(h)) ? 0 : h,
      ...(isDoor ? {
        doorType, swing,
        uFactor: Number.isNaN(Number(uf)) ? (doorType === 'sliding' ? 0.31 : 0.39) : uf,
        // A sliding glass door is glazing: it carries an SHGC.
        ...(doorType === 'sliding' ? { shgc: Number.isNaN(Number(sh)) ? 0.32 : sh } : {}),
      } : {}),
      ...(!isDoor ? { uFactor: Number.isNaN(Number(uf)) ? 0.31 : uf, shgc: Number.isNaN(Number(sh)) ? 0.32 : sh } : {}),
    });
  };

  const title = count > 1
    ? `Edit ${count} ${isDoor ? 'Doors' : 'Windows'}`
    : isDoor
      ? (opening.isNew ? 'Add Door' : 'Edit Door')
      : (opening.isNew ? 'Create Window' : 'Edit Window');

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 py-2">
          {isDoor && (
            <div className="space-y-1">
              <Label>Door Type</Label>
              <div className="grid grid-cols-3 gap-2">
                {DOOR_TYPES.map((d) => (
                  <Button
                    key={d.id}
                    type="button"
                    variant={doorType === d.id ? 'default' : 'outline'}
                    onClick={() => pickDoorType(d.id)}
                  >
                    {d.label}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {isDoor && (
            <div className="space-y-1">
              <Label>Swing Direction</Label>
              <div className="grid grid-cols-2 gap-2">
                {SWINGS.map((s) => (
                  <Button
                    key={s.id}
                    type="button"
                    variant={swing === s.id ? 'default' : 'outline'}
                    onClick={() => setSwing(s.id)}
                  >
                    {s.label}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {opening.measured && (
            <p className="text-xs font-medium text-orange-700">Width measured from the plan.</p>
          )}
          <p className="text-xs text-muted-foreground">
            Dimensions are stored as properties for calculations; width sets the on-canvas symbol size.
          </p>
          <div className="space-y-1">
            <Label>Width ({isDoor ? 'inches' : 'ft'})</Label>
            <Input type="number" min="0.1" step={isDoor ? '1' : '0.25'} value={widthIn} onChange={(e) => setWidthIn(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>Height ({isDoor ? 'inches' : 'ft'})</Label>
            <Input type="number" min="0.1" step={isDoor ? '1' : '0.25'} value={heightIn} onChange={(e) => setHeightIn(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label>U-value{isDoor ? (doorType === 'sliding' ? ' (glass door, counted as glazing)' : ' (door)') : ''}</Label>
            <Input type="number" step="0.01" min="0" value={uFactor} onChange={(e) => setUFactor(e.target.value)} />
          </div>
          {(!isDoor || doorType === 'sliding') && (
            <div className="space-y-1">
              <Label>SHGC{isDoor ? ' (glass)' : ''}</Label>
              <Input type="number" step="0.01" min="0" value={shgc} onChange={(e) => setShgc(e.target.value)} />
            </div>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          {!opening.isNew && <Button variant="destructive" onClick={() => onDelete(opening.id)}>Delete</Button>}
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSave}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}