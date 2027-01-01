// A fresh, local-only Vite renderer. Screens are written only after the checks pass.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { materialFileTheme } from '../../icons/material-file-theme.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));
export async function withConversationRenderer(name, check) {
  const entry = 'scripts/qa/fixtures/' + name + '.tsx';
  await mkdir(path.join(root, '.qa'), { recursive: true });
  const cache = await mkdtemp(path.join(root, '.qa/' + name + '-cache-'));
  let server, browser;
  try {
    server = await createServer({
      root, configFile: false, cacheDir: cache, esbuild: { jsx: 'automatic' },
      optimizeDeps: { entries: [entry], include: ['react/jsx-dev-runtime'] },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      plugins: [materialFileTheme(), {
        name: name + '-qa',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            if (req.url?.split('?')[0] !== '/') return next();
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.end(`<!DOCTYPE html><html data-platform="darwin" data-reduced-motion="true">
              <link rel="icon" href="data:,"><div id="root"></div><script type="module" src="/${entry}"></script></html>`);
          });
        },
      }],
    });
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_BIN ||
      (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined) });
    const page = await browser.newPage({ reducedMotion: 'reduce', deviceScaleFactor: 2 });
    await page.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
    const errors = [], images = new Map();
    page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
    page.setDefaultTimeout(5000);
    await check(page, origin, images);
    assert.deepEqual(errors, []);
    if (images.size) {
      const output = await mkdtemp(path.join(root, '.qa/' + name + '-'));
      for (const [name, png] of images) await writeFile(path.join(output, name + '.png'), png);
      console.log(output);
    }
  } finally {
    await browser?.close();
    await server?.close();
    await rm(cache, { recursive: true, force: true });
  }
}
