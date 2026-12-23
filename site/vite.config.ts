import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { draw, positions, STILL } from './demo.js';

const root = import.meta.dirname;
const outDir = join(root, 'dist');

/** Draw one frame of the demo into the HTML: the page is complete without JavaScript. */
const drawDemo: Plugin = {
  name: 'draw-demo',
  transformIndexHtml: (html) =>
    html
      .replace('<!-- demo -->', () => draw(STILL))
      .replace('</head>', () => `<style>${positions(STILL)}</style></head>`),
};

/** Publish the licences of the fonts next to the fonts. */
const licences: Plugin = {
  name: 'licences',
  generateBundle() {
    for (const name of ['inter-OFL.txt', 'jetbrains-mono-OFL.txt']) {
      this.emitFile({
        type: 'asset',
        fileName: `assets/${name}`,
        source: readFileSync(join(root, 'fonts', name)),
      });
    }
  },
};

/** The hashes of the inline scripts or styles of a page, for its security policy. */
function hashes(html: string, tag: 'script' | 'style'): string {
  return [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map(([, code]) => `'sha256-${createHash('sha256').update(code!).digest('base64')}'`)
    .join(' ');
}

/** The headers of Cloudflare Pages: https://developers.cloudflare.com/pages/configuration/headers/ */
const headers: Plugin = {
  name: 'headers',
  apply: 'build',
  closeBundle() {
    const html = readFileSync(join(outDir, 'index.html'), 'utf8');
    const policy = [
      "default-src 'none'",
      `script-src 'self' ${hashes(html, 'script')}`,
      `style-src 'self' ${hashes(html, 'style')}`,
      "font-src 'self'",
      'img-src data:',
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; ');
    // Each file of assets/ has a hash in its name, except the licences, which do not change.
    writeFileSync(
      join(outDir, '_headers'),
      `/*
  Content-Security-Policy: ${policy}
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin

/assets/*
  Cache-Control: public, max-age=31536000, immutable
`,
    );
  },
};

export default defineConfig({
  root,
  plugins: [drawDemo, licences, headers],
  build: { target: 'es2022', outDir, emptyOutDir: true },
});
