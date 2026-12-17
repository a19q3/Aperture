import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';

function walletIsolation(req: IncomingMessage, res: ServerResponse, next: () => void) {
  const bridge = req.url?.split('?')[0] === '/wallet-bridge.html';
  res.setHeader('Cross-Origin-Opener-Policy', bridge ? 'same-origin-allow-popups' : 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', bridge ? 'unsafe-none' : 'require-corp');
  next();
}

/**
 * The web app is developed against the real server on :8787 (or against
 * `pnpm --filter @aperture/web mock`, which speaks the same protocol), so the
 * dev server proxies the API and the renter WebSocket instead of duplicating
 * any backend logic.
 */
export default defineConfig(({ mode }) => ({
  // The server hosts the build at the origin root, next to /agent/.
  base: mode === 'showcase' ? '/Aperture/' : '/',
  plugins: [
    react(),
    {
      name: 'wallet-signing-window',
      configureServer(server) {
        server.middlewares.use(walletIsolation);
      },
      configurePreviewServer(server) {
        server.middlewares.use(walletIsolation);
      },
    },
  ],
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
    outDir: mode === 'showcase' ? 'dist-showcase' : 'dist',
    copyPublicDir: mode !== 'showcase',
    rolldownOptions: {
      input: mode === 'showcase' ? fileURLToPath(new URL('./preview.html', import.meta.url)) : {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        walletBridge: fileURLToPath(new URL('./wallet-bridge.html', import.meta.url)),
      },
    },
    // Plates and previews are served by the server; nothing here is large.
    chunkSizeWarningLimit: 900,
  },
}));
