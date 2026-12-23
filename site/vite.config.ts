import { defineConfig } from 'vite';
import { refused, reloaded } from './requests.js';

/** Write the demo into the HTML: the page is complete before, or without, JavaScript. */
const writeDemo = {
  name: 'write-demo',
  transformIndexHtml: (html: string) =>
    html.replace('<!-- reloaded -->', reloaded).replace('<!-- refused -->', refused),
};

export default defineConfig({
  root: import.meta.dirname,
  plugins: [writeDemo],
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
