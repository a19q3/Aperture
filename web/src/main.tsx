import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles';
import { openSound } from '@aperture/shared/sound';
import { App } from './App';
import { applySpace } from './design/space';
import { adoptTokenFromUrl } from './lib/auth';

// `?token=…` is how the server hands the demo renter theirs at boot.
adoptTokenFromUrl();

// Set the initial room before React renders its first frame.
applySpace(window.location.pathname);

const root = document.getElementById('root');
if (!root) throw new Error('Aperture has no #root element');

if (window.location.pathname === '/') openSound();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
