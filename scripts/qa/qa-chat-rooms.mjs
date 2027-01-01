// Visible dev Electron. Start pnpm run web and run private → room → reopen with the same fresh stamp.
// node scripts/qa/qa-chat-rooms.mjs private 123120 智谱 GLM-5.3-Flash
// Optional last two arguments for room are names of two existing chat Bots. Retain the new records.
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';

const [mode, stamp, arg1, arg2] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
assert.ok(['private', 'room', 'reopen'].includes(mode));
assert.match(stamp, /^\d{6,14}$/);
const name = '周报搭档 · ' + stamp;
const room = '周报碰头会 · ' + stamp;
const first = '周报初稿 · ' + stamp;
const next = '下周计划 · ' + stamp;
const desktop = launchDevDesktop();
const timeout = 120000;
let page;
const button = (label, scope = page) => scope.getByRole('button', { name: label, exact: true });
const dialog = name => page.getByRole('dialog', { name, exact: true });
const item = name => page.getByRole('menuitem', { name, exact: true });
const list = name => page.getByRole('list', { name, exact: true });
const contact = () => button(name, list('Bot'));
const model = () => button('当前会话模型');
const feed = () => page.locator('.temporary-messages');
const replies = () => feed().locator('.assistant-turn');
const prompts = () => feed().locator('[data-temp-outline-id]');
const header = title => page.locator('.chat-space-title').filter({ hasText: title }).waitFor();
const snap = async stage => {
  if (process.argv.includes('--screens')) await page.screenshot({ path: '.qa/chat-rooms-review/' + stage + '.png', scale: 'css' });
};
async function ask(text, expected, capture) {
  const turn = await prompts().count();
  const before = await replies().count();
  await page.getByLabel('聊天消息', { exact: true }).fill(text);
  await button('发送消息').click();
  await prompts().nth(turn).waitFor();
  if (capture) {
    await page.locator('.temporary-composer-dock .narrative-live-status').waitFor();
    await snap(capture);
  }
  await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  const names = (await feed().locator('.assistant-turn-name').allTextContents()).slice(before);
  if (expected && expected.length > 1) assert.deepEqual([...names].sort(), [...expected].sort());
  else if (expected) assert.deepEqual(names, expected);
  else assert.ok(names.length >= 1 && names.length <= 3);
  for (let i = 0; i < names.length; i++) {
    const body = replies().nth(before + i).locator('.assistant-response:not(.is-narration)').last();
    assert.ok((await body.innerText()).trim());
  }
  assert.equal(await feed().locator('.assistant-turn.has-error').count(), 0);
  assert.equal(await page.locator('.group-address').count(), 0);
  console.log('第', turn + 1, '轮', names, await model().getAttribute('aria-description'));
}
async function rename(title) {
  await button('聊天选项').click();
  await item('重命名').click();
  const input = page.getByLabel('聊天名称', { exact: true });
  await input.fill(title);
  await input.press('Enter');
  await header(title);
}
async function history() {
  await contact().click({ button: 'right' });
  await item('历史对话').click();
  const entry = page.getByRole('menuitemcheckbox').filter({ hasText: first });
  await entry.waitFor();
  await snap('history');
  await entry.click();
  await header(first);
}
async function privateChat() {
  await button('我的 Bot', page.getByRole('complementary', { name: '聊天' })).click();
  await button('新建 Bot', page.locator('.agent-roles-settings')).click();
  const form = dialog('新建 Bot');
  await button('周报助手', form).click();
  await form.getByLabel('名称', { exact: true }).fill(name);
  await button('创建并聊天', form).click();
  await button(name + '的对话').waitFor();
  await contact().waitFor();
  assert.equal(await prompts().count(), 0);
  await ask('本周整理了 12 份用户反馈。请改成一句周报。', [name], 'thinking');
  await rename(first);
  const original = await model().getAttribute('aria-description');
  const provider = arg1 || '智谱';
  assert.ok(!original.includes(provider), '请选择另一家已配置的模型厂商');
  await model().click();
  const picker = dialog('切换模型');
  const section = button(provider, picker);
  if (await section.getAttribute('aria-expanded') !== 'true') await section.click();
  const option = picker.getByRole('menu', { name: provider, exact: true })
    .getByRole('menuitemradio').filter({ hasText: arg2 || 'GLM-5.3-Flash' });
  await option.click();
  await button('确定', picker).click();
  await picker.waitFor({ state: 'hidden' });
  const changed = await model().getAttribute('aria-description');
  assert.ok(changed.includes(provider));
  await ask('沿用刚才的数量，再补充已经处理了 8 份。用一句话概括进度。', [name]);
  assert.equal(await prompts().count(), 2);
  await button(name + '的对话').click();
  await item('新对话').click();
  await header('新对话');
  await page.locator('.chat-space-welcome').waitFor();
  assert.equal(await prompts().count(), 0);
  await ask('下周安排一次用户回访，帮我精简成一句计划。', [name]);
  assert.equal(await model().getAttribute('aria-description'), original);
  await rename(next);
  await history();
  await replies().nth(1).waitFor();
  assert.equal(await model().getAttribute('aria-description'), changed);
  assert.equal(await contact().count(), 1);
  await snap('private');
}

async function createRoom() {
  await contact().click({ button: 'right' });
  await item('与此 Bot 新建房间').click();
  const picker = dialog('新建房间');
  await picker.getByLabel('房间名称').fill(room);
  await button('移除 ' + name, picker).waitFor();
  const names = [name, arg1 || '事实核对 · ' + stamp, arg2 || '读者代表 · ' + stamp];
  for (const [i, label] of names.slice(1).entries()) {
    await picker.getByLabel('搜索 Bot').fill(label);
    if (i ? arg2 : arg1) await button('添加 ' + label, picker).click();
    else {
      await button('新建 Bot', picker).click();
      const form = dialog('新建 Bot');
      await form.getByLabel('名称', { exact: true }).fill(label);
      await form.getByLabel('职责描述').fill(i ? '从读者角度检查周报是否清楚。' : '核对周报数字，简短说明问题。');
      await button('创建并选中', form).click();
    }
    await button('移除 ' + label, picker).waitFor();
  }
  await button('创建房间', picker).click();
  await header(room);
  await button('管理房间成员').waitFor();
  assert.equal(await prompts().count(), 0);
  await ask('你们好啊', names, 'greeting');
  await ask('你们相互认识一下，了解一下各自的职责', names);
  await button('选择回复成员').click();
  await page.getByRole('menuitemcheckbox', { name: names[1], exact: true }).click();
  await page.keyboard.press('Escape');
  await button('取消点名 ' + names[1]).waitFor();
  await ask('大家好，60 份问卷中 18 份提出建议，占多少？只回答百分比。', [names[1]]);
  await ask('把这个比例写成一句周报，只需要一个人回答。');
  await button('选择回复成员').click();
  await page.getByRole('menuitemcheckbox', { name: '所有人', exact: true }).click();
  assert.equal(await page.locator('.group-address').count(), 3);
  await button('清除点名').click();
  assert.equal(await feed().getByText(/按需讨论|依次回复/).count(), 0);
  await snap('room');
}
async function reopen() {
  await list('房间').locator('.temp-history-row').filter({ hasText: room }).click();
  await header(room);
  await prompts().nth(3).waitFor();
  assert.equal(await page.locator('.room-member').count(), 3);
  const authors = await feed().locator('.assistant-turn-name').allTextContents();
  assert.equal(new Set(authors.slice(0, 3)).size, 3);
  assert.deepEqual(authors.slice(0, 3).sort(), authors.slice(3, 6).sort());
  // A greeting or introduction may reorder the speakers by addressing someone first.
  assert.equal(await feed().locator('.group-to .ref-chip-label').first().innerText(), '@' + authors[6]);
  await history();
  await replies().nth(1).waitFor();
  assert.ok((await model().getAttribute('aria-description')).includes(arg1 || '智谱'));
  await button(name + '的对话').click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: next }).click();
  await header(next);
  await replies().first().waitFor();
  assert.equal(await prompts().count(), 1);
  assert.ok(!(await model().getAttribute('aria-description')).includes(arg1 || '智谱'));
  await button('Bot').click();
  await contact().waitFor({ state: 'hidden' });
  await list('房间').locator('.temp-history-row').filter({ hasText: room }).click();
  await header(room);
  await prompts().nth(3).waitFor();
  await snap('reopened');
  console.log('重启后房间、历史对话和各自模型均保留');
}
try {
  page = await desktop.connect();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message.slice(0, 120)));
  page.setDefaultTimeout(12000);
  await page.locator('.spatial-shell').waitFor({ timeout });
  await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout });
  if (!await page.locator('.chat-space-owner').count()) {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  }
  await list('Bot').waitFor();
  if (mode === 'private') await privateChat();
  if (mode === 'room') await createRoom();
  if (mode === 'reopen') await reopen();
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) await snap('error').catch(() => {});
  throw error;
} finally { await desktop.close(); }
