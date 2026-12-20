// Use real project registration in an isolated profile. Stub the native picker and remote inventory, without making any SSH connections.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(root + 'covers-');
const workspace = profile + '/workspace';
const paths = ['Design/Atlas', 'Lab/Atlas', 'Projects/飞行日记'].map(name => workspace + '/' + name);
let app, page;
const errors = [];
async function start() {
  ({ app, page } = await launchTestDesktop(workspace, profile + '/data', 1320, 840));
  page.on('pageerror', err => errors.push(err.message));
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.locator('.project-nav [aria-label="全部项目"]').click();
}
try {
  for (const path of paths) await mkdir(path, { recursive: true });
  await start();
  const box = page.locator('.project-launcher-dialog');
  const open = () => page.locator('.project-nav-head [aria-label="添加项目"]').click();
  const button = name => box.getByRole('button', { name, exact: true });
  const preview = () => box.locator('.project-cover img').getAttribute('src');
  async function checkRapidPaging() {
    const image = await preview();
    const first = () => box.locator('.cover-picker-grid button').first().getAttribute('aria-label');
    const initial = await first();
    for (const direction of ['下一组配图', '上一组配图']) {
      await button(direction).dblclick();
      assert.notEqual(await first(), initial);
      assert.ok(await page.evaluate(() => window.getSelection().isCollapsed), direction);
      await button(direction).click();
      assert.equal(await first(), initial);
      await button(direction).click({ clickCount: 3 });
      assert.ok(await page.evaluate(() => window.getSelection().isCollapsed), direction);
      assert.equal(await first(), initial);
      assert.equal(await preview(), image);
    }
  }
  const pick = async directory => {
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: !dir, filePaths: dir ? [dir] : [] });
    }, directory);
    await box.locator('.project-launcher-primary-strip').click();
    if (!directory) return;
    await box.waitFor({ state: 'detached' });
    await page.locator('.gallery-identity img').waitFor();
  };
  const card = path => page.locator('.spatial-folder-card').filter({ hasText: path.split('/').at(-2) });
  const home = () => page.locator('.project-nav [aria-label="全部项目"]').click();
  async function check(name, theme = 'light') {
    await page.mouse.move(0, 0);
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    await box.waitFor();
    const overflow = await box.evaluate(async el => {
      await Promise.all([...el.querySelectorAll('img')].map(img => img.decode()));
      await Promise.allSettled(el.getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished));
      return [el, ...el.querySelectorAll('.project-launcher-stage-body, .cover-picker-grid, footer, .project-launcher-row')]
        .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className);
    });
    assert.deepEqual(overflow, [], name);
    if (process.env.WEAVE_PROJECT_PREVIEW) {
      await box.screenshot({ path: root + 'project-art-review/' + name + '.png', scale: 'css', animations: 'disabled' });
    }
  }
  await open();
  await check('empty');
  const size = () => box.evaluate(el => [el.offsetWidth, el.offsetHeight]);
  const initialSize = await size();
  assert.ok(Math.abs(initialSize[0] - initialSize[1] * 1.5) <= 2);
  await checkRapidPaging();
  const names = new Set();
  for (let i = 0; i < 3; i++) {
    for (const label of await box.locator('.cover-picker-grid button').evaluateAll(items => items.map(item => item.ariaLabel))) names.add(label);
    await button('下一组配图').click();
    await check('group' + (i + 1));
  }
  assert.equal(names.size, 36);
  await button('渡轮').press('ArrowRight');
  assert.equal(await button('温室').getAttribute('aria-pressed'), 'true');
  await button('灯塔').click();
  const chosen = await preview();
  await pick(null);
  await page.waitForFunction(() => !document.querySelector('.project-launcher-primary-strip')?.disabled);
  await button('下一组配图').click();
  assert.equal(await preview(), chosen);
  await pick(paths[0]);
  assert.equal(await page.locator('.gallery-identity img').getAttribute('src'), chosen);
  await home();
  for (const path of paths.slice(1)) {
    await open();
    assert.notEqual(await preview(), chosen);
    await pick(path);
    await home();
  }
  await open();
  await check('light');
  assert.deepEqual(await size(), initialSize, 'adding a project must not resize the launcher');
  await check('dark', 'dark');
  assert.equal(await box.locator('.project-launcher-row').count(), 3);
  for (const parent of ['Design', 'Lab']) await box.getByText(parent, { exact: true }).waitFor();
  await pick(paths[0]);
  assert.equal(await page.locator('.gallery-identity img').getAttribute('src'), chosen);
  await home();
  const edit = async () => {
    await card(paths[0]).hover();
    await card(paths[0]).locator('.spatial-folder-edit').click();
    assert.equal(await preview(), chosen);
    assert.equal(await button('保存配图').isDisabled(), true);
  };
  await edit();
  await checkRapidPaging();
  assert.equal(await button('保存配图').isDisabled(), true);
  await button('随机').click();
  assert.notEqual(await preview(), chosen);
  await button('取消').click();
  await box.waitFor({ state: 'detached' });
  await edit();
  await button('天文台').click();
  const changed = await preview();
  await check('edit');
  const [editWidth, editHeight] = await size();
  assert.ok(editWidth < initialSize[0] && editWidth <= 720 && Math.abs(editWidth - editHeight * 1.5) <= 2);
  assert.equal(await box.locator('.project-launcher-edit-name span').innerText(), 'Design');
  await button('保存配图').click();
  await box.waitFor({ state: 'detached' });
  assert.equal(await card(paths[0]).locator('img').getAttribute('src'), changed);
  const other = await card(paths[1]).locator('img').getAttribute('src');
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('pi:remote-hosts-list');
    ipcMain.removeHandler('pi:remote-workspaces-list');
    ipcMain.handle('pi:remote-hosts-list', () => ({ hosts: [{
      id: 'lab', name: '开发环境', host: 'lab.example.test', username: 'demo', port: 22,
      lastStatus: 'unknown', riskTier: 'dev', defaultWorkdir: '/data/projects',
    }] }));
    ipcMain.handle('pi:remote-workspaces-list', () => [{ id: 'atlas', name: 'Atlas', remotePath: '/data/projects/Atlas' }]);
  });
  await open();
  await button('纸鹤').click();
  const beforeSwitch = await preview();
  await box.getByText('开发环境', { exact: true }).click();
  await box.getByText('/data/projects/Atlas').waitFor();
  assert.equal(await box.locator('.cover-picker').count(), 0);
  await check('remote', 'dark');
  assert.deepEqual(await size(), initialSize, 'host changes must not resize the launcher');
  await box.locator('.project-launcher-env-row').first().click();
  assert.equal(await preview(), beforeSwitch);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(400, 400);
    win.setContentSize(500, 600);
  });
  await page.waitForFunction(() => innerWidth <= 510);
  await check('narrow');
  await button('纸鹤').press('ArrowUp');
  assert.equal(await button('相机').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await box.waitFor({ state: 'detached' });
  await app.close();
  await start();
  for (const [path, src] of [[paths[0], changed], [paths[1], other]]) {
    assert.equal(await card(path).locator('img').getAttribute('src'), src);
  }
  assert.deepEqual(errors, []);
  console.log('Project covers passed: all 36 choices, keyboard, cancel, add, reopen, edit, duplicate names, restart, narrow and both themes.');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
