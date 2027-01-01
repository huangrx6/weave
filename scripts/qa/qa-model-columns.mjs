/** Measure the rendered model columns in an isolated Electron profile. No network requests to models. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = path.resolve('.qa');
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'model-columns-'));
const workspace = path.join(profile, 'demo');
let app;
try {
  await mkdir(workspace);
  const desktop = await launchTestDesktop(workspace, profile, 1300, 890, {
    development: process.argv.includes('--dev'), extraArgs: ['--weave-qa-hidden'],
  });
  app = desktop.app;
  const { page } = desktop;
  await page.locator('.studio-sidebar').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.evaluate(async cwd => {
    const api = window.piApi;
    const models = [];
    for (const [providerId, name, entries] of [
      ['qa-text', 'Text', [
        ['first', 'Default', { chat: true }],
        ['second', 'Other', { chat: true }],
        ['same', 'Text', { chat: true }],
        ['long', 'Long model name '.repeat(6), { chat: true, image: true, speech: true }],
      ]],
      ['qa-media', '多媒体模型服务 · 研发与设计工作室', [
        ['image', 'Image', { image: true }],
        ['speech', 'Voice', { speech: true }],
      ]],
    ]) {
      await api.addProvider({ cwd, providerId, name, api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'local-test-only' });
      for (const [modelId, name, capabilities] of entries) {
        await api.addCustomModel({ cwd, providerId, modelId, name, capabilities, contextWindow: 64000, maxTokens: 1024 });
        models.push(providerId + '/' + modelId);
      }
    }
    await api.setEnabledModels({ cwd, models });
    await api.setDefaultModel(models[0], cwd);
  }, workspace);
  await page.reload();
  await page.locator('.studio-sidebar').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: /^切换空间/ }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  await page.locator('[data-settings-page="models"]').click();
  const frame = page.locator('.settings-page-frame');
  await frame.getByRole('tab', { name: /已启用/ }).click();
  await frame.locator('[data-enabled-model-id="qa-text/first"] .model-default-badge').waitFor();
  assert.equal(await frame.locator('.model-set-default-btn').count(), 3);
  assert.equal(await frame.locator('.model-capability-meta').filter({ hasText: /^图片生成$/ }).count(), 1);

  async function check(view, count, sources, widths = [860, 741, 740, 561, 560, 441, 440, 360]) {
    let wideColumns;
    for (const [index, width] of widths.entries()) {
      const result = await frame.evaluate((el, [width, theme]) => {
        el.style.width = width + 'px';
        document.documentElement.dataset.theme = theme;
        const list = el.querySelector('.model-stage-list');
        const rows = [...list.querySelectorAll('.model-stage-row')];
        const columns = {};
        for (const selector of ['.model-stage-row-title', '.model-row-source', '.model-capability-meta', '.model-row-switch']) {
          columns[selector] = [...list.querySelectorAll(selector)].map(cell => {
            if (selector === '.model-row-switch') return cell.getBoundingClientRect().left;
            // A shared cell can still contain misaligned text (e.g. text-align: end).
            const range = document.createRange();
            range.selectNodeContents(cell.querySelector('strong') ?? cell);
            return range.getClientRects()[0]?.left;
          });
        }
        const overflow = [list, ...rows].some(node => node.scrollWidth > node.clientWidth + 1);
        return { columns, overflow, count: rows.length };
      }, [width, index % 2 ? 'dark' : 'light']);
      const label = view + ' at ' + width;
      if (width === 860) wideColumns = result.columns;
      assert.equal(result.count, count, label);
      assert.ok(!result.overflow, label + ' overflow');
      for (const [selector, positions] of Object.entries(result.columns)) {
        assert.equal(positions.length, selector === '.model-row-source' ? sources : count, label + selector);
        assert.ok(positions.every(x => Math.abs(x - positions[0]) < 1), label + ' ' + selector + ' ' + positions);
      }
    }
    await frame.evaluate(el => el.style.removeProperty('width'));
    return wideColumns;
  }

  const initial = await check('all', 6, 5);
  const setDefault = frame.getByRole('button', { name: '设 Other 为默认模型' });
  await frame.locator('[data-enabled-model-id="qa-text/second"]').hover();
  assert.equal(await setDefault.evaluate(el => getComputedStyle(el).pointerEvents), 'auto');
  await setDefault.focus();
  assert.deepEqual(await check('focused', 6, 5, [860]), initial);
  await setDefault.click();
  await frame.locator('[data-enabled-model-id="qa-text/second"] .model-default-badge').waitFor();
  assert.deepEqual(await check('changed default', 6, 5, [860]), initial);
  const search = frame.getByRole('searchbox', { name: '搜索已启用模型' });
  await search.fill('no-results');
  await frame.locator('.model-stage-empty').waitFor();
  await search.fill('qa-text');
  await check('filtered', 4, 3, [860]);
  await search.fill('');
  await frame.getByRole('button', { name: '按来源分组' }).click();
  await frame.locator('.model-enabled-group-head').first().waitFor();
  await check('grouped', 6, 0);
  await frame.locator('.model-enabled-group-link').filter({ hasText: 'Text' }).click();
  await frame.locator('[data-model-id]').first().waitFor();
  await check('catalog', 4, 0);
  console.log('Model columns aligned across enabled, grouped and catalog views.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
