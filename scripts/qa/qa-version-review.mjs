// Isolated visual fixtures. No real checks, downloads, installation or restart.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const out = fileURLToPath(new URL('../../.qa/version-review/', import.meta.url));
await mkdir(out, { recursive: true });
const profile = await mkdtemp(path.join(out, 'profile-'));
const workspace = path.join(profile, 'learning-scout');
await mkdir(workspace);
let app, page;
const errors = [];
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  page.on('pageerror', e => errors.push(e.message));
  const initial = { currentVersion: '0.0.24', state: 'idle', currentBuildId: '20261217.0412' };
  const available = { ...initial, state: 'available', latestVersion: '0.0.25', packageSize: 142606336, publishedAt: '2026-12-18',
    releaseNotes: '## 工作区与导航\n- 侧栏收放时保持列表位置，减少切换页面时的跳动。\n- 增加返回更新面板的快捷入口。\n## 开发体验\n- Git 设置支持预览差异布局和长行换行效果。\n- 改进窄窗口下的文件预览与分栏布局。' };
  await app.evaluate(({ ipcMain }, initial) => {
    const replace = (key, fn) => { ipcMain.removeHandler('pi:' + key); ipcMain.handle('pi:' + key, fn); };
    replace('update-state', () => initial);
    replace('check-for-updates', () => ({ ...initial, state: 'checking' }));
    replace('download-update', () => ({ ...initial, state: 'downloading', latestVersion: '0.0.25' }));
    replace('install-update', () => { globalThis.qaInstallRequested = true; });
  }, initial);
  const session = await page.context().newCDPSession(page);
  const resize = async width => {
    await session.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.waitForTimeout(120);
  };
  const send = data => app.evaluate(({ BrowserWindow }, data) => BrowserWindow.getAllWindows()[0].webContents.send('pi:update-state', data), data);
  const select = id => page.locator('[data-settings-page="' + id + '"]').click();
  const button = name => page.getByRole('button', { name, exact: true });
  const capture = async name => {
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(340);
    const overflow = await page.locator('.git-diff-settings,.about-intro,.about-versions,.update-summary,.update-body,.update-footer')
      .evaluateAll(rows => rows.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className));
    assert.deepEqual(overflow, [], name);
    await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css' });
    console.log(name);
  };
  const captureGit = async name => {
    await select('git');
    const settings = page.locator('.git-settings.settings-preference-page');
    const diff = settings.locator('.git-diff-settings');
    const layout = diff.getByRole('group', { name: '默认差异布局' });
    await layout.waitFor();
    await diff.getByRole('switch', { name: '长行自动换行' }).waitFor();
    assert.equal(await settings.locator('details.git-diff-example').evaluate(example => example.open), false);
    await capture(name);
    const centers = await layout.getByRole('button').evaluateAll(nodes =>
      nodes.map(n => n.getBoundingClientRect().y + n.getBoundingClientRect().height / 2));
    assert.ok(centers.length === 3 && Math.max(...centers) - Math.min(...centers) < 1, JSON.stringify(centers));
  };
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    await captureGit(theme + '-git');
    await resize(1060);
    await captureGit(theme + '-git-narrow');
    await session.send('Emulation.clearDeviceMetricsOverride');
    await select('about');
    await page.locator('.about-versions').waitFor();
    await capture(theme + '-about');
    await page.emulateMedia({ reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
    await button('检查更新').click();
    const panel = page.locator('.detail-dialog.update-dialog');
    const shot = async (data, name) => {
      await send(data);
      await page.locator('.detail-dialog.update-dialog.is-' + data.state).waitFor();
      await capture(theme + '-' + name);
    };
    await panel.getByText('正在检查更新', { exact: true }).waitFor();
    await capture(theme + '-checking');
    await button('复制版本信息').waitFor();
    const moving = await panel.locator('.update-progress-track.is-waiting')
      .evaluate(el => getComputedStyle(el, '::after').animationName !== 'none');
    assert.equal(moving, theme === 'light');
    await shot({ ...initial, state: 'up-to-date', checkedAt: Date.now() }, 'latest');
    await shot({ ...initial, state: 'error', error: '暂时无法连接更新服务，请检查网络连接。' }, 'error');
    await button('重新检查').click();
    await panel.getByText('正在检查更新', { exact: true }).waitFor();
    await shot({ ...available, updateKind: 'same-version', latestVersion: initial.currentVersion,
      currentBuildId: 'current'.repeat(10), latestBuildId: 'latest'.repeat(10),
      releaseNotes: available.releaseNotes.repeat(6) }, 'same-build');
    await button('展开全部').click();
    await button('收起').click();
    await shot(available, 'available');
    await button('下载更新').click();
    await panel.getByText('正在获取进度').waitFor();
    const download = { ...available, state: 'downloading', progress: 62, transferred: 14302822, total: 23069067, bytesPerSecond: 3370000 };
    await shot(download, 'download');
    await panel.getByRole('button', { name: '关闭', exact: true }).click();
    await panel.waitFor({ state: 'detached' });
    await capture(theme + '-background');
    await button('查看下载进度').click();
    await panel.waitFor();
    assert.equal(await panel.getByRole('progressbar').getAttribute('aria-valuenow'), '62');
    await resize(1060);
    await capture(theme + '-narrow');
    await session.send('Emulation.clearDeviceMetricsOverride');
    await shot({ ...download, progress: 100 }, 'verify');
    await shot({ ...available, state: 'downloaded' }, 'ready');
    await button('铺满主区').click();
    await capture(theme + '-full');
    await button('立即重启并更新').click();
    await button('重启并更新').waitFor();
    await capture(theme + '-confirm');
    await button('稍后').click();
    await page.locator('dialog:modal').waitFor({ state: 'hidden' });
    assert.ok(!await app.evaluate(() => globalThis.qaInstallRequested));
    await button('稍后安装').click();
    await panel.waitFor({ state: 'detached' });
  }
  assert.deepEqual(errors, []);
} catch (error) {
  await page?.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
