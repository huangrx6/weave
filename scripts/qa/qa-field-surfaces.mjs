/** Check the built renderer in an isolated desktop. All vault rows are synthetic. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const qa = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(qa, { recursive: true });
const output = await mkdtemp(path.join(qa, 'field-surfaces-'));
const screenshots = Boolean(process.env.WEAVE_QA_SCREEN);
const profile = path.join(output, 'profile');
const workspace = path.join(profile, 'workspace');
let app, page;
try {
  await mkdir(workspace, { recursive: true });
  ({ app, page } = await launchTestDesktop(workspace, profile, 1360, 840));
  await app.evaluate(({ app, ipcMain }, cwd) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    require('./electron/main/core/studio-db.cjs').getStudioDatabase().upsertWorkspace({ name: '范围验证', cwd });
    ipcMain.removeHandler('pi:secrets-list');
    ipcMain.handle('pi:secrets-list', () => ['STUDIO', 'DESIGN', 'SEARCH', 'DOCS', 'BUILD', 'DEMO'].map(id => ({
      name: id + '_API_KEY', updatedAt: Date.UTC(2026, 11, 17), uses: [{ kind: 'provider', id: id.toLowerCase() }],
    })));
  }, workspace);
  await page.reload();
  await page.locator('.spatial-shell').waitFor({ timeout: 25000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  // A scope change must be keyboard-accessible without opening a folder picker.
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '能力中心' }).click();
  await page.locator('.spatial-subnav').getByRole('button', { name: '技能管理', exact: true }).click();
  await page.getByRole('button', { name: '添加技能', exact: true }).click();
  const scope = page.getByRole('radiogroup', { name: '技能生效范围' });
  const project = scope.getByRole('radio', { name: '项目' });
  const globalScope = scope.getByRole('radio', { name: '全局' });
  assert.ok(await project.isEnabled());
  await globalScope.press('ArrowRight');
  await page.getByRole('button', { name: '项目技能工作区' }).waitFor({ timeout: 5000 });
  assert.ok(await project.isChecked());
  await project.press('ArrowLeft');
  assert.ok(await globalScope.isChecked());
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '丢弃更改', exact: true }).click();
  await scope.waitFor({ state: 'detached' });
  // Exercise the model search and pricing filters that only appear in larger catalogs.
  await page.evaluate(async cwd => {
    const api = window.piApi, models = [];
    for (const providerId of ['studio', 'design']) {
      await api.addProvider({ cwd, providerId, name: providerId, api: 'openai-completions',
        baseUrl: 'https://qa.invalid/v1', apiKey: 'local-test-only' });
      for (const modelId of providerId === 'studio' ? ['flash', 'pro', 'mini', 'vision', 'code', 'max'] : ['lite']) {
        await api.addCustomModel({ cwd, providerId, modelId, name: providerId + ' ' + modelId, contextWindow: 128000, maxTokens: 8192 });
        models.push(providerId + '/' + modelId);
      }
    }
    await api.setEnabledModels({ cwd, models });
    await api.setDefaultModel(models[0], cwd);
  }, workspace);
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  await page.locator('[data-settings-page=secrets]').click();
  const search = page.locator('.secret-vault-search');
  await search.waitFor();
  await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  const inspect = locator => locator.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
    const style = getComputedStyle(el);
    return { bg: style.backgroundColor, border: style.borderTopColor, shadow: style.boxShadow,
      outline: style.outlineStyle, edge: style.borderTopWidth, height: el.getBoundingClientRect().height };
  });
  const capture = async (locator, name, height) => {
    if (!screenshots) return;
    const box = await locator.boundingBox();
    await page.screenshot({ path: path.join(output, name + '.png'), scale: 'css', clip: {
      x: box.x - 16, y: box.y - 16, width: box.width + 32, height: (height || box.height) + 32,
    } });
  };
  // Resolve the current theme at the root. A field's local styles must not redefine these roles.
  const surfaces = () => page.evaluate(() => {
    const probe = document.createElement('span');
    document.body.append(probe);
    const color = role => {
      probe.style.color = 'var(--' + role + ')';
      return getComputedStyle(probe).color;
    };
    const result = {
      cardBg: color('settings-card-bg'), cardBorder: color('studio-panel-border'),
      fieldBg: color('field-bg'), hoverBg: color('field-hover-bg'), focus: color('field-focus-border'),
    };
    probe.remove();
    return result;
  });
  const checkStates = async (field, resting, hover, captureIdle, editor = field) => {
    const idle = await inspect(field);
    assert.equal(idle.bg, resting);
    await captureIdle?.();
    await editor.hover();
    const hovered = await inspect(field);
    assert.equal(hovered.bg, hover);
    assert.notEqual(hovered.border, idle.border);
    await editor.click();
    const focused = await inspect(field);
    assert.equal(focused.bg, resting);
    assert.equal(focused.border, (await surfaces()).focus);
    assert.notEqual(focused.shadow, 'none');
    assert.equal(focused.outline, 'none');
    assert.equal(focused.height, idle.height);
    if (editor !== field) {
      const inner = await inspect(editor);
      assert.equal(inner.bg, 'rgba(0, 0, 0, 0)');
      assert.equal(inner.edge, '0px');
      assert.equal(inner.outline, 'none');
      assert.equal(inner.shadow, 'none');
    }
  };
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await page.mouse.move(4, 4);
    await search.blur();
    const card = page.locator('.secret-vault-page .settings-preference-card').first();
    const panel = await inspect(card);
    const { cardBg, cardBorder, fieldBg, hoverBg } = await surfaces();
    assert.equal(panel.bg, cardBg);
    assert.equal(panel.border, cardBorder);
    await checkStates(search, fieldBg, hoverBg,
      () => capture(page.locator('.secret-vault-page'), theme + '-panel', 265));
    await capture(page.locator('.secret-vault-page'), theme + '-focus', 265);
    await page.getByRole('button', { name: '新增密钥', exact: true }).click();
    const dialog = page.locator('dialog.settings-dialog:modal');
    const input = dialog.locator('.secret-vault-form input').first();
    await input.waitFor();
    await page.mouse.move(4, 4);
    await input.blur();
    await inspect(dialog);
    await checkStates(input, fieldBg, hoverBg,
      () => capture(dialog, theme + '-dialog'));
    await dialog.getByRole('button', { name: '关闭弹框' }).click();
    await dialog.waitFor({ state: 'hidden' });
  }
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const { cardBg, fieldBg, hoverBg } = await surfaces();
    const transparent = 'rgba(0, 0, 0, 0)';
    const visit = async id => {
      await page.locator('[data-settings-page="' + id + '"]').click();
      await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
      await page.mouse.move(4, 4);
    };
    await visit('models');
    await page.locator('.model-workbench-bar').getByText(/^模型来源/).click();
    await page.locator('.model-provider-chip[data-provider-id="studio"]').click();
    const providerTabs = page.getByRole('tablist', { name: 'studio 配置分区' });
    await providerTabs.getByRole('tab', { name: /^模型/ }).focus();
    await page.keyboard.press('ArrowRight');
    await page.getByRole('tabpanel', { name: '连接与计费' }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Home');
    await page.getByRole('tabpanel', { name: /^模型/ }).waitFor({ timeout: 5000 });
    for (const [tab, toolbar, name] of [
      ['已启用', '.model-stage-toolbar', 'models'],
      ['价格总览', '.model-pricing-toolbar', 'prices'],
    ]) {
      await page.locator('.model-workbench-bar').getByText(tab, { exact: false }).first().click();
      const bar = page.locator(toolbar);
      await bar.locator('input').waitFor();
      const card = page.locator('.model-stage');
      assert.equal((await inspect(card)).bg, cardBg);
      assert.equal((await inspect(bar)).bg, transparent);
      await checkStates(bar.locator('.search-field'), fieldBg, hoverBg, null, bar.locator('input'));
      if (name === 'prices') assert.equal((await inspect(bar.locator('.pi-select-trigger'))).bg, fieldBg);
      await capture(page.locator('.model-settings'), theme + '-' + name, name === 'prices' ? 520 : 645);
      if (name === 'prices') {
        await card.locator('.model-pricing-edit-btn').first().click();
        const editor = card.locator('.model-pricing-inline-editor');
        const mode = editor.locator('.pi-select-trigger').first();
        await mode.waitFor();
        await page.mouse.move(4, 4);
        assert.equal((await inspect(mode)).bg, fieldBg);
        await capture(editor, theme + '-price-editor');
      }
    }
    await visit('usage');
    const filter = page.locator('.usage-project-filter');
    assert.equal((await inspect(filter)).bg, transparent);
    for (const name of [/^用量时间范围/, /^按项目筛选使用量/]) {
      assert.equal((await inspect(filter.getByRole('button', { name }))).bg, fieldBg);
    }
    await visit('request-events');
    const box = page.locator('.request-events-search');
    const inner = box.locator('input');
    assert.equal((await inspect(box)).bg, (await inspect(page.locator('.request-events-filters .pi-select-trigger').first())).bg);
    await inner.hover();
    assert.equal((await inspect(inner)).bg, transparent);
    await page.mouse.move(4, 4);
    await checkStates(box, fieldBg, hoverBg, null, inner);
  }
  console.log('Field surfaces checked', screenshots ? output : '');
} catch (error) {
  if (screenshots && page) await page.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  try { await app?.close(); }
  finally { await rm(screenshots ? profile : output, { recursive: true, force: true }); }
}
