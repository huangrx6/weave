// Exercise native dialog layouts in the built Electron app with isolated settings and project data.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const root = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(root, { recursive: true });
const profile = await mkdtemp(root + 'dialogs-');
const workspace = profile + '/Atlas';
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile + '/data', 1280, 800));
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await app.evaluate(({ dialog, ipcMain }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    ipcMain.removeHandler('pi:skill-hub');
    ipcMain.handle('pi:skill-hub', () => ({
      sources: [{ id: 'demo', name: '示例', type: 'directory', enabled: true, itemCount: 0 }], catalogs: [],
    }));
    ipcMain.removeHandler('pi:desktop-control-app-mappings');
    ipcMain.handle('pi:desktop-control-app-mappings', () => ({ ok: true, mappings: [] }));
  }, workspace);
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  const button = name => page.getByRole('button', { name, exact: true });
  const menu = async name => {
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await page.locator('.studio-sidebar-space-menu').getByText(name, { exact: true }).click();
  };
  const settings = id => page.locator('[data-settings-page="' + id + '"]').click();
  const initialViewport = await page.evaluate(() => [innerWidth, innerHeight]);
  const cdp = await page.context().newCDPSession(page);
  const sizes = new Map();
  async function measure(selector, header, { tier, multiline = false } = {}) {
    const dialog = page.locator(selector);
    await dialog.waitFor();
    async function read() {
      const [w, h, top, overflow, vw, vh, clipped] = await dialog.evaluate(async (el, heading) => {
        await Promise.allSettled(el.closest('dialog')?.getAnimations({ subtree: true })
          .filter(a => a.effect.getTiming().iterations === 1).map(a => a.finished) ?? []);
        const title = el.querySelector(heading);
        const rect = el.getBoundingClientRect();
        const picker = el.querySelector('.project-launcher-stage-body > .cover-picker:only-child');
        const grid = picker?.querySelector('.cover-picker-grid');
        const gridClipped = grid && grid.getBoundingClientRect().bottom > picker.parentElement.getBoundingClientRect().bottom + 1;
        const offCenter = Math.abs(rect.x * 2 + rect.width - innerWidth) > 2
          || Math.abs(rect.y * 2 + rect.height - innerHeight) > 2;
        return [el.offsetWidth, el.offsetHeight, title.offsetHeight,
          offCenter || !!gridClipped || el.scrollWidth > el.clientWidth + 1 || title.scrollWidth > title.clientWidth + 1
          || el.offsetWidth > innerWidth - 32 || el.offsetHeight > innerHeight - 32,
          innerWidth, innerHeight,
          [...el.querySelectorAll('header, footer, .dialog-body, .log-viewer-toolbar, .log-viewer-filters-right, .cc-body, .thread-picker-body, .skill-catalog-toolbar, .project-launcher-stage-body, .cover-picker-grid')]
            .filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className)];
      }, header);
      console.log(selector, vw, vh, w, h, top, clipped);
      if (process.env.WEAVE_QA_CAPTURE) await dialog.screenshot({ path: process.env.WEAVE_QA_CAPTURE + '/' + selector.slice(1) + '-' + vw + '.png', scale: 'css', animations: 'disabled' });
      assert.equal(overflow, false, selector);
      assert.deepEqual(clipped, [], selector);
      if (selector === '.thread-picker') {
        const toast = await dialog.evaluate(el => {
          const layer = document.createElement('div');
          layer.className = 'pi-toast-layer settings-toast-layer';
          layer.popover = 'manual';
          layer.textContent = '保存成功';
          el.append(layer);
          try {
            layer.showPopover();
            const style = getComputedStyle(layer);
            return [style.display, style.backgroundColor];
          } finally {
            layer.remove();
          }
        });
        assert.deepEqual(toast, ['grid', 'rgba(0, 0, 0, 0)'], 'Toast must not inherit the picker panel surface');
        const sidebar = dialog.locator('.thread-picker-body:not(:has(> .model-picker-right)) > .thread-picker-sidebar');
        if (await sidebar.count()) assert.ok(await sidebar.evaluate(el => el.offsetHeight === el.parentElement.clientHeight),
          'Without tuning controls the model list should fill the available height');
      }
      if (tier) {
        const key = [tier, vw, vh].join('/');
        if (sizes.has(key)) assert.deepEqual([w,h], sizes.get(key), selector);
        sizes.set(key, [w,h]);
        if (vw >= 850 && vh >= 600) assert.ok(Math.abs(w - h * 1.5) <= 2, selector);
      }
      if (multiline) assert.ok(top >= 44 && top <= 96, selector);
      else assert.equal(top, 44, selector);
      return [w, h];
    }
    const normal = await read();
    try {
      for (const [width,height] of [[1920,1080], [1200,620], [720,560], [520,740]]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
        const resized = await read();
        if (tier && width === 1920) assert.ok(resized[0] > normal[0], selector);
      }
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, initialViewport);
    }
    assert.deepEqual(await read(), normal, selector);
  }
  const close = async selector => {
    await page.keyboard.press('Escape');
    await page.locator(selector).waitFor({ state: 'hidden' });
  };
  await page.locator('.cc-launcher').click();
  await measure('.cc-dialog', '.cc-inner > header', { tier: 'work' });
  await close('.cc-dialog');
  await page.locator('.spatial-inbox-btn').click();
  await measure('.needs-you-dialog', 'header', { tier: 'work' });
  await close('.needs-you-dialog');
  await page.locator('.project-nav-head [aria-label="添加项目"]').click();
  await measure('.project-launcher-dialog', '.project-launcher-header', { tier: 'work' });
  await button('添加远程主机').click();
  await measure('.remote-host-editor-dialog', '.dialog-header', { tier: 'editor', multiline: true });
  await close('.remote-host-editor-dialog');
  await page.locator('.project-launcher-primary-strip').click();
  await button('选择执行者').click();
  await measure('.thread-picker', 'header', { tier: 'editor' });
  await close('.thread-picker');
  await menu('系统设置');
  await settings('desktop-control');
  await button('应用映射').click();
  await measure('.desktop-mapping-modal', '.detail-header', { tier: 'editor' });
  await close('.desktop-mapping-modal');
  await settings('storage');
  await button('查看日志').click();
  await measure('.log-viewer-dialog', '.log-viewer-header', { tier: 'work' });
  await button('关闭日志查看器').click();
  await page.locator('.log-viewer-dialog').waitFor({ state: 'hidden' });
  await menu('能力中心');
  await page.locator('.spatial-subnav').getByRole('button', { name: '技能管理', exact: true }).click();
  await button('搜索技能').click();
  await measure('.skill-catalog-dialog', '.detail-header', { tier: 'work', multiline: true });
  await close('.skill-catalog-dialog');
  assert.deepEqual(errors, []);
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
