import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `vite build` writes dist/, `scripts/compress.ts` gzips its text files,
// and build.rs embeds each file once into the component, never a source
// map. `vite` (dev) sends /api to the component under `wash dev`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { sourcemap: false },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
});
