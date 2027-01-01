import { boardDiagram } from './scripts/build/board-diagram';
import { rendererChunks } from './scripts/build/renderer-chunks';
import { defineConfig } from 'vite';
import { materialFileTheme } from './scripts/icons/material-file-theme';
import { pdfjsAssets } from './scripts/build/pdfjs-assets';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PluginMark, pluginGlyphs } from './web/src/shared/ui/PluginMark';
import react from '@vitejs/plugin-react';

const { devServer } = createRequire(import.meta.url)('./electron/main/core/dev-server.cjs');

function localServer() {
  const { host, port } = devServer();
  return { host, port, strictPort: true };
}

// The menu-bar window runs without React. Send the same marks as small, themeable SVG masks.
const menuBarIcons = Array.from(pluginGlyphs.keys(), id => {
  const svg = renderToStaticMarkup(createElement(PluginMark, { id }));
  return [id, 'data:image/svg+xml,' + encodeURIComponent(svg)];
});

export default defineConfig(({ command }) => ({
  base: './',
  root: 'web',
  define: { __WEAVE_MENU_ICONS__: JSON.stringify(menuBarIcons) },
  plugins: [react(), boardDiagram(), materialFileTheme(), pdfjsAssets(), {
    name: 'weave-dev-window-csp',
    apply: 'serve',
    transformIndexHtml(html, ctx) {
      const { wsOrigin } = devServer(ctx.server?.config.server.port);
      return html.replace("connect-src 'self'\"", `connect-src 'self' ${wsOrigin}"`);
    },
  }],
  html: command === 'serve' ? { cspNonce: 'pi-studio-dev' } : undefined,
  server: command === 'serve' ? localServer() : undefined,
  // Electron supports ES2022. Older targets corrupt xterm 6's DECRQM handler
  // when lowering ||= and minifying, freezing output on Vim's mode query.
  // https://github.com/xtermjs/xterm.js/issues/5800
  build: { target: 'es2022', outDir: '../dist/renderer', emptyOutDir: true,
    rollupOptions: {
      output: { onlyExplicitManualChunks: true, manualChunks: rendererChunks() },
      input: {
        main: resolve('web/index.html'),
        application: resolve('web/application.html'),
        tools: resolve('web/tools.html'),
        pluginReview: resolve('web/plugin-review.html'),
        extensionConsent: resolve('web/extension-consent.html'),
      },
    },
  },
}));
