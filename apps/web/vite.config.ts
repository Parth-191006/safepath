import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The dev server proxies /api to the Express API so the browser only ever talks
// to one origin — no CORS, and no API base URL to configure during development.
export default defineConfig({
  plugins: [react()],
  // MapLibre loads its tile worker from a sibling ESM file and resolves it from
  // import.meta.url. Vite's dependency pre-bundling rewrites that path, so the
  // worker 404s; excluding it from pre-bundling keeps the worker URL intact.
  optimizeDeps: {
    exclude: ['maplibre-gl'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY ?? 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
