import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const source = fileURLToPath(new URL('window-zoom.m', import.meta.url));

// Node-API is ABI stable. Build both slices so the same renderer build can
// be packaged for Intel and Apple Silicon without downloading Electron headers.
export function buildWindowZoom() {
  if (process.platform !== 'darwin') return;
  const output = path.join(root, 'dist/native/window-zoom.node');
  if (existsSync(output) && statSync(output).mtimeMs >= Math.max(
    statSync(source).mtimeMs, statSync(fileURLToPath(import.meta.url)).mtimeMs,
  )) return;
  const headers = path.resolve(path.dirname(process.execPath), '../include/node');
  if (!existsSync(path.join(headers, 'node_api.h'))) throw new Error('Node-API headers missing in ' + headers);
  mkdirSync(path.dirname(output), { recursive: true });
  execFileSync('/usr/bin/clang', [
    '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0',
    '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup',
    '-framework', 'Cocoa', '-framework', 'QuartzCore', '-framework', 'IOSurface',
    '-I', headers, source, '-o', output,
  ], { stdio: 'inherit' });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildWindowZoom();
