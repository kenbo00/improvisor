// Entry point: starts the app in the page's #root element.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Takeoff from '@/takeoff/Takeoff';
import { Toaster } from '@/components/ui/toaster';
// The two typefaces, served with the app (no outside font requests).
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/800.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/plus-jakarta-sans/800.css';
import './index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Takeoff />
    <Toaster />
  </StrictMode>,
);
