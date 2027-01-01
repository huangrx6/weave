/** Run after the renderer build. Only the isolated profile is changed. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { WEAVE_PALETTE } from '../../web/src/shared/lib/preferences.ts';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';
import { textContrast } from './fixtures/text-contrast.mjs';

await mkdir('.qa', { recursive: true });
const profile = await mkdtemp(path.resolve('.qa/interface-a11y-'));
let app;
try {
  const workspace = path.join(profile, 'demo');
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, profile, 1360, 846);
  app = desktop.app;
  const { page } = desktop;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const brand = page.getByRole('button', { name: '切换空间，Weave', exact: true });
  assert.equal(await brand.getAttribute('aria-expanded'), 'false');
  await brand.press('ArrowDown');
  const spaces = page.getByRole('menu', { name: '切换空间' });
  await spaces.locator('[aria-checked=true]:focus').waitFor();
  assert.equal(await spaces.locator('[aria-checked=true]').innerText(), '聊天空间');
  assert.equal(await brand.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  await spaces.waitFor({ state: 'hidden' });
  assert.equal(await brand.getAttribute('aria-expanded'), 'false');
  assert.ok(await brand.evaluate(node => node.matches(':focus')));
  const space = async name => {
    await brand.click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
  };
  await space('项目空间');
  await page.locator('.spatial-workspace[data-page=desktop]').waitFor();
  await app.evaluate(({ ipcMain }) => {
    const row = { id: 'qa-rename', title: '测试草稿', createdAt: Date.now(), updatedAt: Date.now() };
    ipcMain.removeHandler('pi:temporary-history');
    ipcMain.handle('pi:temporary-history', () => [row]);
    ipcMain.removeHandler('pi:temporary-rename');
    ipcMain.handle('pi:temporary-rename', (_, { title }) => {
      if (title === '模拟失败') throw new Error('重命名失败');
      row.title = title;
      return row;
    });
  });
  await space('聊天空间');
  const input = page.getByRole('textbox', { name: '聊天消息' });
  await input.focus();
  await page.keyboard.insertText('$');
  const list = page.getByRole('listbox', { name: '引用类别' });
  await list.waitFor({ timeout: 5000 });
  const count = await list.getByRole('option').count();
  assert.ok(count > 1);
  await page.getByRole('status').filter({ hasText: `${count} 个候选项` }).waitFor({ state: 'attached' });
  assert.equal(await input.getAttribute('aria-expanded'), null);
  assert.equal(await input.getAttribute('aria-controls'), await list.getAttribute('id'));
  for (const key of ['ArrowDown', 'ArrowUp']) {
    await page.keyboard.press(key);
    assert.equal(await input.getAttribute('aria-activedescendant'), await list.locator('[aria-selected=true]').getAttribute('id'));
    assert.equal(await input.evaluate(el => el.matches(':focus')), true);
  }
  if (process.env.AXE_PATH) {
    await page.evaluate(await readFile(process.env.AXE_PATH, 'utf8'));
    const violations = await input.evaluate(async node => (await window.axe.run(node, { runOnly: ['aria-allowed-attr'] })).violations);
    assert.deepEqual(violations, []);
  }
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'hidden' });
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  assert.equal(await input.evaluate(el => el.matches(':focus')), true);

  const rename = page.getByRole('textbox', { name: '聊天名称', exact: true });
  const historyTitle = name => page.locator('.temp-history-row').getByText(name, { exact: true });
  for (const [initial, next] of [['测试草稿', null], ['测试草稿', '第一版'], ['第一版', '第二版']]) {
    await historyTitle(initial).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '重命名' }).click();
    assert.deepEqual(await rename.evaluate(el => [el.name, el.autocomplete, el.value, el.selectionStart, el.selectionEnd]),
      ['inline-rename', 'off', initial, 0, initial.length]);
    if (next === '第一版') {
      await rename.fill('模拟失败');
      await rename.press('Enter');
      await page.locator('.inline-rename [role=alert]').waitFor();
      assert.equal(await rename.getAttribute('aria-invalid'), 'true');
      assert.equal(await rename.inputValue(), '模拟失败');
      assert.ok(await rename.evaluate(el => el.matches(':focus') && document.getElementById(el.getAttribute('aria-describedby'))));
    }
    await rename.fill(next ?? '取消更改');
    await rename.press(next ? 'Enter' : 'Escape');
    await historyTitle(next ?? initial).waitFor();
  }
  console.log('Space menu, chat suggestions, rename cancellation, retry and repeated saves passed.');
  await space('系统设置');
  await page.locator('[data-settings-page="about"]').click();
  const mark = page.locator('.about-wordmark');
  await mark.waitFor();
  assert.equal(await mark.ariaSnapshot(), '- img "Weave"');
  if (process.env.AXE_PATH) {
    const violations = await page.evaluate(async () => (await window.axe.run({
      include: ['.about-wordmark', '.studio-sidebar-brand-btn'],
    }, { runOnly: ['aria-prohibited-attr', 'label-content-name-mismatch'] })).violations);
    assert.deepEqual(violations, []);
  }
  console.log('Single accessible wordmark and space switcher name passed.');
  await page.locator('[data-settings-page="general"]').click();
  const select = page.getByRole('button', { name: '工作步骤收起时机，回答结束后', exact: true });
  await select.click();
  await page.getByRole('option', { name: '保持展开' }).click();
  await page.getByRole('button', { name: '工作步骤收起时机，保持展开', exact: true }).waitFor();
  await page.locator('[data-settings-page="terminal"]').click();
  const preview = page.locator('.terminal-settings-preview');
  await preview.waitFor();
  const labels = page.locator('.spatial-settings-nav .nav-section-label');
  await labels.first().waitFor();
  const terminal = preview.locator('.terminal-settings-caption, .terminal-settings-meta, .t-dim');
  const ratios = { sidebar: [], preview: [] };
  // The shell paints the translucent layer. Supply only the backing image's
  // extreme color so the test doesn't apply a second veil to the sidebar.
  {
    const id = WEAVE_PALETTE;
    for (const theme of ['light', 'dark']) {
      await page.evaluate(({ id, theme }) => {
        Object.assign(document.documentElement.dataset, { theme, palette: id });
      }, { id, theme });
      for (const opacity of [null, 0, 0.15, 0.3, 0.45, 0.6, 0.68, 0.76, 1]) {
        await page.evaluate(({ opacity, theme }) => {
          const root = document.documentElement;
          root.style.setProperty('--background-surface-opacity', String(opacity ?? 0.76));
          root.style.setProperty('--qa-wallpaper', theme === 'dark' ? 'white' : 'black');
          const app = document.querySelector('.app');
          app.classList.toggle('has-custom-background', opacity !== null);
          app.style.background = opacity === null ? '' : 'var(--qa-wallpaper)';
        }, { opacity, theme });
        const result = await labels.evaluateAll(textContrast);
        assert.ok(Math.min(...result) >= 4.5, `${id} ${theme} wallpaper ${opacity}: ${result}`);
        ratios.sidebar.push(...result);
      }
      for (const bg of ['', '#101828', '#f5f6ff', '#777777']) {
        await preview.evaluate((node, bg) => {
          node.removeAttribute('data-terminal-theme');
          node.style.setProperty('--terminal-bg', bg);
        }, bg);
        const result = await terminal.evaluateAll(textContrast);
        assert.ok(result.length >= 3 && Math.min(...result) >= 4.5, `${id} ${theme} terminal ${bg}: ${result}`);
        ratios.preview.push(...result);
      }
    }
  }
  for (const [key, values] of Object.entries(ratios)) console.log(key, values.length, Math.min(...values).toFixed(2));
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}

// Use the standalone menu-bar renderer with no real application actions.
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const menu = await browser.newPage();
  menu.setDefaultTimeout(5000);
  await menu.addInitScript(() => {
    window.piMenuBarApi = { state: async () => null, onState: () => {} };
  });
  await menu.route('**/*', route => {
    const { pathname } = new URL(route.request().url());
    if (!pathname.startsWith('/web/') && pathname !== '/assets/icon.png') return route.abort();
    return route.fulfill({ path: path.resolve('.' + pathname),
      contentType: /\.m?js$/.test(pathname) ? 'text/javascript' : undefined });
  });
  await menu.goto('http://localhost/web/menubar/index.html');
  await menu.locator('#clear-recent').evaluate(node => { node.disabled = true; });
  await menu.locator('#more').focus();
  for (const [key, id] of [
    ['ArrowDown', 'settings'], ['ArrowDown', 'check-updates'], ['ArrowDown', 'quit'],
    ['ArrowDown', 'settings'], ['End', 'quit'], ['Home', 'settings'], ['ArrowUp', 'quit'], ['Escape', 'more'],
  ]) {
    await menu.keyboard.press(key);
    assert.equal(await menu.evaluate(() => document.activeElement.id), id, key);
  }
  console.log('Menu bar focus, wrapping and disabled items passed.');
} finally {
  await browser.close();
}
