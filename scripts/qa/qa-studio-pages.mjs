import ExcelJS from 'exceljs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop, runPaletteCommand } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { recordSpacing } from './fixtures/spacing.mjs';

const output = path.resolve(process.env.WEAVE_QA_CAPTURE || '.qa/studio-pages');
// Keep the workspace outside protected app data, just like a real project.
await mkdir('.qa', { recursive: true });
const profile = await mkdtemp(path.resolve('.qa/studio-pages-'));
const data = path.join(profile, 'data');
const workspace = path.join(profile, 'pi-studio-demo');
const other = path.join(profile, 'agent-workbench');
const errors = [];
const captures = [];
let app;
try {
  for (const directory of [output, workspace, other]) await mkdir(directory, { recursive: true });
  await writeFile(path.join(workspace, 'README.md'), '# Project');
  const book = new ExcelJS.Workbook();
  book.addWorksheet('概览').addRows([['名称', '数量'], ['测试样本', 123]]);
  book.addWorksheet('明细').addRow(['第二页']);
  await book.xlsx.writeFile(path.join(workspace, 'data.xlsx'));
  const desktop = await launchProjectDesktop(workspace, data, 1440, 900);
  app = desktop.app;
  const { page } = desktop;
  const pdf = await app.evaluate(async ({ BrowserWindow }) => {
    const sheet = new BrowserWindow({ show: false });
    try {
      const html = [1, 2, 3, 4].map(n => '<h1 style="break-before:page">Quarter ' + n + '</h1>').join('');
      await sheet.loadURL('data:text/html,' + encodeURIComponent(html));
      return (await sheet.webContents.printToPDF({ pageSize: 'A4' })).toString('base64');
    } finally {
      sheet.destroy();
    }
  });
  await writeFile(path.join(workspace, 'report.pdf'), Buffer.from(pdf, 'base64'));
  page.setDefaultTimeout(6500);
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.spatial-shell').waitFor();
  await seedSpatialPages(page, path.join(data, 'studio.sqlite'), workspace, other);
  const menu = async name => {
    const expand = page.getByRole('button', { name: '展开侧边栏', exact: true });
    if (await expand.isVisible()) await expand.click();
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByRole('menuitemradio', { name, exact: true }).click();
  };
  for (const [theme, width, height] of [['light', 1440, 900], ['dark', 1024, 700]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()
      .find(win => win.webContents.getURL().includes('index.html')).setContentSize(...size), [width, height]);
    await page.reload();
    await page.locator('.studio-sidebar-toggle').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await menu('系统设置');
    await page.locator('.settings-nav-row[data-settings-page="appearance"]').click();
    await page.locator('.theme-choice').filter({ hasText: theme === 'dark' ? '深色' : '浅色' }).click();
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    const shot = async name => {
      await page.waitForTimeout(370);
      await page.locator('.spatial-workspace .page-mask[data-loading=true]').first().waitFor({ state: 'hidden', timeout: 15_000 });
      const result = await page.evaluate(() => {
        const problems = [];
        const shell = document.querySelector('.rw-frame[data-mode="detail"]:not([hidden]) .rw-shell')
          ?? document.querySelector('.spatial-workspace');
        if (!shell?.innerText.trim()) problems.push('blank page');
        if (shell?.innerText.includes('Error invoking remote method')) problems.push('raw IPC error');
        if (shell?.querySelector('.ds-notice[role=alert]')?.checkVisibility()) problems.push('unexpected development warning');
        if (document.documentElement.scrollWidth > innerWidth) problems.push('viewport overflow');
        for (const el of document.querySelectorAll(':is(.spatial-workspace, .rw-shell) :is(button, input)')) {
          if (!el.getClientRects().length || el.closest('[inert], [aria-hidden=true]')) continue;
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          if (style.visibility !== 'visible' || !rect.width || rect.y > innerHeight || rect.bottom < 0) continue;
          if (rect.right > innerWidth + 1 || rect.left < -1) {
            let parent = el.parentElement;
            while (parent && !['scroll','auto'].includes(getComputedStyle(parent).overflowX)) parent = parent.parentElement;
            if (!parent || parent.scrollWidth <= parent.clientWidth) problems.push('offscreen ' + el.outerHTML.slice(0, 90));
          }
        }
        return { width: innerWidth, height: innerHeight, problems: [...new Set(problems)] };
      });
      const file = theme + '-' + name.replace(/[^\p{L}\p{N}-]/gu, '-') + '.png';
      await page.screenshot({ path: path.join(output, file), scale: 'css' });
      await recordSpacing(page, name);
      console.log(file, result.problems);
      captures.push({ file, ...result });
    };
    const visit = async (prefix, selector) => {
      const rows = page.locator(selector);
      await rows.first().waitFor();
      const labels = await rows.evaluateAll(list => list.map(el => el.getAttribute('aria-label') || el.innerText.trim()));
      assert.ok(labels.length > 5);
      for (const [index, label] of labels.entries()) {
        const row = rows.nth(index);
        await row.click();
        await page.waitForFunction(([css, i]) => document.querySelectorAll(css)[i]?.getAttribute('aria-current') === 'page', [selector, index]);
        assert.equal(await row.getAttribute('aria-current'), 'page', label);
        await shot(prefix + '-' + index + '-' + label);
        if (label === '浏览器') {
          const group = page.getByRole('region', { name: '密码与自动填充', exact: true });
          await group.getByRole('button', { name: '添加' }).click();
          const dialog = page.getByRole('dialog', { name: '添加保存的密码' });
          await dialog.waitFor();
          await shot('password-dialog');
          await page.keyboard.press('Escape');
          await dialog.waitFor({ state: 'hidden' });
          const extensions = page.getByRole('switch', { name: '启用浏览器扩展程序' });
          await extensions.scrollIntoViewIfNeeded();
          await shot('browser-extensions');
        }
        if (label === 'Bot') {
          await page.locator('.agents-roles-toolbar').getByRole('tab', { name: 'Bot 模板', exact: true }).click();
          const search = page.getByRole('searchbox', { name: '搜索模板', exact: true });
          const cards = page.locator('.tm-char-card.is-template');
          const last = cards.last();
          await last.scrollIntoViewIfNeeded();
          assert.ok(await last.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'last template is reachable');
          await search.fill('项目经理');
          await page.waitForFunction(() => document.querySelectorAll('.tm-char-card.is-template').length === 1);
          await shot('template-filter');
          await search.clear();
        }
      }
    };
    await menu('项目空间');
    await page.locator('.spatial-folder-card').first().waitFor();
    await shot('desktop');
    await page.keyboard.press('ControlOrMeta+k');
    await page.locator('dialog.command-palette').getByRole('combobox').fill('项目');
    await shot('search');
    await page.keyboard.press('Escape');
    await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
    await page.locator('.spatial-board-card').first().waitFor();
    await shot('project');
    await runPaletteCommand(page, '打开项目文件面板');
    const files = page.locator('#spatial-files');
    await files.waitFor();
    const frame = page.locator('.rw-frame:has(#spatial-files)');
    if (await frame.getAttribute('data-mode') === 'split') {
      await frame.getByRole('button', { name: '铺满主区' }).click();
    }
    await page.locator('.rw-frame[data-mode="detail"] #spatial-files').waitFor();
    await files.getByRole('treeitem').filter({ hasText: 'README.md' }).click();
    await files.getByRole('button', { name: '查看文件源码' }).click();
    await files.locator('.monaco-editor .view-line').first().waitFor();
    await shot('source');
    await files.getByRole('treeitem').filter({ hasText: 'data.xlsx' }).click();
    await files.getByRole('table', { name: '概览 数据表' }).waitFor();
    await files.getByLabel('筛选当前工作表').fill('样本');
    await files.getByText('123', { exact: true }).waitFor();
    await files.getByText('明细', { exact: true }).click();
    await files.getByText('第二页', { exact: true }).waitFor();
    await shot('spreadsheet');
    await files.getByRole('treeitem').filter({ hasText: 'report.pdf' }).click();
    const stage = files.locator('.fv-stage');
    await stage.locator('.fv-pdf-page-wrap').nth(3).waitFor();
    await files.getByRole('button', { name: '切换页面侧栏' }).click();
    for (let i = 0; i < 4; i++) await files.getByRole('button', { name: '放大', exact: true }).click();
    const position = () => stage.evaluate(el => {
      const first = el.querySelector('.fv-pdf-page-wrap');
      return { left: first.getBoundingClientRect().left - el.getBoundingClientRect().left,
        horizontal: el.scrollWidth - el.clientWidth, x: el.scrollLeft, y: el.scrollTop };
    });
    const zoomed = await position();
    assert.ok(zoomed.horizontal > 0 && zoomed.left >= 0, 'Zoom must leave the left edge reachable ' + JSON.stringify(zoomed));
    await stage.evaluate(el => { el.scrollLeft = 60; });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await files.getByRole('button', { name: '第 3 页', exact: true }).click();
    const moved = await position();
    assert.equal(moved.x, 60, 'jumping pages preserves horizontal position');
    assert.ok(moved.y > 0);
    await shot('pdf');
    assert.deepEqual(await position(), moved, 'reduced motion lands immediately');
    const pageField = files.getByLabel('当前页码');
    const pan = () => stage.evaluate(async el => {
      el.scrollBy({ top: 64, left: 8 });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    });
    await pageField.focus();
    await pan();
    const reading = await position();
    assert.ok(reading.y > moved.y);
    await pageField.blur();
    assert.deepEqual(await position(), reading, 'leaving an unchanged page field preserves reading position');
    await pageField.fill('2');
    await pan();
    assert.equal(await pageField.inputValue(), '2', 'panning preserves an uncommitted page number');
    await pageField.press('Enter');
    assert.ok((await position()).y < moved.y);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.locator('.rw-actions > button[aria-label="关闭详情"]').click();
    await files.waitFor({ state: 'detached' });
    if (process.argv.includes('--files-only')) break;
    const openBoard = async title => {
      await page.locator('.spatial-board-card').filter({ hasText: title }).click();
    };
    const returnToProject = async () => {
      await menu('项目空间');
      await page.locator('.spatial-folder-open').filter({ hasText: 'pi-studio-demo' }).click();
    };
    await openBoard('了解应用架构');
    await page.locator('.weave-composer--chat .thread-model-trigger').click();
    await page.locator('.thread-picker').waitFor();
    await shot('picker');
    await page.keyboard.press('Escape');
    await page.locator('.thread-picker').waitFor({ state: 'hidden' });
    await returnToProject();
    await openBoard('检查工作区磁盘占用');
    await page.locator('.t2-chat-feed').waitFor();
    await shot('历史记录');
    for (const label of ['变更','开发']) {
      const tab = page.locator('.t2-thread-tabs').getByRole('tab', { name: label, exact: true });
      await tab.click();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      if (label === '开发') await page.locator('.ds-toolbar').waitFor();
      await shot(label);
      if (label === '开发') {
        await page.locator('.ds-statusbar [aria-label="终端"]').click();
        await page.locator('.t2-terminal-wrap .xterm-screen').first().waitFor();
        await shot('终端');
      }
    }
    await menu('聊天空间');
    await page.locator('.spatial-scratch').waitFor();
    await shot('scratchpad');
    await menu('能力中心');
    await visit('capabilities', '.spatial-subnav button');
    await menu('系统设置');
    await visit('settings', '.spatial-settings-nav [data-settings-page]');
    await page.keyboard.press('ControlOrMeta+k');
    const search = page.locator('dialog.command-palette').getByRole('combobox');
    await search.fill('模型');
    await shot('settings-search');
    await search.press('Escape');
    await search.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(captures.filter(c => c.problems.length), []);
} catch (error) {
  if (app) await (await app.firstWindow()).screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
  await writeFile(path.join(output, process.argv.includes('--files-only') ? 'files.json' : 'report.json'), JSON.stringify({ captures, errors }, null, 2));
}
