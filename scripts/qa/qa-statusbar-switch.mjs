/** Check status-bar request counts and visibility in an isolated Electron profile. Build first. */
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
const output = fileURLToPath(new URL('../../.qa/statusbar-budget/', import.meta.url));
await mkdir(output, { recursive: true });
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'pi-statusbar-qa-')));
let app;
try {
  const cwd = path.join(root, 'workspace');
  await mkdir(cwd);
  const desktop = await launchProjectDesktop(cwd, path.join(root, 'profile'), 1120, 760);
  app = desktop.app;
  const main = desktop.page;
  await app.evaluate(({ ipcMain }) => {
    globalThis.statusbarQa = { scans: [], releases: [] };
    ipcMain.removeHandler('pi:runtime-services');
    ipcMain.handle('pi:runtime-services', async (_event, input) => {
      globalThis.statusbarQa.scans.push(input);
      if (input.mode === 'refresh') await new Promise(resolve => globalThis.statusbarQa.releases.push(resolve));
      return { services: [], supported: true, scannedAt: Date.now(), warning: '',
        summary: { related: 0, total: 0, agent: 0, workspace: 0, other: 0 } };
    });
  });
  const other = path.join(root, 'other');
  await mkdir(other);
  await seedSpatialPages(main, path.join(root, 'profile', 'studio.sqlite'), cwd, other);
  await main.reload();
  await main.locator('.spatial-shell').waitFor();
  await main.locator('.launch-screen').waitFor({ state: 'hidden' });
  const trigger = main.locator('.cc-launcher');
  async function switchSpace(name) {
    const expand = main.getByRole('button', { name: '展开侧边栏', exact: true });
    if (await expand.isVisible()) await expand.click();
    await main.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await main.getByRole('menuitemradio', { name, exact: true }).click();
  }
  async function openThread(title) {
    await main.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
    await main.locator('.spatial-board-card').filter({ hasText: title }).click();
    await main.locator('.t2-thread-tabs').waitFor();
    const expand = main.getByRole('button', { name: '展开侧边栏', exact: true });
    if (await expand.isVisible()) await expand.click();
    await trigger.waitFor();
  }
  const readCalls = () => app.evaluate(() => globalThis.statusbarQa.scans);
  await openThread('检查工作区磁盘占用');
  const count = (await readCalls()).length;
  for (const title of ['优化空间桌面的导航体验', '补充打包说明', '验证账号支持的模型', '了解应用架构']) {
    await switchSpace('能力中心');
    await main.locator('.spatial-subnav').waitFor();
    assert.ok(await trigger.isVisible());
    assert.equal(await trigger.getAttribute('aria-label'), '控制中心');
    await switchSpace('项目空间');
    await openThread(title);
  }
  assert.equal((await readCalls()).length, count);
  console.log('Four menu round trips across five conversations in one workspace produced zero additional scan requests');

  await trigger.click();
  const dialog = main.getByRole('dialog', { name: '控制中心', exact: true });
  await dialog.locator('.cc-list button').filter({ hasText: '本机服务' }).click();
  const refresh = dialog.getByRole('button', { name: '刷新运行服务', exact: true });
  await refresh.click();
  assert.ok(await trigger.isVisible());
  assert.ok(await dialog.locator('.cc-list').isVisible());
  assert.equal(await refresh.getAttribute('aria-busy'), 'true');
  assert.equal((await readCalls()).at(-1)?.mode, 'refresh');
  await app.evaluate(() => globalThis.statusbarQa.releases.splice(0).forEach(release => release()));
  await dialog.getByRole('button', { name: '关闭控制中心' }).click();
  await dialog.waitFor({ state: 'detached' });
  await main.locator('.studio-sidebar-brand').screenshot({ path: path.join(output, 'sidebar-actions.png'), scale: 'css', animations: 'disabled' });
  console.log('A held manual refresh kept the rest of the status bar visible; opening details and manual refresh still requested current data.');
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
