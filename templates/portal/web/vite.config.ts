import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `vite build` writes dist/, `scripts/compress.ts` gzips its text files,
// and build.rs embeds each file once into the component, never a source
// map. `vite` (dev) sends /api to the component under `wash dev`.
// `__LF_BUILD__` is the build id the component sends as `Lf-Build`
// (`src/common/build.ts`): both read `LF_BUILD` at build time.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __LF_BUILD__: JSON.stringify(process.env['LF_BUILD'] ?? 'dev') },
  build: { sourcemap: false },
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
});
