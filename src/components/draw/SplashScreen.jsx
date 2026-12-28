import React, { useEffect, useState } from 'react';

const SHOWN_KEY = 'ccdraw.splashShown';
const SHOW_MS = 5000;
const FADE_MS = 500;

// The splash was already shown in this browser tab.
function alreadyShown() {
  try { return sessionStorage.getItem(SHOWN_KEY) === '1'; } catch { return false; }
}

/**
 * The Solacium Pro logo, shown over the canvas for 5 seconds when the app opens.
 * A click or any key skips it. It shows once per browser tab, so moving
 * between pages and back doesn't bring it up again.
 */
export default function SplashScreen() {
  const [phase, setPhase] = useState(() => (alreadyShown() ? 'gone' : 'shown'));

  useEffect(() => {
    if (phase !== 'shown') return undefined;
    try { sessionStorage.setItem(SHOWN_KEY, '1'); } catch { /* storage unavailable */ }
    const t = setTimeout(() => setPhase('fading'), SHOW_MS);
    const skip = () => setPhase('fading');
    window.addEventListener('keydown', skip);
    return () => { clearTimeout(t); window.removeEventListener('keydown', skip); };
  }, [phase]);

  useEffect(() => {
    if (phase !== 'fading') return undefined;
    const t = setTimeout(() => setPhase('gone'), FADE_MS);
    return () => clearTimeout(t);
  }, [phase]);

  if (phase === 'gone') return null;
  return (
    <div
      role="dialog"
      aria-label="Solacium Pro: Engineered Comfort"
      onClick={() => setPhase('fading')}
      style={{
        position: 'fixed', inset: 0, zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center',
        padding: 24, cursor: 'pointer', background: '#0b1f3f',
        opacity: phase === 'fading' ? 0 : 1, transition: `opacity ${FADE_MS}ms ease`,
      }}
    >
      <img
        src="/solacium-pro-banner.jpg"
        alt="Solacium Pro: Engineered Comfort"
        style={{ maxHeight: '80vh', maxWidth: 'min(90vw, 1100px)', width: 'auto', borderRadius: 12, boxShadow: '0 25px 50px -12px rgba(0,0,0,.6)' }}
      />
      <span style={{ position: 'absolute', bottom: 24, left: 0, right: 0, textAlign: 'center', fontSize: 12, color: 'rgba(255,255,255,.5)' }}>Click to skip</span>
    </div>
  );
}
