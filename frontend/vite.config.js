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
  // PRODUCTION SERVING (perf fix 2026-12-03): the public tunnel points at :5173,
  // which used to hit the dev server — hundreds of unbundled ES-module requests
  // per page load, each transformed on demand (measured: 40s+ cold, Monaco alone
  // ~10s in chat). The unit now runs `vite preview` on the SAME port so the
  // tunnel serves the built dist/ bundle; `npm run dev` stays available for
  // local HMR work on a different port.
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

