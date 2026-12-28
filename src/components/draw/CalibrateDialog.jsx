// CalibrateDialog: Set scale: asks how long the line just clicked on the plan really is.
import React, { useEffect, useRef, useState } from 'react';
import SimpleModal from '@/components/draw/SimpleModal';
import { parseFeet, fmtFeet } from '@/lib/planUnderlay';

/**
 * Asks for the real length of the line just clicked on the plan underlay.
 * Accepts 24, 24.5, 24'6", 24'-6", 24 6 or 294".
 */
export default function CalibrateDialog({ open, measuredFt, onApply, onCancel }) {
  const [text, setText] = useState('');
  const inputRef = useRef(null);
  useEffect(() => { if (open) setText(''); }, [open]);
  // The box opens during the click on the line's end, and the browser then
  // finishes that click by moving focus off it. Take focus again once the
  // click is done, so the length can just be typed.
  useEffect(() => {
    if (!open) return undefined;
    const grab = () => { const el = inputRef.current; if (el && document.activeElement !== el) { el.focus(); el.select(); } };
    const timers = [0, 60, 200].map((ms) => setTimeout(grab, ms));
    const onUp = () => setTimeout(grab, 0);
    window.addEventListener('pointerup', onUp, { once: true });
    window.addEventListener('mouseup', onUp, { once: true });
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('mouseup', onUp);
    };
  }, [open]);
  const ft = parseFeet(text);
  const valid = ft != null && ft > 0;

  // Apply the entered length if it parsed.
  const submit = (e) => {
    e?.preventDefault();
    if (valid) onApply(ft);
  };

  return (
    <SimpleModal open={open} onClose={onCancel} className="max-w-sm">
        <form onSubmit={submit}>
          <div>
            <h2 className="text-lg font-semibold">How long is that line?</h2>
            <p className="text-sm text-muted-foreground">
              Type the real length printed on the plan. The whole sheet is rescaled to match.
            </p>
          </div>
          <div className="py-4 space-y-2">
            <input
              ref={inputRef}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={`e.g. 24'-6"`}
              className="w-full border rounded-md px-3 py-2 text-lg font-semibold"
            />
            <div className="text-xs text-muted-foreground">
              {valid ? <>Scale will be set so this line is <b>{fmtFeet(ft)}</b>.</> : 'Feet, or feet and inches.'}
              {measuredFt > 0 && <> Currently measures {fmtFeet(measuredFt)}.</>}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onCancel} className="px-3 py-2 text-sm rounded-md border hover:bg-muted">Cancel</button>
            <button type="submit" disabled={!valid} className="px-3 py-2 text-sm rounded-md bg-accent text-accent-foreground font-semibold disabled:opacity-40">Set scale</button>
          </div>
        </form>
    </SimpleModal>
  );
}
