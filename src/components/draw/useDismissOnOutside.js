import { useEffect, useRef } from 'react';

/**
 * Closes a floating menu when the pointer goes down outside it or Escape is
 * pressed. Every ref passed counts as "inside", so a menu portaled to
 * document.body must be listed too — otherwise the pointerdown that selects an
 * option would close the menu before the option's click could register.
 */
export default function useDismissOnOutside(open, onDismiss, refs) {
  const refsRef = useRef(refs);
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    refsRef.current = refs;
    dismissRef.current = onDismiss;
  });

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (refsRef.current.some((ref) => ref.current && ref.current.contains(e.target))) return;
      dismissRef.current();
    };
    const onKey = (e) => { if (e.key === 'Escape') dismissRef.current(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
}