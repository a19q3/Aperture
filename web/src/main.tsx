import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/instrument-sans/400.css';
import '@fontsource/instrument-sans/500.css';
import '@fontsource/instrument-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import './design/tokens.css';
import './design/global.css';
import './design/components.css';
import './design/pages.css';
import { App } from './App';
import { applySpace } from './design/space';
import { adoptTokenFromUrl } from './lib/auth';

// `?token=…` is how the server hands the demo renter theirs at boot.
adoptTokenFromUrl();

// The Scientific Romanticism layer belongs to the observatory alone, so it is
// attached per space instead of imported (see design/space.ts). Doing it here
// means the first paint is already in the right space.
applySpace(window.location.pathname);

const root = document.getElementById('root');
if (!root) throw new Error('Aperture has no #root element');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
