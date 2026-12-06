import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@shared': path.resolve(__dirname, '../shared') },
  },
  server: {
    host: true,
    port: 5173,
    // In dev the client talks to the Socket.io server through this proxy.
    proxy: {
      '/socket.io': { target: 'http://localhost:3001', ws: true, changeOrigin: true },
    },
    fs: { allow: [path.resolve(__dirname, '..')] },
  },
  preview: { port: 4173 },
  build: { chunkSizeWarningLimit: 1800, sourcemap: false },
});
