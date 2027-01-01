/** Check route widths, the skill source inspector and the separate inbox dialog. Emulate viewport and native fullscreen chrome separately. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { columnInset } from './fixtures/panel-edges.mjs';
import { MIN_SPLIT_WIDTH, panelDimensions } from '../../web/src/shared/ui/panel-width.ts';

const output = fileURLToPath(new URL('../../.qa/content-widths/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
const widths = [760, 960, 1024, 1440, 1920, 2560];
const rows = [], routes = [], errors = [];
let inboxChecks = 0;
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchProjectDesktop(workspace, profile, 1396, 872));
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => Object.assign(document.documentElement.dataset, { theme: 'dark', reducedMotion: 'true' }));
  await app.evaluate(({ ipcMain }) => {
    // No saved sources, prior runs or external services are required.
    ipcMain.removeHandler('pi:skill-hub');
    ipcMain.handle('pi:skill-hub', () => ({
      sources: [{ id: 'qa', type: 'directory', name: '本地示例', location: 'demo', enabled: false, itemCount: 0 }],
      catalogs: [], errors: [],
    }));
    const now = Date.now();
    const record = { id: 'qa-draft', title: '整理评审要点', createdAt: now - 60000, updatedAt: now, modelRef: 'demo/model', thinkingLevel: 'off' };
    ipcMain.removeHandler('pi:temporary-model');
    ipcMain.handle('pi:temporary-model', () => ({
      modelRef: record.modelRef, label: '示例模型', thinkingLevel: 'off', thinkingLevels: ['off'],
      defaultThinkingLevel: 'off', effectiveThinkingLevel: 'off', supportsImages: true,
    }));
    ipcMain.removeHandler('pi:temporary-history');
    ipcMain.removeHandler('pi:temporary-read');
    ipcMain.handle('pi:temporary-history', () => [record]);
    ipcMain.handle('pi:temporary-read', () => ({ ...record, messages: [
      { role: 'user', timestamp: record.createdAt, content: [{ type: 'text', text: '这次评审先看什么？' }] },
      { role: 'assistant', timestamp: now, content: [{ type: 'text', text: '先确认变更影响哪些用户，再讨论验收条件和发布时间。' }] },
    ] }));
  });
  const session = await page.context().newCDPSession(page);
  const settle = () => page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  });
  async function viewport(width, closed, fullscreen) {
    await session.send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    await page.evaluate(({ closed, fullscreen }) => {
      document.documentElement.dataset.windowFullscreen = String(fullscreen);
      if (document.querySelector('.studio-sidebar').dataset.closed !== String(closed))
        document.querySelector('.studio-sidebar-toggle').click();
    }, { closed, fullscreen });
    await settle();
  }
  // The workbench keeps a hidden frame mounted even when no drawer is open.
  const frame = page.locator('.rw-frame[data-mode]');
  const mode = async expected => {
    await page.locator(`.rw-frame[data-mode="${expected}"]`).waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await settle();
  };
  // Read the very first layout at each size, before ResizeObserver or React
  // could correct a stale divider. Include fractional percentage rounding.
  async function checkSplitFrames(preferred) {
    const frames = await page.locator('.spatial-stage').evaluate(async stage => {
      const source = stage.querySelector('.spatial-workspace');
      const detail = stage.querySelector('.rw-frame[data-mode="split"]');
      const original = stage.style.width;
      const border = stage.offsetWidth - stage.clientWidth;
      const samples = [];
      try {
        for (const width of [805, 925, 1127, 1300, 1608, 1300, 1127, 925, 805, 780]) {
          await new Promise(requestAnimationFrame);
          stage.style.width = width + border + 'px';
          samples.push([stage.clientWidth, source.clientWidth, detail.offsetWidth]);
        }
      } finally {
        stage.style.width = original;
      }
      return samples;
    });
    await settle();
    for (const [available, source, detail] of frames) {
      const expected = panelDimensions(available, preferred).panelWidth;
      assert.deepEqual([source, detail], [available - expected, expected], 'first split frame at ' + available);
    }
  }
  async function inbox() {
    const stage = page.locator('.spatial-stage');
    const width = await stage.evaluate(el => el.clientWidth);
    await page.locator('.spatial-inbox-btn').click();
    const dialog = page.getByRole('dialog', { name: '收件箱', exact: true });
    await dialog.waitFor();
    await settle();
    assert.equal(await frame.count(), 0);
    assert.equal(await stage.evaluate(el => el.clientWidth), width);
    assert.ok(await dialog.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.matches(':modal') && box.left >= -1 && box.right <= innerWidth + 1 &&
        box.top >= -1 && box.bottom <= innerHeight + 1 && el.scrollWidth <= el.clientWidth + 1;
    }), 'inbox must fit the viewport');
    await dialog.getByRole('button', { name: '关闭收件箱' }).click();
    await dialog.waitFor({ state: 'detached' });
    inboxChecks++;
  }
  async function measure(name, selector, width, closed, fullscreen, state) {
    await settle();
    const metrics = await page.evaluate(selector => {
      const source = document.querySelector(selector);
      const stage = document.querySelector('.spatial-stage');
      const frame = document.querySelector('.rw-frame[data-mode]');
      const panel = frame?.querySelector('.rw-shell');
      const form = frame?.querySelector('.skill-source-panel > fieldset');
      const body = document.querySelector('.spatial-workspace');
      const edges = (owner, node) => {
        const rect = node.getBoundingClientRect(), area = owner.getBoundingClientRect();
        const css = getComputedStyle(node);
        const start = rect.left + parseFloat(css.paddingLeft) - area.left - owner.clientLeft;
        const end = area.left + owner.clientLeft + owner.clientWidth - rect.right + parseFloat(css.paddingRight);
        return [start, end, owner.clientWidth - start - end].map(n => Math.round(n * 10) / 10);
      };
      return {
        stage: stage.clientWidth, pane: body.clientWidth, source: edges(body, source),
        text: source.matches('.composer-wrap') ? edges(body, document.querySelector('.temporary-scroll .chat-column')) : null,
        mode: frame?.dataset.mode || 'closed', detail: panel?.clientWidth,
        data: panel && frame.dataset.mode !== 'source' ? edges(panel, form) : null,
        overflow: [source, body, stage, panel, ...document.querySelectorAll('.settings-content, .plg-workspace, .temporary-chat, .skill-source-panel > fieldset')]
          .filter(el => el && el.scrollWidth > el.clientWidth + 1).map(el => el.className),
      };
    }, selector);
    rows.push({ name, width, closed, fullscreen, state, ...metrics });
    if (width === 1440 && !fullscreen && (!closed || state === 'detail') && state !== 'source')
      await page.screenshot({ path: path.join(output, name + '-' + state + (closed ? '-collapsed' : '') + '.png'), scale: 'css' });
  }
  for (const [name, menu, selector] of [
    ['empty', '聊天空间', '.temporary-chat .composer-wrap'],
    ['chat', '聊天空间', '.temporary-chat .composer-wrap'],
    ['capabilities', '能力中心', '.plg-workspace-shell'],
    ['settings', '系统设置', '.settings-page-frame'],
  ]) {
    await viewport(1396, false, false);
    if (name === 'chat') {
      await page.locator('.temp-history-row').filter({ hasText: '整理评审要点' }).click();
      await page.locator('.temporary-messages').waitFor();
    } else {
      await page.getByRole('button', { name: /^切换空间/ }).click();
      await page.getByRole('menuitemradio', { name: menu }).click();
    }
    await page.locator(selector).first().waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    if (name === 'empty' || name === 'chat') {
      await page.locator('.temporary-composer').getByText('示例模型', { exact: true }).waitFor();
      await page.getByRole('textbox', { name: '聊天消息' }).waitFor();
      if (name === 'empty') await page.getByRole('heading', { name: '想聊点什么？' }).waitFor();
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        await settle();
        await page.screenshot({ path: path.join(output, name + '-' + theme + '.png'), scale: 'css' });
      }
    }
    for (const width of widths) for (const closed of [false, true]) {
      await viewport(width, closed, false);
      for (const fullscreen of [false, true]) {
        await page.evaluate(value => { document.documentElement.dataset.windowFullscreen = String(value); }, fullscreen);
        await measure(name, selector, width, closed, fullscreen, 'closed');
        if (width === 760 || width === 1440) await inbox();
      }
    }
    if (name === 'chat' || name === 'empty') continue;

    // Every route is measured independently. Opening a drawer belongs to its owning route.
    const settings = name === 'settings';
    const nav = page.locator(settings ? '[data-settings-page]' : '.spatial-subnav button');
    const shell = settings ? selector : '.spatial-cap-stage :is(.plg-workspace-shell,.ps-workspace-shell,.ps-stage,.rh-workspace-shell,.stage-content)';
    await viewport(1920, false, false);
    const chrome = await page.evaluate(() => innerWidth - document.querySelector('.spatial-stage').clientWidth);
    const entries = await nav.all();
    assert.ok(entries.length, name + ' navigation is empty');
    for (const entry of entries) {
      const route = await entry.evaluate(el => el.dataset.settingsPage || el.textContent.trim());
      await entry.evaluate(el => el.click());
      await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
      await page.locator(shell).first().waitFor();
      if (settings) {
        assert.equal(await entry.getAttribute('aria-current'), 'page', route);
        await page.locator('.settings-page-frame h1:visible').first().waitFor();
      }
      for (const available of [1920 - chrome, MIN_SPLIT_WIDTH, MIN_SPLIT_WIDTH - 1, 390]) {
        for (const fullscreen of [false, true]) {
          // The open rail itself shrinks below 38vw. Collapse it for the minimum source width.
          const narrow = available === 390;
          await viewport(narrow ? available : chrome + available, narrow, fullscreen);
          if (!settings) {
            const header = page.locator(shell).first().locator(':scope > .capability-header');
            const heading = header.locator('h1');
            assert.equal((await heading.textContent()).replaceAll(' ', ''), route.replaceAll(' ', ''), route);
            assert.ok(await heading.isVisible(), route);
            const aligned = await header.evaluate(el => {
              const shell = el.parentElement;
              const box = el.getBoundingClientRect();
              const style = getComputedStyle(shell);
              const bounds = shell.getBoundingClientRect();
              return (Math.abs(box.left - bounds.left - parseFloat(style.paddingLeft)) < 1 &&
                Math.abs(bounds.right - box.right - parseFloat(style.paddingRight)) < 1 &&
                Math.abs(box.top - bounds.top - parseFloat(style.getPropertyValue('--cap-top'))) < 1);
            });
            assert.ok(aligned, route + ' header alignment');
            if (process.env.CAPTURE_HEADERS) await page.screenshot({ path: path.join(output, route + '-' + available + '-' + fullscreen + '.png') });
          }
          const stats = await page.locator(shell).first().evaluate(el => {
            const pane = document.querySelector('.spatial-workspace');
            const left = el.getBoundingClientRect().left - pane.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft);
            const right = pane.getBoundingClientRect().right - el.getBoundingClientRect().right + parseFloat(getComputedStyle(el).paddingRight);
            const overflow = [el, el.closest('main'), ...el.querySelectorAll('header, .settings-preference-card, .settings-card, .plg-workspace-body, .ps-workspace-body, .rh-workspace-body')]
              .filter(node => node && node.scrollWidth > node.clientWidth + 1).map(node => [node.className, node.scrollWidth - node.clientWidth]);
            return { left, right, width: pane.clientWidth, canvas: !!el.querySelector('.pcal-board'), overflow };
          });
          routes.push({ route, available, fullscreen, settings, ...stats });
        }
      }
      await viewport(1920, false, false);
    }
    console.log(name, entries.length, 'subpages measured');
    if (settings) continue;
    await page.locator('.spatial-subnav').getByRole('button', { name: '技能管理' }).click();
    const manage = page.getByRole('button', { name: '管理源', exact: true });
    await manage.waitFor();
    for (const closed of [false, true]) for (const fullscreen of [false, true]) {
      await viewport(1440, closed, fullscreen);
      const inset = await page.evaluate(() => innerWidth - document.querySelector('.spatial-stage').clientWidth);
      await manage.click();
      await frame.locator('.skill-source-panel').waitFor();
      // Resize a single open inspector across the breakpoint in both directions.
      for (const available of [MIN_SPLIT_WIDTH, MIN_SPLIT_WIDTH - 1, MIN_SPLIT_WIDTH]) {
        await viewport(inset + available, closed, fullscreen);
        const expected = available === MIN_SPLIT_WIDTH ? 'split' : 'detail';
        await mode(expected);
        assert.equal(await page.locator('.spatial-stage').evaluate(el => el.clientWidth), available);
        await measure('skills', selector, inset + available, closed, fullscreen, expected);
      }
      const grip = frame.getByRole('separator', { name: '调整右侧面板宽度' });
      if (!closed && !fullscreen) await checkSplitFrames(null);
      await grip.press('ArrowLeft');
      await grip.press('ArrowLeft');
      await settle();
      assert.equal(await page.locator('.spatial-workspace').evaluate(el => el.clientWidth), 390);
      if (!closed && !fullscreen) await checkSplitFrames(390);
      await grip.press('Enter');
      await settle();
      assert.equal(await page.locator('.spatial-workspace').evaluate(el => el.clientWidth), MIN_SPLIT_WIDTH - panelDimensions(MIN_SPLIT_WIDTH, null).panelWidth);
      for (const width of widths) {
        await viewport(width, closed, fullscreen);
        const stage = await page.locator('.spatial-stage').evaluate(el => el.clientWidth);
        const { compact } = panelDimensions(stage, null);
        await mode(compact ? 'detail' : 'split');
        if (!compact) {
          await measure('skills', selector, width, closed, fullscreen, 'split');
          await frame.getByRole('button', { name: '铺满主区' }).click();
          await mode('detail');
        }
        await measure('skills', selector, width, closed, fullscreen, 'detail');
        await frame.locator('.studio-panel-tab.is-source').click();
        await mode('source');
        await measure('skills', selector, width, closed, fullscreen, 'source');
        if (!compact) {
          await frame.getByRole('button', { name: '退出全屏视图' }).click();
          await mode('split');
          await measure('skills', selector, width, closed, fullscreen, 'split');
        } else {
          await frame.getByRole('button', { name: '关闭详情' }).click();
          await frame.waitFor({ state: 'detached' });
          await manage.click();
          await mode('detail');
        }
      }
      await frame.getByRole('button', { name: '关闭详情' }).click();
      await frame.waitFor({ state: 'detached' });
    }
  }
  await writeFile(path.join(output, 'measurements.json'), JSON.stringify(rows, null, 2));
  await writeFile(path.join(output, 'routes.json'), JSON.stringify(routes, null, 2));
  const issues = [];
  for (const r of routes) {
    const gap = columnInset(r.width, r.settings ? 'form' : 'list');
    assert.equal(r.width, r.available, r.route);
    if (r.overflow.length || Math.abs(r.left - gap) > 1 || Math.abs(r.right - gap) > 1) issues.push(r);
  }
  console.log(routes.length + ' subpage widths');
  for (const r of rows) {
    const { panelWidth } = panelDimensions(r.stage, null);
    const split = r.state === 'split';
    const aligned = (edges, size, layout) => {
      const gap = columnInset(size, layout);
      return edges.every((n, i) => Math.abs(n - (i === 2 ? size - 2 * gap : gap)) < 1);
    };
    const layout = ['capabilities', 'skills'].includes(r.name) ? 'list'
      : ['empty', 'chat'].includes(r.name) ? 'conversation' : 'reading';
    if (r.mode !== r.state || r.overflow.length || r.pane !== r.stage - (split ? panelWidth : 0) ||
        !aligned(r.source, r.pane, layout) ||
        (r.text && !aligned(r.text, r.pane, 'conversation')) ||
        (r.data && (r.detail !== (split ? panelWidth - 1 : r.stage) || !aligned(r.data, r.detail, 'form')))) issues.push(r);
  }
  assert.equal(issues.length, 0, JSON.stringify(issues.slice(0, 3)));
  assert.deepEqual(errors, []);
  console.log(inboxChecks + ' independent inbox dialogs checked');
  console.log(rows.length + ' source/detail layouts aligned');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
