import React, { useEffect, useState } from 'react';
import SimpleModal from '@/components/draw/SimpleModal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';

// Feet to whole inches, and inches kept to 1-120.
const toIn = (ft) => Math.round((Number(ft) || 0) * 12);
const clampIn = (v) => Math.max(1, Math.min(120, Math.floor(Number(v) || 12)));

/**
 * "Grid Settings" modal — classic CAD-style dialog. Owns grid cell size, an
 * independent snap resolution, and the Grid/Snap on-off toggles. The snap
 * resolution (separate from the visual grid) is scaffolded here for upcoming
 * snapping behavior. Canvas dimensions live in the Canvas dialog.
 */
export default function GridSizeDialog({
  open, onOpenChange,
  cellWidthFt, cellHeightFt, snapWidthFt, snapHeightFt, snapOn,
  onApply,
}) {
  const [draft, setDraft] = useState({
    w: toIn(cellWidthFt), h: toIn(cellHeightFt),
    sw: toIn(snapWidthFt), sh: toIn(snapHeightFt),
    snapOn,
  });

  useEffect(() => {
    if (open) {
      setDraft({
        w: toIn(cellWidthFt), h: toIn(cellHeightFt),
        sw: toIn(snapWidthFt), sh: toIn(snapHeightFt),
        snapOn,
      });
    }
  }, [open, cellWidthFt, cellHeightFt, snapWidthFt, snapHeightFt, snapOn]);

  // Apply the entered cell size (in inches) as feet.
  const handleOk = () => {
    const w = clampIn(draft.w);
    const h = clampIn(draft.h);
    const sw = clampIn(draft.sw);
    const sh = clampIn(draft.sh);
    onApply({
      widthFt: w / 12, heightFt: h / 12,
      snapWidthFt: sw / 12, snapHeightFt: sh / 12,
      snapOn: draft.snapOn,
    });
    onOpenChange(false);
  };

  return (
    <SimpleModal open={open} onClose={() => onOpenChange(false)} className="max-w-md">
        <div className="mb-4 space-y-1">
          <h2 className="text-lg font-semibold leading-none">Grid Settings</h2>
          <p className="text-sm text-muted-foreground">
            Set grid cell size, snap resolution, and display.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-5">
          {/* Grid cell size */}
          <fieldset className="rounded-md border p-3 space-y-3">
            <legend className="px-1 text-xs font-semibold text-muted-foreground">Grid</legend>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="grid-width" className="text-xs">Width (in):</Label>
              <Input
                id="grid-width"
                type="number"
                min="1"
                max="120"
                value={draft.w}
                onChange={(e) => setDraft((d) => ({ ...d, w: e.target.value }))}
                className="h-8 w-20 text-sm"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="grid-height" className="text-xs">Height (in):</Label>
              <Input
                id="grid-height"
                type="number"
                min="1"
                max="120"
                value={draft.h}
                onChange={(e) => setDraft((d) => ({ ...d, h: e.target.value }))}
                className="h-8 w-20 text-sm"
              />
            </div>
          </fieldset>

          {/* Snap resolution — independent of the visual grid */}
          <fieldset className="rounded-md border p-3 space-y-3">
            <legend className="px-1 text-xs font-semibold text-muted-foreground">Snap</legend>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="snap-width" className="text-xs">Width (in):</Label>
              <Input
                id="snap-width"
                type="number"
                min="1"
                max="120"
                value={draft.sw}
                onChange={(e) => setDraft((d) => ({ ...d, sw: e.target.value }))}
                className="h-8 w-20 text-sm"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="snap-height" className="text-xs">Height (in):</Label>
              <Input
                id="snap-height"
                type="number"
                min="1"
                max="120"
                value={draft.sh}
                onChange={(e) => setDraft((d) => ({ ...d, sh: e.target.value }))}
                className="h-8 w-20 text-sm"
              />
            </div>
          </fieldset>

          {/* Status toggles — grid is always visible */}
          <fieldset className="rounded-md border p-3 space-y-2.5 col-span-2">
            <legend className="px-1 text-xs font-semibold text-muted-foreground">Status</legend>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <Checkbox
                checked={draft.snapOn}
                onCheckedChange={(v) => setDraft((d) => ({ ...d, snapOn: !!v }))}
              />
              Snap On
            </label>
          </fieldset>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleOk}>OK</Button>
        </div>
      </SimpleModal>
  );
}