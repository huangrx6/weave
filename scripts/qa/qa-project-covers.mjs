// Use real project registration in an isolated profile. Stub the native picker and remote inventory, without making any SSH connections.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { projectCoverCatalog } from '../../web/src/shell/spatial/project-cover-catalog.ts';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(root + 'covers-');
const workspace = profile + '/workspace';
const paths = ['Design/Atlas', 'Lab/Atlas', 'Projects/飞行日记'].map(name => workspace + '/' + name);
let app, page;
const errors = [];
async function start() {
  ({ app, page } = await launchProjectDesktop(workspace, profile + '/data', 1320, 840));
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
  async function checkRapidSwitching() {
    const image = await preview();
    const first = () => box.locator('.cover-picker-grid button').first().getAttribute('aria-label');
    const initial = await first();
    for (const style of ['微缩工坊', '彩绘手记']) {
      await group(style).dblclick();
      assert.notEqual(await first(), initial);
      assert.ok(await page.evaluate(() => window.getSelection().isCollapsed), style);
      await group('层叠纸景').click({ clickCount: 3 });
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
    await page.locator('.gallery-identity').waitFor();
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
      return [el, ...el.querySelectorAll('.project-launcher-stage-body, .cover-picker, .cover-picker-grid, .cover-picker-bar, .cover-picker [role=radio], footer, .project-launcher-row')]
        .filter(node => node.scrollWidth > node.clientWidth + 1 ||
          (node.matches('.cover-picker') && node.scrollHeight > node.clientHeight + 1)).map(node => node.className);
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
  assert.equal(await box.locator('.cover-picker').count(), 0);
  await pick(null);
  await page.waitForFunction(() => !document.querySelector('.project-launcher-primary-strip')?.disabled);
  await pick(paths[0]);
  assert.equal(await page.locator('.gallery-identity img').count(), 0);
  await home();
  const showEditor = async () => {
    const first = page.locator('.spatial-folder-card').filter({hasText: 'Atlas'}).first();
    await first.hover();
    await first.locator('.spatial-folder-edit').click();
    await box.waitFor();
  };
  await showEditor();
  assert.ok(await button('移除配图').isDisabled());
  const sources = new Set();
  const group = name => box.getByRole('radio', { name, exact: true });
  const radios = name => box.getByRole('radiogroup', { name }).getByRole('radio');
  assert.deepEqual(await radios('配图风格').allTextContents(), projectCoverCatalog.map(style => style.name));
  let selected;
  for (const { name: style, themes } of projectCoverCatalog) {
    await group(style).click();
    assert.equal(await group(style).getAttribute('aria-checked'), 'true');
    assert.deepEqual(await radios('配图主题').allTextContents(), themes.map(theme => theme.title));
    for (const { title, covers } of themes) {
      await group(title).click();
      assert.equal(await group(title).getAttribute('aria-checked'), 'true');
      if (selected) assert.equal(await preview(), selected);
      const thumbnails = box.locator('.cover-picker-grid button');
      const labels = Object.values(covers);
      assert.deepEqual(await thumbnails.evaluateAll(items => items.map(item => item.ariaLabel)), labels);
      for (const src of await thumbnails.locator('img').evaluateAll(images => images.map(img => img.src))) sources.add(src);
      await button(labels[2]).click();
      assert.equal(await box.locator('.cover-picker-caption').textContent(), labels[2]);
      selected = await preview();
      for (const mode of ['light', 'dark']) await check(title + '-' + mode, mode);
    }
  }
  const previous = await preview();
  await group('毛毡小铺').press('ArrowRight');
  assert.equal(await group('彩绘手记').getAttribute('aria-checked'), 'true');
  await group('童趣拾光').press('ArrowRight');
  assert.equal(await group('日常灵感').getAttribute('aria-checked'), 'true');
  assert.equal(await preview(), previous, 'Browsing another collection keeps the selected cover');
  await button('移除配图').click();
  assert.ok(await button('保存配图').isDisabled());
  assert.equal(sources.size, 240);
  await group('童趣拾光').click();
  await button('渡轮').press('ArrowRight');
  assert.equal(await button('复古电脑').getAttribute('aria-pressed'), 'true');
  await button('工具箱').press('ArrowRight');
  assert.equal(await button('登山包').getAttribute('aria-pressed'), 'true');
  await button('望远镜').press('ArrowRight');
  assert.equal(await button('蓝章鱼').getAttribute('aria-pressed'), 'true');
  await button('船锚').press('ArrowRight');
  assert.equal(await button('温室').getAttribute('aria-pressed'), 'true');
  await button('灯塔').click();
  const chosen = await preview();
  await group('微缩工坊').click();
  assert.equal(await preview(), chosen);
  await button('保存配图').click();
  await box.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.spatial-folder-card img').getAttribute('src'), chosen);
  for (const path of paths.slice(1)) {
    await open();
    await pick(path);
    assert.equal(await page.locator('.gallery-identity img').count(), 0);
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
  await checkRapidSwitching();
  assert.equal(await button('保存配图').isDisabled(), true);
  await button('随机').click();
  assert.equal(await group('层叠纸景').getAttribute('aria-checked'), 'true');
  assert.equal(await group('纸上风光').getAttribute('aria-checked'), 'true');
  assert.equal(await box.locator('.cover-picker-grid [aria-pressed=true]').count(), 1);
  assert.notEqual(await preview(), chosen);
  await button('取消').click();
  await box.waitFor({ state: 'detached' });
  await edit();
  await button('天文台').click();
  await group('彩绘手记').click();
  await group('户外漫游').click();
  await button('小睡的狐狸').click();
  const changed = await preview();
  await check('edit');
  const [editWidth, editHeight] = await size();
  assert.ok(editWidth < initialSize[0] && editWidth <= 720 && Math.abs(editWidth - editHeight * 1.5) <= 2);
  assert.equal(await box.locator('.project-launcher-edit-name span').innerText(), 'Design');
  await button('保存配图').click();
  await box.waitFor({ state: 'detached' });
  assert.equal(await card(paths[0]).locator('img').getAttribute('src'), changed);
  assert.equal(await card(paths[1]).locator('img').count(), 0);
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
  assert.equal(await box.locator('.cover-picker').count(), 0);
  await box.getByText('开发环境', { exact: true }).click();
  await box.getByText('/data/projects/Atlas').waitFor();
  assert.equal(await box.locator('.cover-picker').count(), 0);
  await check('remote', 'dark');
  assert.deepEqual(await size(), initialSize, 'host changes must not resize the launcher');
  await box.locator('.project-launcher-env-row').first().click();
  assert.equal(await box.locator('.cover-picker').count(), 0);
  await button('取消').click();
  await showEditor();
  await group('彩绘手记').click();
  assert.equal(await button('小睡的狐狸').getAttribute('aria-pressed'), 'true');
  await group('童趣拾光').click();
  await button('纸鹤').click();
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setMinimumSize(400, 400);
    win.setContentSize(500, 600);
  });
  await page.waitForFunction(() => innerWidth <= 510);
  await check('narrow');
  const above = await button('纸鹤').evaluate(node => [...node.parentElement.children].reverse()
    .find(other => other.offsetLeft === node.offsetLeft && other.offsetTop < node.offsetTop)?.ariaLabel);
  assert.ok(above);
  await button('纸鹤').press('ArrowUp');
  assert.equal(await button(above).getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await box.waitFor({ state: 'detached' });
  await app.close();
  await start();
  assert.equal(await card(paths[0]).locator('img').getAttribute('src'), changed);
  assert.equal(await card(paths[1]).locator('img').count(), 0);
  const reopened = page.locator('.project-launcher-dialog');
  await card(paths[0]).hover();
  await card(paths[0]).locator('.spatial-folder-edit').click();
  assert.equal(await reopened.getByRole('button', { name: '小睡的狐狸' }).getAttribute('aria-pressed'), 'true');
  await reopened.getByRole('button', { name: '移除配图' }).click();
  await reopened.getByRole('button', { name: '保存配图' }).click();
  await reopened.waitFor({ state: 'detached' });
  assert.equal(await card(paths[0]).locator('img').count(), 0);
  await page.reload();
  await card(paths[0]).waitFor();
  assert.equal(await card(paths[0]).locator('img').count(), 0);
  assert.deepEqual(errors, []);
  console.log('Project covers passed:', sources.size, 'choices, style and theme selection, keyboard, cancel, add, reopen, edit, duplicate names, restart, narrow and both themes.');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
