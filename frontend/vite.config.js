// Vite dev/preview config: serves the frontend on 127.0.0.1:5173 and proxies /api, /ws and /health to the backend on port 8766.
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    allowedHosts: ['dev.hermeshaplease.com'],
    proxy: {
      '/api': 'http://127.0.0.1:8766',
      '/ws': {
        target: 'ws://127.0.0.1:8766',
        ws: true,
      },
      '/health': 'http://127.0.0.1:8766',
    },
  },

  preview: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    allowedHosts: ['dev.hermeshaplease.com'],
    proxy: {
      '/api': 'http://127.0.0.1:8766',
      '/ws': {
        target: 'ws://127.0.0.1:8766',
        ws: true,
      },
      '/health': 'http://127.0.0.1:8766',
    },
  },
});

