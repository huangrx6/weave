import { build } from 'esbuild';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

// pi-ext sandbox previews cannot load application modules or network assets.
// Bundle only trusted code and styles here. Model output travels separately.
export function boardDiagram(): Plugin {
  const id = 'virtual:weave-board-diagram';
  return {
    name: 'weave-board-diagram',
    resolveId(name) { if (name === id) return '\0' + id; },
    async load(name) {
      if (name !== '\0' + id) return;
      const result = await build({
        entryPoints: [resolve('web/src/features/board/reader/diagram-frame.ts')],
        bundle: true, write: false, outdir: 'diagram', minify: true, format: 'iife',
        target: 'es2022', metafile: true, legalComments: 'inline',
      });
      // Bundled renderer dependencies are outside the packaged node_modules tree.
      const packages = new Set<string>();
      for (const file of Object.keys(result.metafile.inputs)) {
        const pkg = file.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
        if (pkg) packages.add(pkg);
        else this.addWatchFile(resolve(file));
      }
      const notices: string[] = [];
      for (const dir of packages) {
        for (const file of await readdir(dir)) {
          if (/^(license|notice)(\..*)?$/i.test(file)) notices.push(await readFile(resolve(dir, file), 'utf8'));
        }
      }
      const credits = [...new Set(notices)].join('\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;');
      const css = result.outputFiles.find(file => file.path.endsWith('.css'))!.text;
      const js = result.outputFiles.find(file => file.path.endsWith('.js'))!.text;
      const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style><body><template>${credits}</template><main></main><script>${js}</script></body></html>`;
      return 'export default ' + JSON.stringify(html);
    },
  };
}
