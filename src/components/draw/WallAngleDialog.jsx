// WallAngleDialog: The box that sets one wall's angle.
import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// Edit the angle of a single wall (polygon segment). The angle is measured
// from horizontal: 0° points right, 90° points up, 180° left, 270° down. The
// wall rotates around its first vertex and keeps its current length, so only
// the second endpoint moves.
export default function WallAngleDialog({ open, wallLabel, currentAngle, onClose, onApply }) {
  const [value, setValue] = useState('');

  useEffect(() => {
    if (open) setValue(currentAngle != null ? String(Math.round(currentAngle)) : '');
  }, [open, currentAngle]);

  // Apply the typed angle if it is a number.
  const apply = () => {
    const n = Number.parseFloat(value);
    if (!Number.isNaN(Number(n))) onApply(n);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xs">
        <DialogHeader>
          <DialogTitle>Set Wall Angle{wallLabel ? ` — ${wallLabel}` : ''}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <Label className="text-xs">Angle from horizontal (degrees)</Label>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoFocus
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
            />
            <span className="text-sm text-muted-foreground">°</span>
          </div>
          <p className="text-[11px] text-muted-foreground leading-relaxed">
            0° = right, 90° = up, 180° = left, 270° = down. The wall pivots around its start vertex and keeps its length.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={apply}>Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}