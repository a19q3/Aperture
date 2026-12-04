import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

/**
 * The web app is developed against the real server on :8787 (or against
 * `pnpm --filter @aperture/web mock`, which speaks the same protocol), so the
 * dev server proxies the API and the renter WebSocket instead of duplicating
 * any backend logic.
 */
export default defineConfig({
  // The server hosts the build at the origin root, next to /agent/.
  base: '/',
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8787',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:8787',
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    // Plates and previews are served by the server; nothing here is large.
    chunkSizeWarningLimit: 900,
  },
});
