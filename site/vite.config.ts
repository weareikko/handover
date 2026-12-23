import { defineConfig } from 'vite';
import { DEFAULTS, draw, type Method, simulate } from './scene.js';

/** Draw the demo into the HTML: the page shows its result before, or without, JavaScript. */
const drawDemo = {
  name: 'draw-demo',
  transformIndexHtml: (html: string) =>
    html
      .replace(/<!-- track:(\w+) -->/g, (_, method: Method) => draw(method, DEFAULTS, 1100))
      .replace(/<!-- result:(\w+) -->/g, (_, method: Method) => simulate(method, DEFAULTS).result),
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [drawDemo],
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
