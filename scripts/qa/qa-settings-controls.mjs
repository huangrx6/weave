/** Exercise settings controls and role actions without calling external services. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDisclosure } from './fixtures/check-disclosure.mjs';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const output = fileURLToPath(new URL('../../.qa/settings-controls/', import.meta.url));
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app, page;
try {
  await mkdir(workspace);
  process.env.PI_STUDIO_USER_DATA = profile;
  process.env.PI_STUDIO_DB = path.join(profile, 'studio.sqlite');
  const { createStudioDatabase } = await import('../../electron/main/core/studio-db.cjs');
  const { saveSpeechSettings } = await import('../../electron/main/domains/speech/store.cjs');
  const db = createStudioDatabase(process.env.PI_STUDIO_DB);
  try {
    const providerId = 'demo';
    db.upsertProvider({ id: providerId, name: '示例来源', baseUrl: 'http://127.0.0.1:9/v1' });
    for (const modelId of ['demo-asr', 'demo-whisper', 'demo-image', 'old-asr']) db.upsertModel({ providerId, modelId });
    saveSpeechSettings({ engine: 'cloud', cloudProviderId: providerId, cloudModelId: 'old-asr' }, db);
    db.upsertModel({ providerId, modelId: 'old-asr', enabled: false });
  } finally { db.close(); }
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 980));
  await page.setViewportSize({ width: 1396, height: 2100 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.spatial-shell').waitFor({ timeout: 30000 });
  await app.evaluate(({ ipcMain }) => {
    const set = (channel, handler) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_, payload) => handler(payload));
    };
    const settings = { defaultEngineId: 'pi-studio', engines: {} };
    set('pi:team-settings', () => settings);
    set('pi:team-save-settings', patch => {
      Object.assign(settings.engines, patch.engines);
      return settings;
    });
    set('pi:team-engines', () => [
      ['pi-studio', 'Weave 内置'], ['codex', 'Codex CLI'], ['antigravity-cli', 'Antigravity CLI'],
      ['opencode', 'OpenCode'], ['pi-cli', 'Pi CLI'], ['gemini', 'Gemini CLI'],
    ].map(([id, name]) => ({ id, name, available: id !== 'gemini', version: '1.2.0',
      protocol: 'stream-json', binaryPath: '/opt/tools/' + id, installCommand: 'example install ' + id })));
    set('pi:team-probe-engine', () => ({ ok: true, authStatus: 'ready', durationMs: 42, authDetail: '就绪' }));
  });
  const navigate = async (id, selector) => {
    await page.locator('[data-settings-page="' + id + '"]').click();
    await page.locator(selector).first().waitFor();
  };
  const content = page.locator('.settings-page-frame');
  const capture = async name => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(260);
    await content.screenshot({ path: path.join(output, name + '.png'), scale: 'css', animations: 'disabled' });
    const overflow = await content.evaluate(root => [...root.querySelectorAll('.preference-row, .speech-field-actions, .engines-deck-row, .speech-model-row, .nf-settings .settings-page-header, .speech-vocab-form')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], name);
    const narrow = await content.evaluate(el => {
      const prev = el.style.width;
      el.style.width = '480px';
      const overflow = el.scrollWidth - el.clientWidth;
      el.style.width = prev;
      return overflow;
    });
    assert.ok(narrow <= 1, name + ' overflows by ' + narrow);
  };
  const button = name => content.getByRole('button', { name, exact: true });
  const color = locator => locator.evaluate(async el => {
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(el.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished));
    return getComputedStyle(el).color;
  });
  const checkDelete = async (target, neighbor, cancelByClick = false) => {
    await page.mouse.move(0, 0);
    assert.equal(await color(target), await color(neighbor), 'delete should start neutral');
    await target.hover();
    const hover = await color(target);
    await page.mouse.move(0, 0);
    await target.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    assert.ok(await target.evaluate(el => el.matches(':focus-visible')));
    const focus = await color(target);
    await page.keyboard.press('Enter');
    const confirm = page.locator('.confirm-native-dialog[open]');
    const { danger, fill, expectedFill } = await confirm.locator('.danger-button').evaluate(button => {
      const probe = document.createElement('span');
      probe.style.cssText = 'color:var(--error);background:var(--error-button-bg)';
      button.parentElement.append(probe);
      const { color: danger, backgroundColor: expectedFill } = getComputedStyle(probe);
      probe.remove();
      return { danger, expectedFill, fill: getComputedStyle(button).backgroundColor };
    });
    assert.equal(fill, expectedFill);
    assert.notEqual(danger, await color(neighbor));
    assert.equal(hover, danger);
    assert.equal(focus, danger);
    if (cancelByClick) await confirm.locator('.confirm-cancel').click();
    else await page.keyboard.press('Escape');
    await confirm.waitFor({ state: 'detached' });
    assert.ok(await target.evaluate(el => el === document.activeElement));
  };
  const footer = page.locator('.pi-side-drawer .panel-footer');
  const checkDrawerDelete = async () => {
    await footer.waitFor();
    await checkDelete(footer.getByRole('button', { name: '删除' }), footer.getByRole('button', { name: /另存模板|复制模板/ }), true);
  };
  const closeDrawer = async () => {
    await page.keyboard.press('Escape');
    await footer.waitFor({ state: 'hidden' });
  };
  for (const theme of ['dark', 'light']) {
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await page.locator('.spatial-shell').waitFor();
    await page.locator('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    await navigate('notifications', '.nf-settings .settings-page-header');
    // The moving rows and their rail need the same opaque backing on macOS.
    const rail = page.locator('.studio-sidebar[data-rail=settings]');
    const list = rail.locator('.settings-navigation-pages');
    assert.equal(await list.evaluate(el => getComputedStyle(el).maskImage), 'none');
    if (await rail.evaluate(el => document.documentElement.dataset.platform === 'darwin'
      && !el.closest('.has-custom-background')
      && matchMedia('(prefers-reduced-transparency: no-preference) and (forced-colors: none)').matches)) {
      const fill = await rail.evaluate(el => getComputedStyle(el).backgroundColor);
      assert.match(fill, /^rgb\(/, 'settings rail should have an opaque backing in ' + theme);
      assert.equal(await list.evaluate(el => getComputedStyle(el).backgroundColor), fill);
    }
    await capture('notifications-' + theme);
    const machines = content.locator('.nf-machines-trigger');
    await page.emulateMedia({ reducedMotion: theme === 'dark' ? 'no-preference' : 'reduce' });
    await checkDisclosure(machines, '.nf-machines-row');
    await content.locator('.nf-machines-list').waitFor();
    await checkDisclosure(machines, '.nf-machines-row');
    for (const name of ['窗口在前台时静音', '免打扰时段']) {
      const toggle = content.getByRole('switch', { name, exact: true });
      await checkDisclosure(toggle, 'section');
      if (name === '免打扰时段') {
        const time = content.getByRole('heading', { name: '起止时间' });
        const aligned = await time.evaluate(el => {
          const frame = el.closest('.settings-page-frame');
          frame.style.width = '360px';
          const row = el.closest('.preference-row');
          const fits = el.offsetHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1 &&
            row.scrollWidth <= row.clientWidth + 1;
          frame.style.removeProperty('width');
          return fits;
        });
        assert.ok(aligned, 'The quiet hours label must fit on one line in narrow settings.');
      }
      await checkDisclosure(toggle, 'section');
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });

    await navigate('agents', '.engines-disclosure');
    await capture('engines-' + theme);
    const row = content.locator('.engines-deck-row').filter({ hasText: 'Codex CLI' });
    const disclosure = row.locator('.engines-disclosure');
    const expanded = async expected => assert.equal(await disclosure.getAttribute('aria-expanded'), String(expected));
    await row.click();
    await expanded(true);
    const args = content.getByPlaceholder(/--profile/);
    await args.fill('--profile demo');
    await row.getByRole('switch').click();
    await page.waitForFunction(() => document.querySelector('.engines-deck-row:has(.engines-disclosure) .switch')?.getAttribute('aria-checked') === 'false');
    await expanded(true);
    assert.equal(await args.inputValue(), '--profile demo');
    await row.getByRole('switch').click();
    await row.click({ position: { x: 30, y: 24 } });
    await expanded(false);
    await button('检测 Codex CLI').click();
    await row.getByText(/就绪.*42ms/).waitFor();
    await expanded(false);
    await page.emulateMedia({ reducedMotion: theme === 'dark' ? 'no-preference' : 'reduce' });
    await checkDisclosure(disclosure, '.engines-deck-item');
    await checkDisclosure(disclosure, '.engines-deck-item');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await disclosure.press('Enter');
    await expanded(true);
    assert.equal(await args.inputValue(), '--profile demo');
    await capture('config-' + theme);
    await disclosure.press('Space');
    await expanded(false);
    await content.locator('.engines-more').click({ position: { x: 100, y: 15 } });
    await content.locator('.team-engine-install-cmd').waitFor();

    await navigate('speech', '.speech-field-actions');
    const model = button('转写模型');
    await model.filter({ hasText: /重新选择|demo-whisper/ }).waitFor();
    await capture('speech-' + theme);
    const pairs = await content.locator('.speech-field-actions').evaluateAll(nodes => nodes.map(node =>
      [...node.children].map(el => [el.offsetWidth, el.offsetHeight])));
    assert.equal(pairs.length, 3);
    assert.ok(pairs.every(pair => pair[0][1] === pair[1][1] && JSON.stringify(pair) === JSON.stringify(pairs[0])), JSON.stringify(pairs));
    const catalog = page.locator('dialog.thread-picker:modal');
    const pickId = async id => {
      await model.click();
      await catalog.getByRole('textbox', { name: '搜索模型' }).fill(id);
      assert.equal(await catalog.locator('.thread-picker-custom-option').count(), 0);
      await catalog.getByRole('menuitemradio', { name: new RegExp(id, 'i') }).click();
      assert.equal(await catalog.getByRole('slider').count(), 0);
    };
    const closeCatalog = async action => {
      await catalog.getByRole('button', { name: action, exact: true }).click();
      await catalog.waitFor({ state: 'detached' });
    };
    const original = await model.innerText();
    assert.match(original, theme === 'dark' ? /重新选择/ : /demo-whisper/);
    assert.equal(await button('测试转写模型').isDisabled(), theme === 'dark');
    await pickId('demo-asr');
    await closeCatalog('取消');
    assert.equal(await model.innerText(), original);
    await pickId('demo-asr');
    await closeCatalog('确定');
    assert.match(await model.innerText(), /demo-asr/);
    assert.equal(await button('测试转写模型').isEnabled(), true);
    await model.click();
    assert.equal(await catalog.getByRole('menuitemradio').count(), 2);
    await catalog.getByRole('menuitemradio', { name: /demo-whisper/i }).click();
    await closeCatalog('确定');
    assert.match(await model.innerText(), /demo-whisper/i);
    await button('本地').click();
    await content.locator('.speech-model-table').waitFor();
    await capture('local-' + theme);
    await button('云端').click();
    await model.waitFor();

    await navigate('agent-roles', '.agents-roles-toolbar');
    await content.getByRole('tab', { name: 'Bot', exact: true }).click();
    const roleCard = content.locator('.role-directory-card').first();
    assert.equal(await color(roleCard.locator('.role-directory-engine')), await color(roleCard.locator('.role-directory-meta')));
    assert.ok(await roleCard.locator('.team-bot-avatar').evaluate(el =>
      el.getBoundingClientRect().width === parseFloat(getComputedStyle(el).getPropertyValue('--team-bot-avatar-size'))));
    assert.equal(await roleCard.getByRole('button', { name: /^删除/ }).count(), 0);
    await roleCard.getByRole('button', { name: /^查看 .+ 详情$/ }).click();
    await checkDrawerDelete();

    // Only custom templates expose delete. Create one in the isolated profile.
    const name = '检查模板 ' + theme;
    await footer.getByRole('button', { name: '另存模板' }).click();
    await page.getByLabel(/模板名称/).fill(name);
    await page.getByRole('button', { name: '保存模板', exact: true }).click();
    await page.getByLabel(/模板名称/).waitFor({ state: 'detached' });
    await closeDrawer();
    await content.getByRole('tab', { name: 'Bot 模板' }).click();
    await content.getByRole('tab', { name: /我的模板/ }).click();
    const template = content.locator('.tm-char-card.is-template').filter({ hasText: name });
    await checkDelete(template.getByRole('button', { name: /^删除/ }), template.getByRole('button', { name: /^编辑/ }));
    await template.locator('.tm-char-name').click();
    await checkDrawerDelete();
    await closeDrawer();
    await content.getByRole('tab', { name: 'Bot', exact: true }).click();
  }
  await navigate('agent-profiles', '.agent-profiles-settings');
  for (const [tab, card, toggle, group] of [
    ['工具方案', '.tools-spec-card', '.agent-tool-group-trigger', '.agent-tool-group'],
    ['提示词与运行', '.harness-stage', '.harness-section-toggle', '.harness-section-item'],
  ]) {
    await content.getByRole('tab', { name: tab, exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await content.locator(card).first().click();
    const trigger = page.locator(toggle).first();
    await trigger.evaluate(el => Promise.allSettled(el.closest('dialog').getAnimations().map(a => a.finished)));
    await trigger.scrollIntoViewIfNeeded();
    await checkDisclosure(trigger, group);
    await checkDisclosure(trigger, group);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.keyboard.press('Escape');
    await trigger.waitFor({ state: 'hidden' });
  }
  console.log('Settings controls passed.');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png'), scale: 'css' }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
