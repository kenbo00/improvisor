// GridSettingsDialog: Canvas dialog: how many grid cells across and down.
import React, { useEffect, useState } from 'react';
import SimpleModal from '@/components/draw/SimpleModal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// Whole number kept within min..max.
const clamp = (v, min, max) => Math.max(min, Math.min(max, Math.floor(Number(v) || min)));

/**
 * "Canvas" modal — sets the total number of grid cells (columns × rows) on
 * the canvas. Grid size, snap resolution, and Grid/Snap toggles live in the
 * Grid Settings dialog.
 */
export default function GridSettingsDialog({
  open, onOpenChange, gridCols, gridRows, onApply,
}) {
  const [draft, setDraft] = useState({ gridCols, gridRows });

  // Re-seed the draft whenever the dialog opens.
  useEffect(() => {
    if (open) setDraft({ gridCols, gridRows });
  }, [open, gridCols, gridRows]);

  // Apply the grid size, kept within sensible limits.
  const handleOk = () => {
    onApply({
      gridCols: clamp(draft.gridCols, 4, 1000),
      gridRows: clamp(draft.gridRows, 4, 1000),
    });
    onOpenChange(false);
  };

  return (
    <SimpleModal open={open} onClose={() => onOpenChange(false)} className="max-w-sm">
        <div className="mb-4 space-y-1">
          <h2 className="text-lg font-semibold leading-none">Canvas</h2>
        </div>

        <fieldset className="rounded-md border p-3 space-y-2.5">
          <legend className="px-1 text-xs font-semibold text-muted-foreground">Canvas</legend>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="grid-w" className="text-xs">Horizontal (grids)</Label>
            <Input
              id="grid-w"
              type="number"
              min="4"
              max="1000"
              value={draft.gridCols}
              onChange={(e) => setDraft((d) => ({ ...d, gridCols: e.target.value }))}
              className="h-8 w-24 text-sm"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="grid-h" className="text-xs">Vertical (grids)</Label>
            <Input
              id="grid-h"
              type="number"
              min="4"
              max="1000"
              value={draft.gridRows}
              onChange={(e) => setDraft((d) => ({ ...d, gridRows: e.target.value }))}
              className="h-8 w-24 text-sm"
            />
          </div>
        </fieldset>

        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={handleOk}>OK</Button>
        </div>
      </SimpleModal>
  );
}