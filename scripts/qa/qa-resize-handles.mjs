import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { seedSpatialPages } from './fixtures/spatial-pages.mjs';
import { hideToolPanel, openToolPanel, resizeToolHost } from './fixtures/tool-panel.mjs';

async function drag(page, selector, delta, name) {
  const grip = page.locator(selector);
  await grip.hover();
  const box = await grip.boundingBox();
  const vertical = await grip.getAttribute('aria-orientation') === 'vertical';
  const checkGrip = async (opacity, thickness) => {
    await page.waitForFunction(({ selector, opacity, thickness, vertical }) => {
      const el = document.querySelector(selector);
      if (!el) return false;
      const style = getComputedStyle(el, '::after');
      return Number(style.opacity) === opacity && parseFloat(vertical ? style.width : style.height) === thickness;
    }, { selector, opacity, thickness, vertical }, { timeout: 4000 });
    const state = await grip.evaluate(el => {
      const style = getComputedStyle(el, '::after');
      return {
        width: parseFloat(style.width), height: parseFloat(style.height),
        radius: parseFloat(style.borderRadius), content: style.content,
        before: getComputedStyle(el, '::before').content,
        value: Number(el.getAttribute('aria-valuenow')),
      };
    });
    assert.equal(state.before, 'none', name + ' should not show a full-length line');
    assert.equal(state.content, '""', name + ' should not show a pixel label');
    assert.ok(state.radius >= thickness / 2, name + ' rounded ends');
    assert.equal(vertical ? state.height : state.width, 36, name + ' grip length');
    return state.value;
  };
  const before = await checkGrip(0.8, 2);
  await page.mouse.down();
  try {
    await page.mouse.move(box.x + box.width / 2 + (vertical ? delta : 0),
      box.y + box.height / 2 + (vertical ? 0 : delta), { steps: 5 });
    await page.waitForFunction(({ selector, before }) => {
      const el = document.querySelector(selector);
      return el?.dataset.dragging === 'true' && Number(el.getAttribute('aria-valuenow')) !== before;
    }, { selector, before }, { timeout: 4000 });
    const active = await checkGrip(1, 3);
    if (process.env.WEAVE_QA_SCREEN) {
      // Changing the device scale for a screenshot can cancel a captured drag.
      const png = await app.evaluate(async ({ webContents }, url) => {
        const view = webContents.getAllWebContents().find(w => w.getURL() === url);
        const frame = await view.capturePage(undefined, { stayHidden: true, stayAwake: true });
        return frame.toPNG().toString('base64');
      }, page.url());
      await writeFile('.qa/resize-' + name + '.png', Buffer.from(png, 'base64'));
    }
    console.log(name, before, '→', active, 'px');
  } finally {
    await page.mouse.up();
  }
  await page.mouse.move(50, 100);
  await checkGrip(0, 2);
}

await mkdir('.qa', { recursive: true });
const dir = await mkdtemp(path.resolve('.qa/resize-handles-'));
const cwd = path.join(dir, 'demo');
const profile = path.join(dir, 'profile');
const other = path.join(dir, 'other');
let app;
try {
  await Promise.all([mkdir(cwd), mkdir(other), mkdir(profile)]);
  execFileSync('git', ['init', '-q', '-b', 'dev'], { cwd });
  const desktop = await launchProjectDesktop(cwd, profile, 1390, 870);
  app = desktop.app;
  const { page } = desktop;
  await page.locator('.spatial-shell').waitFor();
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ quitPolicy: 'keep' }));
  await seedSpatialPages(page, path.join(profile, 'studio.sqlite'), cwd, other);
  await page.evaluate(cwd => localStorage.setItem('pi-studio:spatial-nav:v2',
    JSON.stringify({ level: 'board', cwd, threadId: 'c', tab: 'code' })), cwd);
  await page.reload();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.locator('.dev-welcome').waitFor();
  await drag(page, '.studio-sidebar-grip', 24, 'sidebar');
  await drag(page, '.ds-split[data-pane=tree]', 31, 'files');
  await page.locator('.dev-studio button[aria-label="运行日志"]').click();
  await drag(page, '.ds-split[data-pane=output]', -30, 'output');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const tabs = page.getByRole('toolbar', { name: '右侧工作台标签栏' });
  await page.getByRole('button', { name: '摘要', exact: true }).click();
  await tabs.getByRole('button', { name: '添加工具', exact: true }).click();
  await page.locator('.rw-start').waitFor();
  await drag(page, '.rw-frame > .spatial-split', -24, 'workbench');
  await page.locator('.rw-start').getByRole('button', { name: '项目文件', exact: true }).click();
  await tabs.getByRole('button', { name: '铺满主区' }).click();
  await drag(page, '.spatial-files-split', -120, 'directory');
  await tabs.getByRole('button', { name: '退出全屏视图' }).click();
  await tabs.getByRole('button', { name: '添加工具' }).click();
  const tools = await openToolPanel(app, page, () => page.locator('.rw-start').getByRole('button', { name: '浏览器', exact: true }).click());
  await drag(page, '.rw-frame > .spatial-split', -20, 'native');
  await tools.getByRole('button', { name: '视口尺寸（自适应窗口）' }).click();
  await tools.locator('.browser-viewport-card').filter({ hasText: '手机' }).click();
  await drag(tools, '.browser-viewport-handle.is-right', 12, 'viewport-width');
  await drag(tools, '.browser-viewport-handle.is-bottom', -20, 'viewport-height');
  await hideToolPanel(page);
  await resizeToolHost(app, page, 980, 700);
  await drag(page, '.studio-sidebar-grip', 110, 'narrow');
} finally {
  try { await app?.close(); }
  finally { await rm(dir, { recursive: true, force: true }); }
}
