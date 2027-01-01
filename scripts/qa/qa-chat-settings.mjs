// Real desktop, configured provider, two live requests. Leave the new Bot, room and chats for review.
// pnpm run web, then node scripts/qa/qa-chat-settings.mjs 123101 [--screens]
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';

const stamp = process.argv[2];
assert.match(stamp, /^\d{6,14}$/);
const name = '核算助手 · ' + stamp;
const room = '配置核对 · ' + stamp;
const desktop = launchDevDesktop();
const timeout = 120000;
let page;
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
const item = name => page.getByRole('menuitem', { name, exact: true });
const dialog = name => page.getByRole('dialog', { name, exact: true });
const list = name => page.getByRole('list', { name, exact: true });
const contact = () => button(name, list('Bot'));
const toggle = (scope, name) => scope.getByRole('switch', { name, exact: true });
const summary = scope => scope.locator('.chat-resource-summary summary');
async function snap(stage) {
  if (process.argv.includes('--screens')) await page.screenshot({ path: '.qa/chat-settings-' + stamp + '/' + stage + '.png', scale: 'css' });
}
async function space(label) {
  await button('切换空间，Weave').click();
  await page.locator('.studio-sidebar-space-menu').getByText(label, { exact: true }).click();
}
async function settings(group = false) {
  await button('输入选项').click();
  const label = group ? '房间设置' : '当前聊天设置';
  await item(label).click();
  const scope = dialog(label);
  await summary(scope).waitFor();
  return scope;
}
async function save(scope) {
  await button('保存', scope).click();
  await scope.waitFor({ state: 'hidden' });
}
async function checkModel(model) {
  await model.click();
  const picker = dialog('切换模型');
  await picker.locator('.catalog-alternatives').waitFor();
  if (!await picker.getByRole('menuitemradio').count()) {
    await picker.locator('.thread-source-toggle').first().click();
  }
  await picker.getByRole('menuitemradio').first().click();
  await button('确定', picker).click();
  await picker.waitFor({ state: 'hidden' });
  assert.match(await model.getAttribute('aria-description'), /仅用于当前聊天/);
  await model.click();
  await picker.locator('.catalog-alternatives').getByText('跟随 Bot').click();
  await button('确定', picker).click();
  await picker.waitFor({ state: 'hidden' });
  assert.match(await model.getAttribute('aria-description'), /跟随 Bot/);
  console.log('当前聊天固定模型及恢复跟随成功');
}
async function ask(text) {
  const feed = page.locator('.temporary-messages');
  const before = await feed.locator('.assistant-turn').count();
  const editor = page.getByLabel('聊天消息', { exact: true });
  await editor.click();
  await editor.press('End');
  await page.keyboard.insertText(text);
  assert.ok((await editor.innerText()).includes(text));
  await button('发送消息').click();
  const answer = feed.locator('.assistant-turn').nth(before);
  await answer.waitFor({ timeout });
  await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  assert.equal(await feed.locator('.assistant-turn.has-error').count(), 0);
  assert.equal((await answer.locator('.assistant-turn-name').innerText()).trim(), name);
  assert.ok((await answer.locator('.assistant-response:not(.is-narration)').last().innerText()).trim());
}
async function check() {
  await space('系统设置');
  await page.locator('.spatial-settings-nav [data-settings-page="models"]').click();
  await button('聊天空间默认模型').waitFor();
  console.log('已载入聊天空间默认模型');
  await space('聊天空间');
  await list('Bot').waitFor();
  if (!await contact().count()) {
    await button('我的 Bot', page.getByRole('complementary', { name: '聊天' })).click();
    await button('新建 Bot', page.locator('.agent-roles-settings')).click();
    const form = dialog('新建 Bot');
    await button('周报助手', form).click();
    await form.getByLabel('名称', { exact: true }).fill(name);
    await button('创建并聊天', form).click();
  } else await contact().click();
  await button(name + '的对话').waitFor();
  const model = button('当前会话模型');
  await contact().click({ button: 'right' });
  await item('编辑 Bot').click();
  const profile = dialog('编辑 Bot');
  await profile.getByRole('tab', { name: '聊天' }).click();
  await summary(profile).waitFor();
  assert.match(await profile.innerText(), /聊天空间默认工具/);
  assert.match(await profile.innerText(), /聊天空间基线/);
  await page.keyboard.press('Escape');
  await profile.waitFor({ state: 'hidden' });
  await space('聊天空间');
  await contact().click();
  await checkModel(model);
  const scope = await settings();
  const track = await toggle(scope, '工具').boundingBox();
  const thumb = await toggle(scope, '工具').locator('span').boundingBox();
  assert.ok(thumb.x > track.x && thumb.x + thumb.width < track.x + track.width, '开关圆点必须完整位于轨道内');
  for (const label of ['MCP', '技能', '每次调用前确认', '隐身模式']) {
    const control = toggle(scope, label);
    if (await control.isChecked() !== ['每次调用前确认', '隐身模式'].includes(label)) await control.click();
  }
  await summary(scope).click();
  assert.match(await summary(scope).innerText(), /0 个 MCP 工具 · 0 个技能/);
  await snap('private');
  if (await button('保存', scope).isEnabled()) await save(scope);
  else await page.keyboard.press('Escape');
  console.log('已核对 Bot 跟随、隐身和能力范围');
  if (!await page.locator('.temporary-messages .assistant-turn').count()) {
    if (!await button('取消本次禁用工具').count()) {
      await button('输入选项').click();
      await page.getByRole('menuitemcheckbox', { name: '本次禁用工具' }).click();
    }
    await button('取消本次禁用工具').waitFor();
    if (!await page.getByText('长文本', { exact: true }).count()) {
      await page.getByLabel('聊天消息', { exact: true }).click();
      await page.keyboard.insertText('样本\n'.repeat(241));
    }
    await page.getByText('长文本', { exact: true }).first().waitFor();
    await ask('请统计附件中有多少个非空行，简单回答即可。');
    assert.equal(await button('取消本次禁用工具').count(), 0);
    console.log('已发送自动生成的文本附件，本轮限制已重置');
  }
  const row = list('房间').locator('.temp-history-row').filter({ hasText: room });
  if (!await row.count()) {
    await contact().click({ button: 'right' });
    await item('与此 Bot 新建房间').click();
    const picker = dialog('新建房间');
    await picker.getByLabel('房间名称').fill(room);
    await button('移除 ' + name, picker).waitFor();
    await picker.getByRole('button', { name: /^添加 / }).first().click();
    await button('创建房间', picker).click();
  } else await row.click();
  await page.locator('.chat-space-title').filter({ hasText: room }).waitFor();
  const cancel = button('取消点名 ' + name);
  await page.getByLabel('聊天消息', { exact: true }).waitFor();
  if (await cancel.count()) await cancel.click();
  assert.match(await model.getAttribute('aria-description'), /跟随成员/);
  await button('技能和工具').click();
  await button('房间设置', page.locator('.composer-picker')).click();
  const group = dialog('房间设置');
  await summary(group).waitFor();
  const read = toggle(group, '单独 @ 时允许只读工具和技能');
  if (!await read.isChecked()) await read.click();
  await summary(group).click();
  assert.match(await group.innerText(), /仅单独 @/);
  if (await button('保存', group).isEnabled()) await save(group);
  else await page.keyboard.press('Escape');
  await button('选择回复成员').click();
  await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
  await page.keyboard.press('Escape');
  const single = await settings(true);
  await summary(single).click();
  assert.match(await single.innerText(), /逐次确认/);
  assert.doesNotMatch(await single.innerText(), /仅单独 @/);
  const hasSkills = /[1-9]\d* 个技能/.test(await summary(single).innerText());
  await snap('room');
  await page.keyboard.press('Escape');
  if (hasSkills) {
    const editor = page.getByLabel('聊天消息', { exact: true });
    await editor.click();
    await editor.press('End');
    await page.keyboard.insertText('/');
    await page.locator('#composer-suggestions [role=option]').first().waitFor();
    await page.keyboard.press('Escape');
    await editor.press('Backspace');
    assert.ok(!(await editor.innerText()).includes('/'));
    console.log('单人点名后斜杠能列出允许的技能');
  }
  if (!await page.locator('.temporary-messages .assistant-turn').count()) {
    await ask('12 份反馈中已处理 9 份，完成比例是多少？只用心算，简短回答。');
  }
  console.log('已核对房间自动讨论、单人点名及成员回复');
  await page.reload();
  await row.click({ timeout });
  const reopened = await settings(true);
  assert.ok(await toggle(reopened, '单独 @ 时允许只读工具和技能').isChecked());
  await page.keyboard.press('Escape');
  await contact().click();
  await page.locator('.temporary-messages .assistant-turn').first().waitFor();
  const privateAgain = await settings();
  assert.equal(await toggle(privateAgain, 'MCP').isChecked(), false);
  assert.equal(await toggle(privateAgain, '隐身模式').isChecked(), true);
  console.log('重新加载后私聊和房间设置仍各自独立', name, room);
  await page.keyboard.press('Escape');
  await button('聊天选项').click();
  assert.equal(await item('换个对象新建聊天').count(), 0);
  await page.keyboard.press('Escape');
  await page.locator('.studio-sidebar').getByRole('button', { name: '新聊天', exact: true }).click();
  await page.locator('.chat-space-title').filter({ hasText: '普通聊天' }).waitFor();
  assert.match(await model.getAttribute('aria-description'), /跟随聊天默认/);
  const plain = await settings();
  assert.equal(await toggle(plain, '隐身模式').count(), 0);
  assert.equal(await toggle(plain, 'MCP').isChecked(), true);
  await page.keyboard.press('Escape');
  console.log('普通聊天跟随聊天默认，不继承私聊开关');
  await row.click();
  await button('聊天选项').click();
  await item('调用记录').click();
  await page.locator('.req-event-row').first().click();
  await page.locator('summary').filter({ hasText: '技术信息' }).click();
  const info = page.locator('details').filter({ hasText: '发言人' }).last();
  assert.ok((await info.innerText()).includes(name));
  console.log('调用记录中发言人与被点名成员一致');
}
try {
  page = await desktop.connect();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message.slice(0, 120)));
  page.setDefaultTimeout(12000);
  await page.locator('.spatial-shell').waitFor({ timeout });
  await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout });
  await check();
  assert.deepEqual(errors, []);
} catch (e) {
  if (page) await snap('error').catch(() => {});
  throw e;
} finally { await desktop.close(); }
