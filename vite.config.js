import { defineConfig } from 'vite';

// In dev, `/api/*` proxies to the optional Node.js backend (`npm start`).
// If the backend isn't running, the UI falls back to static/localStorage mode.
export default defineConfig({
  base: './',
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
});
