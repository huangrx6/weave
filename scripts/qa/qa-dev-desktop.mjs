import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import electron from 'electron';
import { chromium } from 'playwright-core';
import { devServer } from '../../electron/main/core/dev-server.cjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const env = { ...process.env, PI_STUDIO_DEV: '1' };
for (const key of ['PI_STUDIO_DB', 'PI_STUDIO_USER_DATA', 'PI_WORKSPACE', 'ELECTRON_RUN_AS_NODE']) delete env[key];

export function launchDevDesktop() {
  // Playwright's Electron loader changes the OS credential store. Start the
  // real executable normally, then attach only to its local renderer.
  const child = spawn(electron, ['.', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0'],
    { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  async function connect() {
    const url = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('无法连接开发桌面')), 45000);
      const finish = value => { clearTimeout(timeout); resolve(value); };
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.stderr.on('data', chunk => {
        const match = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]+)/.exec(String(chunk));
        if (match) finish(match[1]);
      });
      closed.then(() => { clearTimeout(timeout); reject(new Error('请先正常退出已打开的 Weave 开发实例')); });
    });
    const browser = await chromium.connectOverCDP(url);
    const context = browser.contexts()[0];
    const prefix = devServer(env.WEAVE_DEV_PORT).origin + '/';
    const main = p => p.url().startsWith(prefix) && !p.url().includes('menubar');
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const current = context.pages().find(main);
      if (current) return current;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('未加载开发渲染入口，检查 pnpm run web');
  }
  async function close() {
    if (child.exitCode == null && !child.signalCode && child.pid) {
      if (process.platform === 'darwin') {
        const quit = spawnSync('swift', ['-e', 'import AppKit; NSRunningApplication(processIdentifier:' + child.pid + ')?.terminate()'], { timeout: 15000 });
        if (quit.status !== 0) child.kill('SIGTERM');
      } else child.kill('SIGTERM');
      await closed;
    }
  }
  return { child, connect, close };
}
