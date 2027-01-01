/** Exercise the shared detail drawer and project files with real Chromium layout. */
import assert from 'node:assert/strict';
import { checkPanelEdges } from './fixtures/panel-edges.mjs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchProjectDesktop, runPaletteCommand } from './fixtures/isolated-desktop.mjs';
import { openToolPanel, hideToolPanel, resizeToolHost } from './fixtures/tool-panel.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
await mkdir(path.join(root, '.qa'), { recursive: true });
const output = await mkdtemp(path.join(root, '.qa/panel-motion-'));
const record = process.env.WEAVE_QA_SCREEN === '1';
const profile = await mkdtemp(path.join(output, 'studio-panel-'));
let app;
try {
  const cwd = path.join(profile, 'demo');
  await mkdir(cwd);
  await writeFile(path.join(cwd, 'README.md'), '# 测试预览');
  const nested = 'src/projects/packages/very-long-directory/team-workspace/feature-components';
  const filename = 'ResponsiveWorkspacePreviewWithALongName.tsx';
  await mkdir(path.join(cwd, nested), { recursive: true });
  await writeFile(path.join(cwd, nested, filename), '// preview');
  const desktop = await launchProjectDesktop(cwd, profile, 1280, 800, {
    environment: { ...process.env, CODEX_HOME: path.join(profile, 'codex') },
  });
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor();
  const resize = width => resizeToolHost(app, page, width, 800);
  const db = new DatabaseSync(path.join(profile, 'studio.sqlite'));
  db.prepare('INSERT OR IGNORE INTO weave_workspaces(cwd,name,hidden,position,created_at,updated_at) VALUES(?,?,0,0,?,?)').run(cwd, 'Demo', Date.now(), Date.now());
  db.close();
  await page.reload();
  await page.locator('.spatial-folder-open').first().waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'false' }));
  const shot = name => record && page.screenshot({ path: path.join(output, name + '.png'), scale: 'css' });
  const button = name => page.getByRole('button', { name, exact: true });
  await page.locator('.spatial-folder-open').first().click();
  await page.locator('.gallery-project-chip').waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const open = () => runPaletteCommand(page, '打开项目文件面板');
  const bodyWidth = async () => (await page.locator('.spatial-body').boundingBox()).width;
  const detail = '.rw-frame';
  const files = '.spatial-files';
  async function trace(name, selector, action, reduced = false) {
    await page.evaluate(sel => {
      const samples = [];
      const fades = new Set();
      window.takeSamples = () => { cancelAnimationFrame(id); return { samples, fades: [...fades] }; };
      function tick() {
        for (const motion of document.getAnimations()) {
          if (motion.effect.pseudoElement?.includes('studio-content')) fades.add(motion.animationName);
        }
        const el = document.querySelector(sel);
        if (el && el.offsetWidth) {
          const box = el.getBoundingClientRect();
          samples.push([Math.round(box.left), Math.round(box.width), +getComputedStyle(el).opacity,
            document.querySelector('.spatial-body').offsetWidth]);
        }
        id = requestAnimationFrame(tick);
      }
      let id;
      tick();
    }, selector);
    await action();
    await page.waitForTimeout(370);
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    const { samples, fades } = await page.evaluate(() => window.takeSamples());
    console.log(name, samples.length, 'frames', samples[0], '→', samples.at(-1));
    assert.ok(samples.length > 0, name + ' needs visible panel frames');
    if (reduced) assert.deepEqual(fades, [], name + ' should respect reduced motion');
    else assert.ok(fades.includes('studio-page-leave') && fades.includes('studio-page-arrive'), name + ' needs a crossfade');
    assert.ok(new Set(samples.map(row => row[3])).size <= 2, name + ' reflowed the source');
    return samples;
  }
  const full = await bodyWidth();
  const opening = await trace('split', detail, open);
  assert.ok(opening.every(([, pane, , width]) => Math.abs(width + pane - full) <= 1), 'the panes share the canvas throughout');
  const frame = page.locator(detail);
  const pane = frame.locator(files);
  const initial = await frame.boundingBox();
  assert.equal(await frame.getAttribute('data-mode'), 'split');
  await checkPanelEdges(pane, false);
  await shot('split');
  const grip = page.getByRole('separator', { name: '调整右侧面板宽度' });
  await grip.press('ArrowLeft');
  assert.equal((await frame.boundingBox()).width, initial.width + 24);
  assert.equal(await bodyWidth(), full - initial.width - 24);
  await grip.press('ArrowRight');
  assert.deepEqual(await frame.boundingBox(), initial);
  await trace('maximize', detail, () => button('铺满主区').click());
  await checkPanelEdges(pane, true);
  assert.equal(await page.locator('dialog:modal').count(), 0);
  const heading = await page.locator('.rw-detail-title').boundingBox();
  if (process.platform === 'darwin') assert.ok(heading.y >= 44 || heading.x >= 78, 'title must clear the native buttons');
  await shot('expanded');
  async function toggleRail() {
    const samples = await page.evaluate(async () => {
      const title = document.querySelector('.studio-panel-tab.is-source');
      const history = document.querySelector('.studio-sidebar-history');
      const left = document.querySelector('.studio-sidebar-toggle');
      const values = [];
      const start = performance.now();
      const sample = () => {
        const a = title.getBoundingClientRect();
        const b = history.getBoundingClientRect();
        values.push([a.x, a.x - b.right, a.y + a.height / 2 - b.y - b.height / 2]);
      };
      sample();
      left.click();
      do {
        await new Promise(resolve => requestAnimationFrame(resolve));
        sample();
      } while (performance.now() - start < 380);
      return values;
    });
    for (const [, gap, center] of samples) {
      assert.ok(gap >= 0 && Math.abs(center) <= 1, `title gap ${gap}px, center offset ${center}px`);
    }
    assert.ok(new Set(samples.map(row => row[0])).size === 2, 'title moves directly to the final position');
  }
  await toggleRail();
  await page.locator('.studio-sidebar[data-closed=true]').waitFor({ state: 'attached' });
  await checkPanelEdges(pane, true);
  if (process.platform === 'darwin') assert.ok((await frame.locator('.rw-detail-title').boundingBox()).x >= 78);
  const history = await page.locator('.studio-sidebar-history').boundingBox();
  const crumb = frame.locator('.studio-panel-tab.is-source');
  assert.ok((await crumb.boundingBox()).x >= history.x + history.width, 'source title clears history buttons');
  await shot('expanded-no-sidebar');
  await toggleRail();
  await toggleRail();
  await trace('restore', detail, () => page.keyboard.press('Escape'));
  await button('展开侧边栏').click();
  await page.waitForTimeout(350);
  assert.equal(await bodyWidth(), full - initial.width);
  await trace('reverse', detail, async () => {
    await button('铺满主区').click();
    await page.waitForTimeout(100);
    await page.locator('[aria-label="退出全屏视图"]').evaluate(el => el.click());
  });
  assert.ok(await page.locator(detail + ':not([data-expanded])').isVisible());
  assert.equal(await bodyWidth(), full - initial.width);
  await trace('close', detail, () => button('关闭详情').click());
  await frame.waitFor({ state: 'hidden' });
  assert.equal(await bodyWidth(), full);
  await trace('open files', files, open);
  const original = await pane.boundingBox();
  const search = pane.getByRole('searchbox', { name: '搜索工作区文件' });
  await search.fill('ResponsiveWorkspace');
  const pathRow = pane.locator('.explorer-path').first();
  await pathRow.waitFor();
  assert.equal(await pathRow.getAttribute('title'), nested + '/' + filename);
  assert.ok(await pathRow.evaluate(row => row.scrollWidth <= row.clientWidth &&
    [...row.querySelectorAll('.explorer-basename, .explorer-dirname')].every(el =>
      el.clientWidth > 0 && getComputedStyle(el).whiteSpace === 'nowrap' && el.scrollHeight <= el.clientHeight + 1)));
  await shot('files-search');
  await search.clear();
  await page.getByRole('treeitem').filter({ hasText: 'README.md' }).click();
  await page.locator('.file-preview-identity').waitFor();
  const preview = await page.locator('.file-preview-identity').elementHandle();
  await trace('maximize files', files, () => button('铺满主区').click());
  await checkPanelEdges(pane, true);
  const tree = await page.locator('.spatial-files-tree').boundingBox();
  const reading = await page.locator('.spatial-files-preview').boundingBox();
  assert.ok(tree.width >= 204 && tree.width <= 250 && tree.x >= reading.x + reading.width - 1, 'file explorer beside the document on the right');
  await shot('files-expanded');
  await trace('source', detail, () => crumb.click());
  assert.equal(await frame.getAttribute('data-mode'), 'source');
  const sourceActions = frame.locator('.studio-source-actions');
  await sourceActions.locator('.spatial-inbox-btn').click({ trial: true });
  assert.equal(await sourceActions.locator('[aria-label="打开开发"], .spatial-file-trigger').count(), 0);

  assert.ok(await preview.evaluate(el => el.isConnected), 'switching pages retains the file preview');
  await trace('restore files', files, () => button('退出全屏视图').click());
  assert.equal((await pane.boundingBox()).width, original.width);
  assert.ok(await preview.evaluate(el => el.isConnected), 'zoom should preserve the file preview');
  await trace('close preview', files, () => button('关闭详情').click());
  await pane.waitFor({ state: 'detached' });
  await trace('reopen files', files, open);
  assert.equal((await pane.boundingBox()).width, original.width);
  await pane.getByRole('treeitem').filter({ hasText: 'README.md' }).waitFor();
  await trace('close files', files, () => button('关闭详情').click());
  await pane.waitFor({ state: 'detached' });
  await open();
  await button('铺满主区').click();
  await page.waitForTimeout(95);
  await page.locator('[aria-label="关闭详情"]').evaluate(el => el.click());
  await frame.waitFor({ state: 'hidden' });
  await resize(880);
  await trace('narrow', detail, open);
  assert.equal(await frame.getAttribute('data-mode'), 'detail');
  await checkPanelEdges(pane, true);
  await shot('narrow');
  await trace('narrow close', detail, () => page.keyboard.press('Escape'));
  await frame.waitFor({ state: 'hidden' });
  await resize(1280);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open();
  await trace('reduced maximize', detail, () => button('铺满主区').click(), true);
  assert.equal(await frame.getAttribute('data-mode'), 'detail');
  assert.equal(await frame.evaluate(el => el.getAnimations().length), 0);
  await button('关闭详情').click();
  await frame.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.piApi.floatingWorkspaceSetSettings({ enabled: true, emptyPanelAction: 'picker', quitPolicy: 'clear' }));
  const tools = await openToolPanel(app, page);
  const anchor = page.locator('.rw-tool-anchor');
  await anchor.waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const workspace = await anchor.boundingBox();
  const native = await app.evaluate(({ BrowserWindow, WebContentsView }, url) => {
    const host = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url);
    return host.contentView.children.find(child => child instanceof WebContentsView
      && child.webContents.getURL().includes('tools.html')).getBounds();
  }, page.url());
  for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(native[key] - workspace[key]) < 2, key);
  await checkPanelEdges(frame.locator('.rw-shell'), false);
  if (record) await tools.screenshot({ path: path.join(output, 'tool-split.png'), scale: 'css' });
  await hideToolPanel(page);
  assert.deepEqual(errors, []);
  console.log('Panel interactions passed');
} catch (error) {
  if (record && app) await (await app.firstWindow()).screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  if (record) console.log(output);
  await rm(record ? profile : output, { recursive: true, force: true });
}

