/** Exercise the same controls in toolbars, cards and native dialogs in the built desktop. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestDesktop } from './fixtures/isolated-desktop.mjs';

const qa = fileURLToPath(new URL('../../.qa/', import.meta.url));
await mkdir(qa, { recursive: true });
const output = await mkdtemp(path.join(qa, 'settings-surfaces-'));
console.log('Settings surface screenshots:', output);
const profile = await mkdtemp(path.join(output, 'profile-'));
const workspace = path.join(profile, 'demo');
let app, page;
try {
  await mkdir(workspace);
  ({ app, page } = await launchTestDesktop(workspace, profile, 1396, 900));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  // Supply a removed project even in a fresh profile. Editing and saving use real isolated storage.
  await app.evaluate(({ app }, { workspace, removed }) => {
    const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
    const db = require('./electron/main/core/studio-db.cjs').getStudioDatabase();
    db.upsertWorkspace({ name: 'Weave', cwd: workspace });
    const usage = { providerId: 'demo', modelId: 'Studio', input: 27000, output: 9000, cacheRead: 2000, at: Date.now() };
    db.recordUsageRequest({ ...usage, requestId: 'usage-active', workspace });
    db.recordUsageRequest({ ...usage, requestId: 'usage-removed', workspace: removed });
  }, { workspace, removed: path.join(profile, '原型验证') });
  // Simulate both outcomes without creating or modifying any Git worktrees.
  const defaults = await page.evaluate(cwd => window.piApi.subagentSettings(cwd), workspace);
  await app.evaluate(({ ipcMain }, defaults) => {
    const worktrees = [{ id: 'qa-review', status: 'finished', directoryExists: true,
      name: '配置检查', path: 'demo/review', changedFiles: 2, sizeBytes: 1200 }];
    for (const channel of ['pi:subagent-settings', 'pi:managed-worktrees', 'pi:apply-managed-worktree']) {
      ipcMain.removeHandler(channel);
    }
    ipcMain.handle('pi:subagent-settings', () => ({ ...defaults, worktrees }));
    ipcMain.handle('pi:managed-worktrees', () => []);
    let attempts = 0;
    ipcMain.handle('pi:apply-managed-worktree', (_, id) => {
      if (id !== 'qa-review' || ++attempts % 2) throw new Error('模拟冲突');
      return {};
    });
  }, defaults);
  const node = selector => page.locator(selector);
  const settle = target => target.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(resolve));
    await Promise.allSettled(el.getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
  });
  const style = async target => {
    await settle(target);
    return target.evaluate(el => {
      const css = getComputedStyle(el);
      return { fill: css.backgroundColor, edge: css.borderTopColor, shadow: css.boxShadow, outline: css.outlineStyle };
    });
  };
  const navigate = async (id, target) => {
    await node('[data-settings-page="' + id + '"]').click();
    await target.waitFor();
    await page.waitForFunction(() => !document.documentElement.dataset.pageTransition);
    await page.mouse.move(600, 40);
    await settle(target);
  };
  for (const theme of ['light', 'dark']) {
    const capture = async (name, target, padding = 10) => {
      const box = await target.boundingBox();
      const clip = await page.evaluate(({ box, padding }) => {
        const x = Math.max(0, box.x - padding), y = Math.max(0, box.y - padding);
        return { x, y, width: Math.min(innerWidth - x, box.width + 2 * padding), height: Math.min(innerHeight - y, box.height + 2 * padding) };
      }, { box, padding });
      await page.screenshot({ path: path.join(output, name + '-' + theme + '.png'), clip, scale: 'css' });
    };
    await page.evaluate(theme => localStorage.setItem('pi-studio:preferences', JSON.stringify({ theme })), theme);
    await page.reload();
    await node('.spatial-shell').waitFor();
    await node('.launch-screen').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: '切换空间' }).click();
    await page.getByRole('menuitemradio', { name: '系统设置' }).click();
    const usage = node('.usage-settings');
    const header = usage.locator('.settings-page-header');
    const project = header.getByRole('button', { name: /^按项目筛选使用量/ });
    const calls = usage.locator('[data-metric="requests"] .usage-stat-value');
    const models = usage.locator('.usage-dimension[data-dimension="model"]');
    const legacy = models.locator('.usage-model-row');
    await navigate('usage', legacy);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    assert.match(await project.innerText(), /全部项目/);
    assert.equal(await calls.innerText(), '2');
    assert.equal(await usage.locator('.usage-active-days').count(), 0, 'one active day is already covered by the overview');
    await page.mouse.move(620, 38);
    await settle(usage);
    const rest = await style(project);
    const selects = header.locator('.pi-select-trigger');
    assert.equal(await selects.count(), 2);
    assert.equal(await header.locator('button, input, [role="checkbox"]').count(), 2);
    // The date and project selectors have different widths but share the same control geometry.
    const dimensions = target => target.evaluate(el => {
      const box = el.getBoundingClientRect();
      const label = el.querySelector('.pi-select-value');
      const arrow = el.querySelector('.pi-select-chevron');
      const icon = arrow.getBoundingClientRect();
      return {
        height: box.height, radius: getComputedStyle(el).borderRadius,
        text: getComputedStyle(label).font, inset: label.getBoundingClientRect().left - box.left,
        arrow: [icon.width, icon.height, box.right - icon.right, getComputedStyle(arrow).strokeWidth],
      };
    });
    const projectSize = await dimensions(project);
    for (const select of await selects.all()) {
      assert.deepEqual(await style(select), rest);
      assert.deepEqual(await dimensions(select), projectSize);
    }
    for (const name of ['模型价格', '刷新用量']) {
      assert.ok(await usage.locator('.usage-footer').getByRole('button', { name }).isVisible(), name);
    }
    await capture('usage', usage);
    // A retained daily total without request rows must not offer an empty history.
    const detail = models.locator('.usage-row-detail');
    assert.equal(await legacy.getAttribute('aria-expanded'), 'false');
    await legacy.click();
    await detail.waitFor();
    assert.equal(await legacy.getAttribute('aria-expanded'), 'true');
    assert.match(await detail.innerText(), /仅有历史汇总/);
    assert.doesNotMatch(await detail.innerText(), /估算费用|未提供/);
    assert.equal(await usage.getByRole('button', { name: /调用记录|查看趋势|收起趋势/ }).count(), 0);
    await legacy.click();
    await detail.waitFor({ state: 'hidden' });
    assert.equal(await legacy.getAttribute('aria-expanded'), 'false');
    await project.hover();
    const hover = await style(project);
    assert.notEqual(hover.fill, rest.fill);
    await project.click();
    const opened = await style(project);
    const option = page.getByRole('option', { name: /原型验证/ });
    await option.hover();
    await settle(page.getByRole('listbox'));
    await capture('menu', header, 168);
    await option.click();
    assert.match(await project.innerText(), /原型验证/);
    await calls.filter({ hasText: /^1$/ }).waitFor();
    await project.click();
    await page.getByRole('option', { name: '未移除项目', exact: true }).click();
    assert.match(await project.innerText(), /未移除项目/);
    await project.click();
    await page.getByRole('listbox').waitFor();
    assert.equal(await option.count(), 0);
    await page.getByRole('option', { name: '全部项目', exact: true }).click();
    await calls.filter({ hasText: /^2$/ }).waitFor();
    assert.match(await project.innerText(), /全部项目/);
    await project.click();
    await option.waitFor();
    await page.keyboard.press('Escape');

    const search = node('.request-events-search');
    const input = search.locator('input');
    await navigate('request-events', search);
    const filter = node('.request-events-filters .pi-select-trigger').first();
    assert.deepEqual(await style(filter), rest);
    await filter.hover();
    assert.deepEqual(await style(filter), hover);
    await input.click();
    const focus = await style(search);
    assert.deepEqual(opened, focus);
    assert.match(focus.shadow, /0px 0px 0px 1px$/);
    assert.equal((await style(input)).shadow, 'none');
    assert.equal((await style(input)).fill, 'rgba(0, 0, 0, 0)');
    await capture('focus', node('.request-events-toolbar'));
    await input.fill('Studio');
    await page.keyboard.press('Escape');
    assert.equal(await input.inputValue(), '');

    const name = node('.tool-profile-dialog .profile-identity-field input').first();
    const tools = node('.agent-tools-settings');
    const cancel = node('.tool-profile-dialog').getByRole('button', { name: '取消', exact: true });
    await navigate('agent-profiles', tools.locator('.tools-spec-card').first());
    const tabs = node('.agent-profiles-settings .settings-tabs');
    const track = (await style(tabs)).fill;
    const permissions = tabs.getByRole('tab', { name: '权限策略' });
    await permissions.hover();
    await settle(tabs);
    await capture('tabs', node('.agents-subtabs'), 8);
    await permissions.click();
    await node('.perm-console').waitFor();
    assert.equal(await permissions.getAttribute('aria-selected'), 'true');
    await tabs.getByRole('tab', { name: '工具方案' }).click();
    await tools.locator('.tools-spec-card').first().click();
    await name.waitFor();
    await settle(node('.tool-profile-dialog'));
    assert.equal(await name.evaluate(el => el.closest('.dialog-body').scrollTop), 0);
    await name.hover();
    await name.click();
    assert.deepEqual(await style(name), focus);
    await capture('form', node('.tool-profile-dialog'));
    await page.keyboard.press('Tab');
    const description = node('.tool-profile-dialog .profile-identity-desc input');
    assert.ok(await description.evaluate(el => el === document.activeElement));
    const keyboard = await style(description);
    assert.notEqual(keyboard.edge, focus.edge, 'Tab strengthens the existing edge');
    assert.equal(keyboard.shadow, focus.shadow);
    assert.equal(keyboard.fill, focus.fill);
    assert.equal(keyboard.outline, 'none', 'Keyboard focus must not add a second outline');
    const changed = await name.inputValue() + ' · 草稿';
    await name.fill(changed);
    await cancel.click();
    const confirm = node('.confirm-card.is-discard');
    await confirm.waitFor();
    await settle(confirm);
    assert.ok(await confirm.locator('.confirm-cancel').evaluate(el => el === document.activeElement));
    await capture('discard', confirm, 36);
    await page.keyboard.press('Escape');
    await confirm.waitFor({ state: 'hidden' });
    assert.equal(await name.inputValue(), changed);
    await cancel.click();
    await confirm.locator('.confirm-accept').click();
    await name.waitFor({ state: 'hidden' });
    assert.equal(await node('.pi-toast-burst').count(), 0);

    const create = async suffix => {
      await tools.getByRole('button', { name: '新建方案', exact: true }).click();
      await name.fill('工具方案 ' + theme + suffix);
      await node('.tool-profile-dialog').getByRole('button', { name: '创建方案' }).click();
      await name.waitFor({ state: 'hidden' });
    };
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await node('.pi-toast').first().waitFor({ state: 'hidden' });
    await create('-demo');
    const burst = node('.pi-toast-burst');
    await burst.waitFor();
    assert.equal(await burst.locator('i').count(), 12);
    await burst.evaluate(el => {
      for (const anim of el.getAnimations({ subtree: true })) {
        anim.pause();
        anim.currentTime = 360;
      }
    });
    await settle(node('.pi-toast-icon > svg'));
    await capture('success', node('.pi-toast.is-success').filter({ has: burst }), 72);
    await burst.evaluate(el => el.getAnimations({ subtree: true }).forEach(a => a.play()));
    await settle(burst);
    await burst.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await create('-quiet');
    await burst.waitFor({ state: 'attached' });
    assert.equal(await burst.isVisible(), false);
    await burst.waitFor({ state: 'detached' });
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    const advanced = node('.settings-preference-card').filter({ has: node('.terminal-scrollback-control') });
    await navigate('terminal', advanced);
    const custom = advanced.getByText('自定义', { exact: true });
    await custom.click();
    await advanced.scrollIntoViewIfNeeded();
    await page.mouse.move(600, 40);
    await settle(advanced);
    const segment = advanced.locator('.settings-segments').first();
    assert.equal((await style(segment)).fill, track);
    await capture('segments', advanced);
    const word = advanced.getByLabel('单词分隔符', { exact: true });
    await word.hover();
    assert.deepEqual(await style(word), hover);
    await word.click();
    assert.deepEqual(await style(word), focus);
    const stepper = advanced.locator('.settings-stepper').first();
    await stepper.locator('.settings-stepper-value').click();
    const number = stepper.locator('input');
    await number.waitFor();
    assert.equal((await style(number)).shadow, 'none');
    assert.equal((await style(stepper)).shadow, focus.shadow);
    await page.keyboard.press('Escape');
    const collaboration = page.getByRole('tab', { name: '多任务协作' });
    await navigate('agents', collaboration);
    await collaboration.click();
    await page.getByRole('button', { name: '配置子智能体', exact: true }).first().click();
    const apply = node('[data-worktree-id="qa-review"]').getByRole('button', { name: '应用', exact: true });
    await apply.click();
    const proceed = page.getByRole('button', { name: '应用改动', exact: true });
    await proceed.waitFor();
    await settle(node('.confirm-card.is-action'));
    await capture('apply', node('.confirm-card.is-action'), 36);
    await proceed.click();
    await node('.pi-toast.is-error').filter({ hasText: '模拟冲突' }).waitFor();
    assert.equal(await burst.count(), 0);
    await apply.click();
    await proceed.click();
    await burst.waitFor();
    assert.match(await node('.pi-toast').filter({ has: burst }).innerText(), /工作树改动已应用/);
    await page.keyboard.press('Escape');
    await node('.subagent-defaults-dialog').waitFor({ state: 'hidden' });
    console.log('verified', theme);
  }
  assert.deepEqual(errors, []);
} catch (error) {
  if (page && !page.isClosed()) {
    console.error(await page.evaluate(() => [document.querySelector('.settings-content h1')?.innerText, ...Array.from(document.querySelectorAll('dialog[open] h2,.pi-toast-message')).map(el => el.innerText)]));
  }
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
