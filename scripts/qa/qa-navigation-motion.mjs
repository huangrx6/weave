/** The live layout may have only two sizes: its initial and final geometry. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleLayoutChange } from './fixtures/navigation-motion.mjs';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/motion-review/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
await mkdir(workspace);
const runs = [], errors = [];
let app, page;
try {
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 872));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => { document.documentElement.dataset.reducedMotion = 'false'; });
  const session = await page.context().newCDPSession(page);
  const viewport = async (width, fullscreen) => {
    await session.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(value => { document.documentElement.dataset.windowFullscreen = String(value); }, fullscreen);
    await page.waitForTimeout(100);
  };
  const trace = async (button, label, reduced = false) => {
    const report = await sampleLayoutChange(button);
    runs.push({ label, ...report });
    console.log(label, report.states.join(' → '), report.animations.join(','));
    assert.equal(report.pending, undefined, label);
    assert.ok(report.states.length <= 2, label + ' rerendered at intermediate sizes');
    if (reduced) assert.deepEqual(report.animations, []);
    else for (const name of ['studio-page-leave', 'studio-page-arrive']) assert.ok(report.animations.includes(name), label + ' missing ' + name);
  };
  const toggle = () => trace(page.locator('.studio-sidebar-toggle'), 'rail');
  // The workbench keeps its portal host mounted while closed.
  const panel = page.locator('.rw-frame');
  const close = () => trace(panel.locator('.rw-actions > button[aria-label="关闭详情"]'), 'close');
  for (const space of ['能力中心', '系统设置']) {
    await page.getByRole('button', { name: /^切换空间/ }).click();
    await trace(page.getByRole('menuitemradio', { name: space }), space);
    const nav = page.locator(space === '系统设置' ? '[data-settings-page]' : '.spatial-subnav button');
    const items = await nav.all();
    const select = async item => trace(item, await item.getAttribute('aria-label'));
    for (const item of items) {
      if (await item.evaluate(el => el.matches('[aria-current=page], .is-active'))) continue;
      await select(item);
      assert.equal(await panel.isVisible(), false);
    }
    // Inbox is now a modal. Use a page-owned detail to exercise the workbench.
    const settings = space === '系统设置';
    const open = async () => {
      if (settings) return trace(page.getByRole('button', { name: '管理浏览历史' }), 'history');
      const builtins = page.locator('.builtin-extension-section');
      if (!await builtins.evaluate(el => el.open)) await builtins.locator('summary').click();
      await trace(page.locator('.builtin-extension-row .resource-open').first(), 'extension');
    };
    await select(settings ? page.locator('[data-settings-page="browser"]') : page.locator('.spatial-subnav [aria-label="扩展管理"]'));
    await open();
    assert.equal(await panel.getAttribute('data-mode'), 'split');
    await toggle();
    await toggle();
    await trace(panel.getByRole('button', { name: '铺满主区' }), 'maximize');
    assert.equal(await panel.getAttribute('data-mode'), 'detail');
    await toggle();
    await trace(page.locator('.studio-panel-tab.is-source'), 'source');
    assert.equal(await panel.getAttribute('data-mode'), 'source');
    await trace(panel.getByRole('button', { name: '退出全屏视图' }), 'restore');
    assert.equal(await panel.getAttribute('data-mode'), 'split');
    await close();
    await toggle();
    await viewport(960, true);
    await open();
    assert.equal(await panel.getAttribute('data-mode'), 'detail');
    await toggle();
    assert.equal(await panel.getAttribute('data-mode'), 'split');
    await toggle();
    await close();
    await viewport(1396, false);
    await open();
    await select(items[0]);
    assert.equal(await panel.isVisible(), false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await trace(page.locator('.studio-sidebar-toggle'), 'reduced', true);
    await trace(page.locator('.studio-sidebar-toggle'), 'reduced', true);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  }
  assert.deepEqual(errors, []);
  console.log(runs.length, 'changes passed');
} finally {
  await writeFile(path.join(output, 'navigation.json'), JSON.stringify(runs, null, 2));
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
