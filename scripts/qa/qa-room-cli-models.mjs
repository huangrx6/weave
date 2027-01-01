// Run with the dev Vite server and signed-in local Codex and Antigravity CLIs.
// Retain the new empty room in the dev profile. No prompts or project operations.
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';

const desktop = launchDevDesktop();
const errors = [];
try {
  const page = await desktop.connect();
  page.on('pageerror', error => errors.push(error.message.slice(0, 120)));
  page.setDefaultTimeout(35000);
  const button = name => page.getByRole('button', { name, exact: true });
  const search = page.getByLabel('搜索模型', { exact: true });
  const rows = page.locator('.thread-picker-sources .model-option');
  const confirm = page.locator('.catalog-model-pane').getByRole('button', { name: '确定', exact: true });
  await page.locator('.spatial-shell').waitFor({ timeout: 120000 });
  await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout: 90000 });
  if (!await button('新建房间').isVisible()) {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  }
  await button('新建房间').click();
  await button('房间模型').click();
  await button('Codex CLI').waitFor();
  await button('Antigravity CLI').waitFor();
  console.log('CLI 来源', await page.locator('.thread-source-toggle').evaluateAll(nodes =>
    nodes.map(node => [node.getAttribute('aria-label'), node.getAttribute('aria-description')])));
  await search.fill('codex');
  const codex = page.getByRole('group', { name: 'Codex CLI', exact: true }).locator('.model-option').first();
  await codex.click();
  await page.locator('.catalog-model-info').getByText(/仅支持文本/).waitFor();
  await confirm.click();
  console.log('已在新建房间选择 Codex');
  const title = 'CLI 模型切换验收 ' + Date.now();
  await page.getByLabel('房间名称', { exact: true }).fill(title);
  const add = page.locator('.chat-group-picker button[aria-label^="添加 "]:enabled');
  await add.first().click();
  await add.first().click();
  await button('创建房间').click();
  await page.locator('.temp-history-row.is-active').getByText(title, { exact: true }).waitFor();
  const picker = button('当前会话模型');
  await picker.click();
  await page.locator('.thread-picker-sources .model-option[aria-checked=true][aria-description^="Codex CLI"]').waitFor();
  await search.fill('gemini');
  const gemini = page.getByRole('group', { name: 'Antigravity CLI', exact: true }).locator('.model-option');
  await gemini.first().waitFor();
  console.log('Gemini 系列', await gemini.allTextContents());
  await gemini.first().click();
  await page.locator('.catalog-model-info').getByText('Antigravity CLI', { exact: true }).waitFor();
  await page.getByRole('slider').first().waitFor();
  await confirm.click();
  await search.waitFor({ state: 'hidden' });
  await picker.click();
  await rows.first().waitFor();
  await page.locator('.thread-picker-sources .model-option[aria-checked=true][aria-description^="Antigravity CLI"]').waitFor();
  await button('跟随成员').click();
  await page.keyboard.press('Escape');
  await search.waitFor({ state: 'hidden' });
  assert.match(await picker.innerText(), /Gemini/i);
  async function checkAccess(group) {
    await button('输入选项').click();
    await page.getByRole('menu').getByText(group ? '房间设置' : '当前聊天设置', { exact: true }).click();
    for (const name of [group ? '单独 @ 时允许只读工具和技能' : '每次调用前确认', '工具', '技能', 'MCP']) {
      await page.getByRole('switch', { name, exact: true }).waitFor();
    }
    await page.keyboard.press('Escape');
    await page.getByRole('switch', { name: '工具', exact: true }).waitFor({ state: 'hidden' });
  }
  await checkAccess(true);
  await picker.click();
  await button('跟随成员').click();
  await confirm.click();
  await search.waitFor({ state: 'hidden' });
  assert.match(await picker.innerText(), /跟随成员/);
  await page.locator('button[aria-label="新聊天"]').first().click();
  await picker.click();
  await button('Codex CLI').waitFor();
  await search.fill('codex');
  await codex.click();
  await page.locator('.catalog-model-info').getByText(/工具由 Weave/).waitFor();
  await confirm.click();
  await search.waitFor({ state: 'hidden' });
  await checkAccess(false);
  console.log('普通聊天和房间的 CLI 工具、技能与审批设置通过');
  assert.deepEqual(errors, []);
  console.log('房间模型确认、重开、取消、恢复跟随成员通过');
} finally {
  await desktop.close();
}
