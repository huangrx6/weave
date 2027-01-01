// pnpm run web, then node scripts/qa/qa-profile-scopes.mjs [--themes] [--screens]
// Real development desktop. No profile selections or permission writes.
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';

const desktop = launchDevDesktop();
const errors = [];
let page;
const nav = id => page.locator('.spatial-settings-nav [data-settings-page="' + id + '"]');
const profiles = () => page.locator('.agent-profiles-settings');
const defaults = () => profiles().locator('.settings-profile-defaults');
const cases = [
  ['工具方案', '.tools-spec-card'],
  ['权限策略', '.perm-col'],
  ['提示词与运行', '.harness-stage'],
];
const legacy = /项目线程|临时会话|临时对话|工作区继承|帮我批准（默认）/;
const screenshot = async (target, name) => {
  if (process.argv.includes('--screens')) await target.screenshot({ path: '.qa/profile-scopes/' + name + '.png', scale: 'css' });
};
async function openSection(tab, card) {
  await profiles().getByRole('tab', { name: tab, exact: true }).click();
  await profiles().locator(card).first().waitFor();
  await defaults().locator('.pi-select-trigger:enabled').first().waitFor();
  await page.waitForFunction(() => !document.querySelector(':active-view-transition'));
  assert.deepEqual(await defaults().locator('.profile-space h3').allInnerTexts(), ['项目空间', '聊天空间', '房间']);
  assert.doesNotMatch(await profiles().innerText(), legacy);
}
async function checkSection(tab, card) {
  await openSection(tab, card);
  const controls = defaults().locator('.pi-select-trigger');
  const count = await controls.count();
  assert.equal(count, 3);
  assert.doesNotMatch(await defaults().innerText(), /当前项目|当前工作树/);
  const boxes = await controls.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().y));
  assert.ok(Math.max(...boxes) - Math.min(...boxes) < 1);
  if (tab === '工具方案' && await profiles().locator(card).count() === 3) {
    const rects = await profiles().locator(card).evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().top));
    assert.ok(Math.max(...rects) - Math.min(...rects) < 1);
  }
  await screenshot(profiles(), tab);
  for (let i = 0; i < count; i++) {
    const trigger = controls.nth(i);
    await trigger.hover();
    await trigger.click();
    const menu = page.getByRole('listbox');
    await menu.waitFor();
    assert.doesNotMatch(await menu.innerText(), legacy);
    assert.doesNotMatch(await menu.innerText(), /跟随项目空间|跟随上级设置/);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate(n => document.activeElement === n));
  }
  await profiles().locator(card).first().click();
  const controlsInEditor = page.locator('.settings-profile-context');
  await controlsInEditor.waitFor();
  assert.doesNotMatch(await controlsInEditor.innerText(), legacy);
  const targets = controlsInEditor.locator('.settings-segments > button');
  const labels = await targets.allInnerTexts();
  assert.deepEqual(labels.slice(0, count), ['项目空间', '聊天空间', '房间']);
  assert.ok(labels.length === count || (labels.length === count + 1 && /^当前(项目|工作树)$/.test(labels[count])));
  for (const target of await targets.all()) {
    await target.click();
    assert.equal(await target.getAttribute('aria-pressed'), 'true');
  }
  await screenshot(controlsInEditor, tab + '-editor');
  await page.keyboard.press('Escape');
  await controlsInEditor.waitFor({ state: 'hidden' });
  if (tab === '权限策略') {
    const details = profiles().locator('.permission-live-overrides');
    await details.locator(':scope > summary').click();
    const scopes = details.locator('.permission-policy-scopes button:enabled');
    for (const option of await scopes.all()) {
      await option.click();
      await page.keyboard.press('Tab');
      await page.waitForFunction(() => !document.querySelector(':active-view-transition'));
      assert.equal(await option.getAttribute('aria-pressed'), 'true');
    }
    await details.locator(':scope > summary').click();
  }
  console.log(tab, count, '范围选择、取消、焦点、编辑器通过');
}
async function checkNarrow() {
  await page.setViewportSize({ width: 850, height: 812 });
  for (const [tab, card] of cases) {
    await openSection(tab, card);
    const metrics = await defaults().evaluate(element => {
      const [first, second, third] = [...element.querySelectorAll('.profile-space')].map(n => n.getBoundingClientRect());
      return [element.scrollWidth - element.clientWidth, Math.min(second.y - first.bottom, third.y - second.bottom), element.clientWidth];
    });
    assert.equal(metrics[0], 0);
    assert.ok(metrics[1] >= -1, '未转为单列 ' + metrics);
    await screenshot(defaults(), tab + '-narrow');
  }
  console.log('窄窗三页签已切换为单列，无横向溢出');
}
async function check() {
  if (!await nav('agent-profiles').isVisible()) {
    await page.getByRole('button', { name: '切换空间，Weave', exact: true }).click();
    await page.locator('.studio-sidebar-space-menu').getByText('系统设置', { exact: true }).click();
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await nav('agent-profiles').click();
  for (const [tab, card] of cases) await checkSection(tab, card);
  if (process.argv.includes('--themes')) {
    const appearance = nav('appearance');
    await appearance.click();
    const initial = (await page.locator('.theme-choice[aria-pressed="true"] .theme-choice-caption').innerText()).trim();
    const next = await page.locator('html').getAttribute('data-theme') === 'dark' ? '浅色' : '深色';
    const selectTheme = label => page.getByRole('button', { name: label, exact: true }).click();
    try {
      await selectTheme(next);
      await nav('agent-profiles').click();
      await checkNarrow();
    } finally {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await appearance.click();
      await selectTheme(initial);
      assert.equal((await page.locator('.theme-choice[aria-pressed="true"] .theme-choice-caption').innerText()).trim(), initial);
      console.log('已恢复主题', initial);
      await nav('agent-profiles').click();
    }
  } else await checkNarrow();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openSection(...cases[0]);
  assert.deepEqual(errors, []);
}
try {
  page = await desktop.connect();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message.slice(0, 120)));
  await page.locator('.spatial-shell').waitFor({ timeout: 120000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout: 120000 });
  await check();
} catch (error) {
  if (page) await screenshot(page, 'error').catch(() => {});
  throw error;
} finally {
  await desktop.close();
}
