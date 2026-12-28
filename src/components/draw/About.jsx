/**
 * About dialog, opened from the Help menu.
 */
import React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/** The one-line description shown under the name. */
export const TAGLINE = 'Turn PDF floor plans into DXF files for Wrightsoft and CAD.';

/** What Improvisor is, shown as a dismissible modal. */
export default function About({ open, onClose }) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-xl">About Improvisor</DialogTitle>
          <p className="text-sm font-medium text-foreground">{TAGLINE}</p>
        </DialogHeader>
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>Improvisor turns an architectural PDF into a clean, scaled floor plan you can bring into Wrightsoft, AutoCAD or any program that imports a DXF.</p>
          <ol className="list-decimal space-y-1 pl-5">
            <li>Import the PDF and set its scale.</li>
            <li>Trace the outside walls with Boundary.</li>
            <li>Click each room with Auto Room, stretching any that need it.</li>
            <li>File ▸ Export to AutoCAD (DXF): one file per floor, in inches.</li>
          </ol>
          <p className="border-t pt-3 text-xs">
            AutoCAD and DXF are trademarks of Autodesk, Inc. Wrightsoft is a trademark of its owner.
            Improvisor is not affiliated with, sponsored by or endorsed by Autodesk or Wrightsoft.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
