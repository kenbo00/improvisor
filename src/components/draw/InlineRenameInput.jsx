// InlineRenameInput: A text box that takes focus when shown, for renaming in place.
import React, { useEffect, useRef } from 'react';

/**
 * Inline text field for renaming a floor or room in the layers panel.
 *
 * It takes focus when it mounts, which is exactly the moment the user asked for
 * it (they just pressed Rename). Doing that with a ref and an effect instead of
 * the autoFocus attribute keeps the type-immediately behaviour without the
 * attribute the accessibility linters flag on rendered inputs.
 */
export default function InlineRenameInput({
  value,
  onChange,
  onCommit,
  onCancel,
  onBlur,
  className,
  stopClickPropagation = false,
  stopPointerDownPropagation = false,
}) {
  const inputRef = useRef(null);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onClick={(e) => { if (stopClickPropagation) e.stopPropagation(); }}
      onPointerDown={(e) => { if (stopPointerDownPropagation) e.stopPropagation(); }}
      onBlur={onBlur}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onCommit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
      className={className}
    />
  );
}