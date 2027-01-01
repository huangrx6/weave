/** Exercise populated settings and subviews in an isolated profile. No connectivity tests or live providers. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureTestModel, launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/page-audit-settings/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app;
try {
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, profile, 1300, 890, { development: process.argv.includes('--dev') });
  app = desktop.app;
  const { page } = desktop;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await configureTestModel(page, workspace, 'http://127.0.0.1:1/v1');
  await page.evaluate(async cwd => {
    const api = window.piApi, providerId = 'studio-demo';
    await api.addProvider({ cwd, providerId, name: '设计工作室 · 北区研发服务', api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'local-test-only' });
    const models = ['desktop-qa/check'];
    for (const [i, name] of ['Atlas Pro', 'Atlas Vision', 'Atlas Code', 'Atlas Code Fast', 'Atlas 长上下文文档分析与代码审查专用模型 · 预览版'].entries()) {
      const modelId = 'atlas-' + i;
      await api.addCustomModel({ cwd, providerId, modelId, name, contextWindow: [128000, 64000, 256000, 32000, 1000000][i], maxTokens: 8192 });
      models.push(providerId + '/' + modelId);
    }
    await api.setEnabledModels({ cwd, models });
  }, workspace);
  // Populate read-only lists on this disposable desktop. No secret values,
  // archived conversations or references are written to the data store.
  const state = await page.evaluate(cwd => window.piApi.state(cwd), workspace);
  await app.evaluate(({ ipcMain }, state) => {
    const now = Date.now();
    ipcMain.removeHandler('pi:secrets-list');
    ipcMain.handle('pi:secrets-list', () => Array.from({ length: 12 }, (_, index) => ({
      name: index === 0 ? 'DESKTOP_INTEGRATION_WORKSPACE_FOR_WEEKLY_REPORTS' : 'DEMO_SERVICE_' + index,
      updatedAt: now - index * 3600000,
      uses: index % 2 ? [] : [{ kind: 'provider', id: 'studio-demo' }, { kind: 'env', id: 'reports', field: 'REPORT_KEY' }],
    })));
    state.workspaces = ['设计工作室', '评审与交付'].map((name, i) => {
      const cwd = '/demo/projects/' + name;
      return { name, cwd, sessions: Array.from({ length: 24 }, (_, n) => ({
        id: 'archived-' + i + '-' + n, title: name + ' · ' + ['组件对照', '版本记录', '跨平台窗口布局与可访问性评估及变更复核'][n % 3] + ' ' + (n + 1),
        kind: 'conversation', cwd, pinned: n === 0, archived: true, running: false,
        createdAt: now - (n + 1) * 86400000, updatedAt: now - n * 86400000,
      })) };
    });
    ipcMain.removeHandler('pi:state');
    ipcMain.handle('pi:state', () => state);
  }, state);
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  const content = page.locator('.settings-content');
  const frame = content.locator('.settings-page-frame');
  async function open(id) {
    await page.locator('[data-settings-page="' + id + '"]').click();
    await page.locator('[data-settings-page="' + id + '"][aria-current="page"]').waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await content.getByRole('heading', { level: 1 }).waitFor();
  }
  async function capture(id) {
    await page.mouse.move(3, 3);
    await page.locator('.settings-toast').first().waitFor({ state: 'hidden' });
    for (const [width, theme] of [[860, 'light'], [860, 'dark'], [480, 'light'], [360, 'dark']]) {
      if (width === 480) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(948, 780));
      await frame.evaluate((el, [width, theme]) => {
        el.style.width = width + 'px';
        document.documentElement.dataset.theme = theme;
      }, [width, theme]);
      await content.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }));
      await content.screenshot({
        path: path.join(output, id + '-' + width + '-' + theme + '.png'),
        animations: 'disabled', scale: 'css',
        maskColor: theme === 'dark' ? '#4b4b4b' : '#dedede',
        mask: [content.locator('.network-route, .storage-locations .preference-row-copy p')],
      });
      const overflow = await frame.evaluate(el => {
        const cells = el.querySelectorAll('.settings-preference-card, .preference-row, .model-stage-row, .model-stage-toolbar, .model-default-grid, .model-stage-list, .appearance-custom-font-row');
        return [el, ...cells].filter(node => node.scrollWidth > node.clientWidth + 1)
          .map(node => [node.className, node.scrollWidth - node.clientWidth]);
      });
      if (overflow.length) errors.push({ id, width, overflow });
      if (id === 'mobile') {
        const stacked = await content.locator('.mobile-settings-quick-actions').evaluate(el => {
          const copy = el.closest('.preference-row').querySelector('.preference-row-copy');
          return el.getBoundingClientRect().top >= copy.getBoundingClientRect().bottom;
        });
        assert.equal(stacked, width <= 480, 'Pairing actions must leave the description readable at ' + width);
      }
      if (id === 'models') {
        const aligned = await frame.evaluate(el => {
          const rows = Array.from(el.querySelectorAll('.model-row-source'));
          return rows.length === 5 && rows.every(node => Math.abs(node.getBoundingClientRect().x - rows[0].getBoundingClientRect().x) < 1);
        });
        assert.ok(aligned, 'Model sources align at ' + width);
      }
    }
    await frame.evaluate(el => el.style.removeProperty('width'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1300, 890));
    console.log(id);
  }
  await open('general');
  await capture('general');
  await open('appearance');
  await content.locator('.appearance-font-control .pi-select-trigger').first().click();
  await page.getByRole('option', { name: /自定义字体/ }).click();
  await content.getByRole('textbox', { name: '自定义界面字体' }).fill('Atlas Sans');
  await content.getByRole('textbox', { name: '自定义界面字体' }).press('Enter');
  await capture('appearance');
  await content.getByRole('button', { name: '清除自定义界面字体' }).click();
  await content.getByRole('textbox', { name: '自定义界面字体' }).waitFor({ state: 'hidden' });
  await open('models');
  await content.getByRole('tab', { name: /已启用/ }).click();
  await content.locator('[data-enabled-model-id]').first().waitFor();
  assert.equal(await content.locator('[data-enabled-model-id]').count(), 6);
  assert.equal(await content.locator('[data-enabled-model-id="desktop-qa/check"] .model-row-source').count(), 0);
  await capture('models');
  await content.getByRole('button', { name: '按来源分组' }).click();
  await content.locator('.model-enabled-group-head').first().waitFor();
  assert.equal(await content.locator('.model-enabled-group-head').count(), 2);
  await capture('groups');
  await content.locator('.model-enabled-group-link').filter({ hasText: '设计工作室' }).click();
  await content.locator('[data-model-id]').first().waitFor();
  await capture('provider');
  await open('storage');
  const legend = content.locator('.storage-legend');
  await legend.waitFor();
  const data = path.join(profile, 'data', 'attachments');
  await mkdir(data, { recursive: true });
  await writeFile(path.join(data, 'sample.bin'), Buffer.alloc(2 * 1024 ** 2));
  await content.getByRole('button', { name: '刷新', exact: true }).click();
  await legend.locator('[data-category=attachments] dd').filter({ hasText: '2 MB' }).waitFor();
  const categories = locator => locator.locator('[data-category]').evaluateAll(nodes => nodes.map(node => node.dataset.category));
  assert.deepEqual(await categories(legend), await categories(content.locator('.storage-meter')));
  await capture('storage');
  await open('archives');
  await content.locator('.archive-session-card').first().waitFor();
  assert.equal(await content.locator('.archive-session-card').count(), 48);
  await capture('archives');
  const search = content.getByRole('searchbox', { name: '搜索归档会话' });
  await search.fill('评审与交付 组件对照');
  assert.equal(await content.locator('.archive-session-card').count(), 8);
  await open('secrets');
  await content.locator('.secret-vault-row').first().waitFor();
  assert.equal(await content.locator('.secret-vault-row').count(), 12);
  await capture('secrets');
  await open('mobile');
  await content.getByRole('textbox', { name: '本机显示名称' }).fill('设计工作室');
  await capture('mobile');
  await open('network');
  await content.getByRole('radio', { name: '手动配置' }).check();
  await content.getByRole('textbox', { name: '代理地址', exact: true }).fill('http://127.0.0.1:8888');
  await content.getByRole('textbox', { name: '不使用代理的地址' }).fill('*.example.test, localhost');
  await content.getByText('有未保存的更改').waitFor();
  await capture('network');
  assert.equal((await page.evaluate(() => window.piApi.networkSettings())).mode, 'system');
  assert.deepEqual(errors, []);
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
