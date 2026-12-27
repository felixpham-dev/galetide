import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

// Separate Quick Match build so solo entries/assets stay byte-identical to baseline.
export default defineConfig({
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: false,
    rollupOptions: {
      input: {
        quick: `${root}quick.html`,
      },
    },
  },
});
