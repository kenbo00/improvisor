import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Takeoff from '@/takeoff/Takeoff';
import { Toaster } from '@/components/ui/toaster';
import './index.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Takeoff />
    <Toaster />
  </StrictMode>,
);
