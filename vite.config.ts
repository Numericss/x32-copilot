// Builds the React app in web/ into dist/, which src/server.js serves.
// `npm run dev:web` runs Vite's dev server on :5173 and forwards the
// WebSocket to the app server on :8032 (start that with `npm start` or `npm run sim`).
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  root: 'web',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'web/src'),
      '@shared': path.resolve(import.meta.dirname, 'shared'),
    },
  },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    port: 5173,
    proxy: { '/ws': { target: 'ws://127.0.0.1:8032', ws: true } },
  },
});
