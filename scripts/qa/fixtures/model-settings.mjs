import assert from 'node:assert/strict';
import path from 'node:path';

/** Use the isolated desktop's own catalog, defaults and title settings. */
export async function checkSettingsPickers({ app, page, output, current, candidate }) {
  await page.reload();
  await page.locator('.spatial-shell').waitFor();
  await page.locator('.launch-screen').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '切换空间' }).click();
  await page.getByRole('menuitemradio', { name: '系统设置' }).click();
  const visit = async id => {
    await page.locator('[data-settings-page="' + id + '"]').click();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
  };
  const dialog = page.locator('dialog.thread-picker:modal');
  const button = name => page.getByRole('button', { name, exact: true });
  const row = model => dialog.getByRole('menuitemradio').filter({ hasText: model.name });
  const columns = () => dialog.locator('.thread-picker-body').evaluate(node => [...node.children].map(c => c.offsetWidth));
  const open = async trigger => {
    assert.equal(await trigger.getAttribute('aria-haspopup'), 'dialog');
    await trigger.click();
    await dialog.getByRole('textbox', { name: '搜索模型' }).waitFor();
    await row(candidate).waitFor();
  };
  const finish = async action => {
    await dialog.getByRole('button', { name: action, exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
  };
  const defaults = button('新对话默认模型');
  const readDefault = () => page.evaluate(async () => {
    const { modelRef, thinkingLevel } = (await window.piApi.models()).defaultSelection;
    return [modelRef, thinkingLevel];
  });
  const readTitle = () => page.evaluate(async () => (await window.piApi.conversationTitleSettings()).modelRef);
  await visit('models');
  await defaults.filter({ hasText: current.name }).waitFor();
  const initial = await readDefault();
  // Count invocations without replacing persistence with a mock.
  const writes = await app.evaluateHandle(({ ipcMain }) => {
    const calls = [];
    const originals = new Map();
    for (const channel of ['pi:set-default-model', 'pi:set-default-thinking-level']) {
      const original = ipcMain._invokeHandlers.get(channel);
      if (!original) continue;
      originals.set(channel, original);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (...args) => {
        calls.push(channel);
        return original(...args);
      });
    }
    return { calls, restore() {
      for (const [channel, original] of originals) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, original);
      }
    } };
  });
  await open(defaults);
  const sizes = await columns();
  assert.equal(sizes.length, 2);
  assert.equal(await row(current).getAttribute('aria-checked'), 'true');
  const stage = async () => {
    await row(candidate).click();
    await dialog.locator('.thinking-level-tab').filter({ hasText: /^High$/ }).click();
    assert.equal(await row(candidate).getAttribute('aria-checked'), 'true');
  };
  await stage();
  assert.equal(await dialog.locator('.catalog-model-meta code').innerText(), candidate.id);
  await dialog.screenshot({ path: path.join(output, 'settings-default.png'), scale: 'css' });
  assert.deepEqual(await readDefault(), initial);
  await finish('取消');
  assert.ok(await defaults.evaluate(el => document.activeElement === el));
  assert.deepEqual(await writes.evaluate(trace => trace.calls), []);
  await open(defaults);
  assert.equal(await row(current).getAttribute('aria-checked'), 'true');
  await stage();
  await finish('确定');
  await defaults.filter({ hasText: candidate.name }).waitFor();
  assert.deepEqual(await readDefault(), [candidate.id, 'high']);
  assert.deepEqual(await writes.evaluate(trace => trace.calls), ['pi:set-default-model']);
  await open(defaults);
  const reset = dialog.getByRole('button', { name: '默认', exact: true });
  await reset.click();
  assert.equal(await reset.getAttribute('aria-pressed'), 'true');
  assert.equal(await dialog.locator('.thinking-effort-value').innerText(), 'Low');
  await finish('取消');
  assert.deepEqual(await readDefault(), [candidate.id, 'high']);
  assert.deepEqual(await writes.evaluate(trace => trace.calls), ['pi:set-default-model']);
  await writes.evaluate(trace => trace.restore());
  await writes.dispose();

  await visit('general');
  const naming = button('会话命名模型');
  await open(naming);
  assert.deepEqual(await columns(), sizes);
  await row(current).click();
  assert.equal(await dialog.getByRole('slider').count(), 0);
  assert.equal(await readTitle(), '');
  await dialog.screenshot({ path: path.join(output, 'settings-title.png'), scale: 'css' });
  await finish('确定');
  assert.equal(await readTitle(), current.id);
  await open(naming);
  await dialog.locator('.catalog-alternatives button[aria-pressed]').filter({ hasText: '跟随当前会话模型' }).click();
  await finish('确定');
  assert.equal(await readTitle(), '');
  assert.deepEqual(await readDefault(), [candidate.id, 'high']);

  // Portaled pickers inside another modal must return focus without closing or saving the parent.
  await visit('agents');
  await page.getByRole('tab', { name: '多任务协作', exact: true }).click();
  await button('配置子智能体').click();
  const nested = button('子智能体默认模型');
  const previous = await nested.innerText();
  await open(nested);
  assert.deepEqual(await columns(), sizes);
  assert.match(await dialog.locator('.catalog-alternatives button[aria-pressed=true]').innerText(), /使用发起对话的模型/);
  await row(current).click();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  assert.ok(await nested.evaluate(el => document.activeElement === el));
  assert.equal(await nested.innerText(), previous);
  await page.keyboard.press('Escape');
  await page.locator('.subagent-defaults-dialog').waitFor({ state: 'detached' });
  await page.evaluate(([modelRef, level]) => window.piApi.setDefaultModel(modelRef, undefined, level), initial);
  console.log('Settings pickers verified single-write defaults, independent naming, inheritance and nested Escape.');
}
