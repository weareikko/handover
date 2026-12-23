import { defineConfig } from 'vite';
import { draw, STILL } from './demo.js';

/** Draw one frame of the demo into the HTML: the page is complete without JavaScript. */
const drawDemo = {
  name: 'draw-demo',
  transformIndexHtml: (html: string) => html.replace('<!-- demo -->', () => draw(STILL)),
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [drawDemo],
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
