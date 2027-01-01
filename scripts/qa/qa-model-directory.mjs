/** Render the desktop directory with a local catalog. No provider credentials or quota requests. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelChoice } from '../../web/src/types/model-types.ts';
import { launchProjectDesktop } from './fixtures/isolated-desktop.mjs';
import { checkSettingsPickers } from './fixtures/model-settings.mjs';

const output = fileURLToPath(new URL('../../.qa/model-directory/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchProjectDesktop(workspace, profile, 1280, 820));
  // The frame probes and Playwright's stability checks need animation frames even when another window gains focus.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false));
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const models = [
    ['deepseek', 'DeepSeek', 'DeepSeek V4.1 Flash'],
    ['deepseek', 'DeepSeek', 'DeepSeek-V4-Pro'],
    ['opencode', 'OpenCode', 'DeepSeek V4.1 Flash'],
    ['zhipu', '智谱', 'GLM-5.3'],
    ['zhipu', '智谱', 'GLM-5.2'],
    ['minimax', 'MiniMax', 'MiniMax-M4'],
    ['qwen', 'Qwen', 'Qwen3.6-Plus'],
  ].map(([provider, providerName, name]) => ({
    id: provider + '/' + name.toLowerCase().replaceAll(' ', '-'), name, provider, providerName, model: name.toLowerCase().replaceAll(' ', '-'),
    supportsImages: provider !== 'zhipu', contextWindow: 1000000, maxTokens: 131072,
    reasoning: true, defaultThinkingLevel: 'high', thinkingLevels: provider === 'deepseek'
      ? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] : ['low', 'high', 'max'],
  }));
  for (const entry of [models[0], models[2], models[5], models[6], models[3]]) await page.evaluate(async ({ entry, options }) => {
    await window.piApi.addProvider({ providerId: entry.provider, name: entry.providerName,
      api: 'openai-completions', baseUrl: 'https://example.invalid/v1' });
    await window.piApi.importProviderModels({ providerId: entry.provider, models: options.map(option => ({
      id: option.model, name: option.name, reasoning: true, thinkingSource: 'provider', thinkingLevels: option.thinkingLevels,
    })) });
    await window.piApi.setDefaultModel(entry.id);
  }, { entry, options: models.filter(model => model.provider === entry.provider) });
  // Exercise the real settings and SQLite readback before the quota and directory fixtures take over.
  await checkSettingsPickers({ app, page, output, current: models[3], candidate: models[4] });
  const selection = modelChoice(models[3]);
  const catalog = {
    models, selection, defaultSelection: selection, current: selection.modelRef, enabled: [],
  };
  await app.evaluate(({ app, ipcMain }) => {
    // Use the isolated ledger so the heatmap and dashboard share the production contract.
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const database = require('./electron/main/core/studio-db.cjs').getStudioDatabase();
    const { handleCompletedModelRequest } = require('./electron/main/domains/usage/index.cjs');
    const date = new Date();
    for (let i = 0; i < 52; i++) {
      const at = date.setDate(date.getDate() - 1);
      const tokens = 1 + (i * 7) % 13;
      handleCompletedModelRequest({
        requestId: 'catalog-demo-' + i, at, finishedAt: at + 1500, durationMs: 1500, status: 'done', stopReason: 'stop',
        conversationId: '7001', providerId: 'deepseek', modelId: 'deepseek-v4.1-flash',
        input: tokens * 800, output: tokens * 200, cacheRead: 0, cacheWrite: 0,
      }, { database, allCatalogs: [], broadcast: false });
    }
    ipcMain.removeHandler('pi:provider-quota');
    ipcMain.handle('pi:provider-quota', async (_, { providerId }) => {
      // Hold the balance query so layout can be measured before and after the reply.
      if (providerId === 'deepseek') await new Promise(resolve => ipcMain.once('qa:release-balance', resolve));
      if (providerId === 'minimax') return { status: 'error', metrics: [], message: '暂时无法查询余额' };
      if (providerId === 'qwen') return {
        status: 'stale', metrics: [{ label: '余额', value: '15 元', format: 'number', summary: true }],
        updatedAt: Date.now() - 120000,
      };
      return {
        status: 'ready', updatedAt: Date.now(), metrics: providerId === 'deepseek'
          ? [{ label: '余额', value: '42.50 元', format: 'number', summary: true }]
          : providerId === 'opencode' ? [
            { label: '套餐', value: '专业版', format: 'enum', summary: true },
            { label: '剩余', value: '0 次', format: 'number', summary: true },
            { label: '本周已用', value: '12.5%', percent: 12.5, summary: true },
            { label: '本周重置时间', value: '2027/01/10 06:57', format: 'time', summary: false },
            { label: '加油包', value: '18 次', format: 'number', summary: false },
          ] : [{ label: '5 小时', value: '0%', percent: 0, summary: true },
            { label: '本周', value: '36%', percent: 36, summary: true },
            { label: '本月', value: '34%', percent: 34, summary: true }],
      };
    });
  });
  const dialog = page.getByRole('dialog', { name: '切换模型' });
  const button = name => dialog.getByRole('button', { name, exact: true });
  const model = name => dialog.getByRole('menuitemradio', { name, exact: true });
  const escape = () => page.keyboard.press('Escape');
  const previewSource = async name => {
    const source = button(name);
    if (await source.getAttribute('aria-expanded') === 'true') await source.click();
    await source.click();
    assert.equal(await source.getAttribute('aria-pressed'), 'true');
  };
  for (const theme of ['light', 'dark']) {
    const entries = theme === 'light' ? [...models.slice(0, 5),
      { ...models[2], id: 'opencode/hy4-flash', name: 'Hy4 Flash', model: 'hy4-flash' }] : models;
    await app.evaluate(({ ipcMain }, snapshot) => {
      ipcMain.removeHandler('pi:models');
      ipcMain.handle('pi:models', () => snapshot);
    }, { ...catalog, models: entries, quotaProviders: Array.from(new Map(entries.map(m => [m.provider, m.providerName])),
      ([id, name]) => ({ id, name })) });
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({
      theme, motionSuite: theme === 'light' ? 'sakura' : 'custom',
    })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: '聊天空间' }).click();
    await page.locator('.studio-sidebar').getByRole('button', { name: '新聊天', exact: true }).click();
    await page.locator('.temporary-chat .model-label').click();
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    const search = dialog.getByRole('textbox', { name: '搜索模型' });
    await search.waitFor();
    const capture = async key => {
      await page.mouse.move(50, 44);
      await dialog.evaluate(async el => {
        await new Promise(resolve => requestAnimationFrame(resolve));
        await Promise.allSettled(el.getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
      });
      await dialog.screenshot({ path: path.join(output, key + '-' + theme + '.png'), scale: 'css' });
    };
    const checkPercent = async percent => {
      const cells = await dialog.locator('.quota-matrix > span > span').evaluateAll(items =>
        items.map(el => parseFloat(el.style.width) / 100));
      assert.equal(cells.length, 100);
      assert.equal(cells.reduce((total, value) => total + value, 0), percent);
    };
    const value = dialog.locator('.quota-readout strong');
    if ((await button('智谱').getAttribute('aria-expanded')) !== 'true') await button('智谱').click();
    await model('GLM-5.3').click();
    await dialog.locator('.quota-figure').first().waitFor();
    await dialog.locator('.thinking-level-tab').last().click();
    if (theme === 'light') await page.waitForTimeout(1000);
    await capture('model');
    assert.equal(await dialog.locator('.thread-picker-sources .model-option').count(), entries.length);
    assert.equal(await dialog.locator('.thread-source-group').count(), theme === 'light' ? 3 : 5);
    assert.deepEqual(await dialog.locator('.catalog-model-pane .quota-glance-track > span')
      .evaluateAll(bars => bars.map(bar => bar.style.width)), ['0%', '36%', '34%']);
    for (const selector of ['.thread-picker-sources', '.model-picker-right']) {
      const bounds = await dialog.locator(selector).evaluate(el => ({
        height: el.clientHeight, content: el.scrollHeight, width: el.clientWidth, total: el.scrollWidth,
      }));
      assert.ok(bounds.content <= bounds.height + 1 && bounds.total <= bounds.width + 1,
        [theme, selector, 'should fit without scrolling', JSON.stringify(bounds)].join(' '));
    }
    const sameSource = await dialog.evaluateHandle(el => [
      el.querySelector('.catalog-quota'), el.querySelector('[role=slider]'), el.querySelector('.thinking-motion-stage canvas'),
    ]);
    // Sample the frames during selection too. Endpoints alone miss translations
    // and an opacity dip while a temporary model's preference is resolving.
    const switchProbe = await dialog.evaluateHandle(root => {
      const frames = [];
      let raf;
      function sample() {
        const values = ['.catalog-model-info > .provider-icon', '.catalog-model-info > strong', '.catalog-model-meta .icon-button',
          '.catalog-model-info dl > div', '.catalog-quota-slot', '.thinking-effort [role=slider]',
          '.thinking-level-tabs', '.thinking-level-tab:first-child'].flatMap(selector => {
          const el = root.querySelector(selector);
          const rect = el.getBoundingClientRect();
          return [rect.x, rect.y, Number(getComputedStyle(el).opacity)];
        });
        frames.push(values);
        raf = requestAnimationFrame(sample);
      }
      sample();
      return () => {
        cancelAnimationFrame(raf);
        return { count: frames.length, drift: frames[0].map((v, i) => Math.max(...frames.map(row => Math.abs(row[i] - v)))) };
      };
    });
    for (const name of ['GLM-5.2', 'GLM-5.3', 'GLM-5.2']) await model(name).click();
    await dialog.locator('.catalog-model-info > strong').filter({ hasText: 'GLM-5.2' }).waitFor();
    assert.ok(await sameSource.evaluate(nodes => nodes.every(node => !node || node.isConnected)),
      'switching models keeps the same provider readings and mounted rail');
    await sameSource.dispose();
    assert.equal(await model('GLM-5.3').locator('.model-option-current').innerText(), '当前');
    await capture('switch');
    const measured = await switchProbe.evaluate(stop => stop());
    await switchProbe.dispose();
    assert.ok(measured.count > 1 && measured.drift.every(v => v === 0), JSON.stringify(measured));
    console.log(theme, measured.count, 'frames without translation or opacity dips');
    await model('GLM-5.3').click();
    await dialog.locator('.thinking-level-tab').last().click();
    assert.ok(await dialog.locator('.catalog-model-info > strong').evaluate(el => parseFloat(getComputedStyle(el).fontSize) <= 17));
    if (theme === 'dark') {
      await page.evaluate(() => { document.documentElement.dataset.thinkingStyle = 'drops'; });
      await dialog.locator('.thinking-bands-canvas').waitFor();
      await capture('intensity');
      await page.evaluate(() => { document.documentElement.dataset.thinkingStyle = 'none'; });
    } else {
      await dialog.locator('.thinking-motion-stage canvas').waitFor();
    }
    const period = dialog.locator('.quota-glance-item');
    await period.first().click();
    await dialog.locator('.quota-matrix').waitFor();
    await checkPercent(0);
    await capture('empty');
    await period.nth(1).click();
    await capture('period');
    await checkPercent(36);
    await escape();
    assert.ok(await period.first().evaluate(el => document.activeElement === el), 'return focus to the original period');
    assert.equal(await dialog.locator('.thinking-level-tab[aria-pressed=true]').innerText(), 'Max');
    const positions = () => dialog.evaluate(el =>
      ['.catalog-quota', '.thinking-effort', '.thinking-level-tabs', 'footer'].map(selector => {
        const node = el.querySelector(selector);
        return [node.offsetTop, node.offsetHeight];
      }));
    const percentages = await positions();
    await previewSource('DeepSeek');
    await dialog.getByRole('region', { name: 'DeepSeek 来源额度' }).waitFor();
    await dialog.locator('.catalog-quota[aria-busy=true] .loading-state[role=status]').waitFor();
    assert.equal(await dialog.locator('.quota-figure').count(), 0, 'never display a previous provider under a new name');
    await capture('loading');
    const loading = await positions();
    if (theme === 'dark') await model('GLM-5.3').click();
    assert.ok(await app.evaluate(({ ipcMain }) => ipcMain.emit('qa:release-balance')));
    if (theme === 'dark') {
      await dialog.getByRole('region', { name: '智谱 来源额度' }).waitFor();
      assert.equal(await dialog.locator('.quota-figure').count(), 3, 'a late response cannot replace the current readings');
      await model('MiniMax-M4').click();
      await dialog.getByText('暂时无法查询余额').waitFor();
      assert.deepEqual(await positions(), percentages, 'an error uses the reading row');
      await model('Qwen3.6-Plus').click();
      await dialog.getByText('15 元').waitFor();
      await dialog.locator('.quota-source .quota-warning').waitFor();
      assert.deepEqual(await positions(), percentages, 'a stale notice does not add another row');
      await model('GLM-5.3').click();
      await previewSource('DeepSeek');
    }
    const balance = dialog.locator('.quota-glance-item').filter({ hasText: '余额' });
    await balance.waitFor();
    assert.deepEqual(await positions(), loading, 'resolving a balance keeps the rail and actions still');
    assert.deepEqual(await positions(), percentages, 'a balance and three percentages use the same space');
    await capture('preview');
    assert.ok(await button('确定').isDisabled());
    await balance.click();
    await dialog.locator('.catalog-usage .quota-card').waitFor();
    assert.equal(await value.textContent(), '42.50 元');
    assert.equal(await dialog.locator('.quota-art').count(), 1);
    await capture('balance');
    await button('返回模型').click();
    const flash = source => dialog.getByRole('group', { name: source, exact: true })
      .getByRole('menuitemradio', { name: 'DeepSeek V4.1 Flash' });
    await flash('DeepSeek').click();
    await button('确定').waitFor();
    assert.equal(await dialog.locator('.quota-loading').count(), 0);
    assert.equal(await dialog.locator('.quota-figure').innerText(), '42.50 元');
    await dialog.locator('.model-option.is-selected').filter({ hasText: 'DeepSeek V4.1 Flash' }).waitFor();
    await search.fill('flash deepseek');
    assert.equal(await model('DeepSeek V4.1 Flash').count(), 2);
    await dialog.getByRole('button', { name: '确定', disabled: false }).waitFor();
    await capture('search');
    assert.ok(await dialog.locator('.model-picker-right').evaluate(pane => {
      const levels = [...pane.querySelectorAll('.thinking-level-tab')];
      return pane.scrollWidth <= pane.clientWidth + 1 && pane.scrollHeight <= pane.clientHeight + 1
        && levels.length === 7 && new Set(levels.map(level => level.offsetTop)).size === 1;
    }));
    const cdp = await page.context().newCDPSession(page);
    try {
      for (const [width, height, key] of [[704, 502, 'compact'], [478, 740, 'narrow']]) {
        await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await capture(key);
        assert.ok(await dialog.evaluate(root => {
          const bounds = root.getBoundingClientRect();
          const pane = root.querySelector('.model-picker-right');
          const results = root.querySelector('.thread-picker-sources');
          const footer = root.querySelector('footer').getBoundingClientRect();
          const buttons = [...root.querySelectorAll('.thinking-level-tab')];
          return bounds.width <= innerWidth && bounds.height <= innerHeight && footer.bottom <= bounds.bottom + 1
            && pane.scrollWidth <= pane.clientWidth + 1 && pane.scrollHeight <= pane.clientHeight + 1
            && results.clientHeight >= 70 && buttons.length === 7
            && buttons.every(b => b.scrollWidth <= b.clientWidth + 1 && b.getBoundingClientRect().bottom <= footer.top);
        }), key + ' keeps the list, effort controls and confirmation accessible');
      }
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await cdp.detach();
    }
    await flash('OpenCode').click();
    await dialog.getByRole('button', { name: '确定', disabled: false }).waitFor();
    assert.equal(await button('复制模型 ID').getAttribute('aria-description'), models[2].id);
    assert.equal(await flash('DeepSeek').getAttribute('aria-checked'), 'false');
    assert.equal(await flash('OpenCode').getAttribute('aria-checked'), 'true');
    assert.equal(await dialog.locator('.thinking-level-tab').count(), 3);
    await dialog.locator('.thinking-level-tab').last().click();
    await capture('matches');
    assert.equal(await dialog.locator('.quota-other').count(), 0);
    await button('查看全部').click();
    assert.equal(await value.textContent(), '18 次');
    await button('返回模型').click();
    assert.ok(await button('查看全部').evaluate(el => document.activeElement === el));
    await flash('DeepSeek').click();
    await escape();
    assert.equal(await search.inputValue(), '');
    await search.fill('unknown-model');
    await dialog.getByText('未找到匹配的模型', { exact: true }).waitFor();
    assert.ok(await button('确定').isDisabled());
    await button('清空搜索').click();
    assert.ok(await search.evaluate(el => document.activeElement === el));
    await previewSource('OpenCode');
    await period.filter({ hasText: '套餐' }).click();
    assert.equal(await value.textContent(), '专业版');
    await capture('plan');
    await period.filter({ hasText: '剩余' }).click();
    assert.equal(await value.textContent(), '0 次');
    await capture('count');
    await period.filter({ hasText: '本周' }).click();
    await checkPercent(12.5);
    assert.match(await dialog.locator('.quota-complement').innerText(), /87.5%/);
    await capture('reset');
    const reset = dialog.locator('.quota-reset');
    await reset.click();
    assert.equal(await value.textContent(), '2027/01/10 06:57');
    await capture('date');
    await reset.click();
    await checkPercent(12.5);
    await escape();
    await escape();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    await page.locator('[data-settings-page="usage"]').click();
    await page.locator('.usage-heat-cell.level-4').first().waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.mouse.move(600, 40);
    const heatmap = page.locator('.usage-heatmap-layout');
    assert.equal(await heatmap.locator('.usage-legend-scale i').evaluateAll(nodes =>
      new Set(nodes.map(el => getComputedStyle(el).backgroundColor)).size), 5);
    await heatmap.screenshot({ path: path.join(output, 'heat-' + theme + '.png'), scale: 'css' });
    console.log('verified', theme);
  }
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(await page?.evaluate(() => document.body.innerText.slice(-480)));
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
