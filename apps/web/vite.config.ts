import react from '@vitejs/plugin-react';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

/**
 * MapLibre finds its worker from `import.meta.url`, so a production build asks for
 * `/assets/maplibre-gl-worker.mjs` next to the hashed bundle. Vite inlines the main
 * entry but never emits that file, so the request falls through to index.html and the
 * map dies with "Worker failed to load" — a blank basemap that still looks like a
 * working page. Copy the worker into the output directory after the bundle is written.
 */
function maplibreWorker(): Plugin {
  return {
    name: 'safepath:maplibre-worker',
    apply: 'build',
    closeBundle() {
      const worker = createRequire(import.meta.url).resolve('maplibre-gl/dist/maplibre-gl-worker.mjs');
      const outDir = join(fileURLToPath(new URL('.', import.meta.url)), 'dist', 'assets');
      mkdirSync(outDir, { recursive: true });
      copyFileSync(worker, join(outDir, 'maplibre-gl-worker.mjs'));
    },
  };
}

// The dev server proxies /api to the Express API so the browser only ever talks
// to one origin — no CORS, and no API base URL to configure during development.
export default defineConfig({
  plugins: [react(), maplibreWorker()],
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
  // `vite preview` serves the production build; giving it the same proxy means the
  // built app can be hosted as a single origin (and behind an HTTPS tunnel) without
  // rebuilding with VITE_API_BASE.
  preview: {
    port: 4173,
    // `vite preview` refuses unrecognised Host headers, which breaks serving it
    // through a tunnel (cloudflared, ngrok) whose hostname is not localhost.
    allowedHosts: true,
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
