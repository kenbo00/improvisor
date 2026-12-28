// CornerAngleDialog: Edit angle: the box that asks for a corner's angle.
import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

// Type the angle between two walls that meet at a corner (measured inside
// the room: 90 at a square corner, 135 at the corner of a bay). The second
// wall clicked turns about the corner and keeps its length.
const QUICK = [30, 45, 60, 90, 120, 135, 150];

// Edit angle dialog: type the corner's angle (or pick a common one).
export default function CornerAngleDialog({ open, currentAngle, onClose, onApply }) {
  const [value, setValue] = useState('');

  useEffect(() => {
    if (open) setValue(currentAngle != null ? String(Math.round(currentAngle * 10) / 10) : '');
  }, [open, currentAngle]);

  // Use the angle typed (or the quick pick v) when it's between 0 and 360.
  const apply = (v = value) => {
    const n = Number.parseFloat(v);
    if (Number.isFinite(n) && n > 0 && n < 360) onApply(n);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-xs">
        <DialogHeader>
          <DialogTitle>Angle between walls</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <Label className="text-xs">Angle inside the room (degrees)</Label>
          <div className="flex items-center gap-2">
            <Input
              type="number"
              step="any"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              autoFocus
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
            />
            <span className="text-sm text-muted-foreground">°</span>
          </div>
          <div className="flex flex-wrap gap-1">
            {QUICK.map((q) => (
              <button key={q} type="button" onClick={() => apply(String(q))}
                className="rounded border px-2 py-0.5 text-xs hover:bg-muted">{q}°</button>
            ))}
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Now {currentAngle != null ? `${Math.round(currentAngle * 10) / 10}°` : '—'}. A square corner is 90°; a bay window's corners are usually 135°.
            The second wall you clicked turns about the corner and keeps its length; walls after it that run straight across or up and down stay that way.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => apply()}>Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
