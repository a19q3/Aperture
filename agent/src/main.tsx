import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/instrument-sans/400.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import '@fontsource/instrument-sans/500.css';
import '@fontsource/instrument-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import './console.css';
import { App } from './App.js';

const root = document.getElementById('root');
if (!root) throw new Error('the host console has no #root element');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
