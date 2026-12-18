import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `vite build` writes dist/, `scripts/bundle-check.ts` proves it holds no
// fixture, `scripts/compress.ts` gzips its text files, and build.rs embeds
// each file once into the component, never a source map. `vite` (dev, as
// `bun run dev` starts it) sends /api and /auth to the component under
// `wash dev`; `--mode demo` (`dev:ui`, `build:demo`) answers /api/v1 in the
// page from fixtures/api/v1 instead.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { sourcemap: false },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { proxy: { '/api': 'http://127.0.0.1:8000', '^/auth/': 'http://127.0.0.1:8000' } },
});
