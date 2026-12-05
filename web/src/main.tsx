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
// The Scientific Romanticism experiment: loaded last, so it re-lights the same
// markup without touching behaviour. Delete this import to go back.
import './design/romantic.css';
import { App } from './App';
import { adoptTokenFromUrl } from './lib/auth';

// `?token=…` is how the server hands the demo renter theirs at boot.
adoptTokenFromUrl();

const root = document.getElementById('root');
if (!root) throw new Error('Aperture has no #root element');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
