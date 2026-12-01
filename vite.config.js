import { defineConfig } from 'vite';
export default defineConfig({
  base: './', // chemins relatifs : marche aussi sous rnicaise.github.io/takof/
  build: { target: 'es2022' },
  worker: { format: 'es' },
});
