import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The agent is a host-side tool. In production it is served by the Aperture
 * server itself at `/agent/` (so the page and the API share an origin, which is
 * also what makes camera access work over HTTPS on a phone). In development we
 * run on 5174 and proxy the REST API and the agent WebSocket to the local
 * server.
 */
const serverTarget = process.env.APERTURE_DEV_SERVER ?? 'http://localhost:8787';

const proxy = {
  '/media': { target: serverTarget, changeOrigin: true },
  '/api': { target: serverTarget, changeOrigin: true },
  // `ws: true` lets Vite upgrade the agent socket to the real server.
  '/ws': { target: serverTarget, ws: true, changeOrigin: true },
};

export default defineConfig({
  // Served by the Aperture server under /agent/, so every asset URL is rooted there.
  base: '/agent/',
  plugins: [react()],
  server: { port: 5174, strictPort: true, proxy },
  preview: { port: 5174, strictPort: true, proxy },
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: true,
  },
});
