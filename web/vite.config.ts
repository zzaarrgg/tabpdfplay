import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { alphaTab } from '@coderline/alphatab-vite';

export default defineConfig({
  // alphaTab: sets up its audio worker/worklet and copies its fonts and soundfont into
  // public/ (served at /font and /soundfont).
  plugins: [react(), alphaTab()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' },
  },
  // `npm start` serves the production build here, with the same proxy to the server.
  preview: {
    host: '0.0.0.0',
    port: 4173,
    proxy: { '/api': 'http://localhost:8787' },
  },
});
