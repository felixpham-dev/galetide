import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        index: `${root}index.html`,
        mobile: `${root}mobile.html`,
        duel: `${root}duel.html`,
        run: `${root}run.html`,
      },
    },
  },
});
