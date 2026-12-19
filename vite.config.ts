import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        index: `${root}index.html`,
        onewave: `${root}onewave.html`,
        race: `${root}race.html`,
        duel: `${root}duel.html`,
        run: `${root}run.html`,
      },
    },
  },
});
