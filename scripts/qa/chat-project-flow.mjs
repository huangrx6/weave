// Called by the live chat acceptance runner. The caller has created a unique
// Bot and is viewing its answer in the real development desktop.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, '');
const timeout = 120_000;
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const editorText = editor => editor.evaluate(node => (node.value ?? node.innerText).trim());
const normalize = text => text.replace(/\s+/gu, '');

async function stageExcerpt(page, botName, first) {
  assert.ok(botName?.trim(), '需要本次验收创建的 Bot');
  const owner = page.locator('.chat-space-owner:visible');
  assert.ok((await owner.innerText()).includes(botName), '请从本次验收的 Bot 聊天进入');
  await button(page, '聊天选项').click();
  await page.getByRole('menuitem', { name: '在项目中继续', exact: true }).click();
  const transfer = page.getByRole('dialog', { name: '带到项目', exact: true });
  const preview = transfer.getByLabel('摘录', { exact: true });
  assert.ok((await preview.inputValue()).trim(), '应预填最后一条回答');
  await transfer.getByRole('button', { name: /^目标项目，/ }).click();
  const projects = page.getByRole('listbox', { name: '目标项目' });
  // Match the checkout, never an unrelated project with the same display name.
  await projects.getByRole('option').filter({ has: page.getByText('· ' + project, { exact: true }) }).click();
  assert.equal(await button(transfer, '替换摘录').count(), 0, '已有未发送的项目摘录，停止验收');
  // Exercise the editable preview without sending arbitrary personal content.
  await preview.fill(first);
  await button(transfer, '放入草稿').click();
  const gallery = page.locator('.gallery-question:visible');
  await gallery.locator('.gallery-handoff').waitFor();
  const input = gallery.getByLabel('项目新聊天', { exact: true });
  assert.equal(await editorText(input), first);
  await button(page, '新建工作空间').waitFor();
  return gallery;
}

export async function checkProjectFlow(page, botName) {
  const first = '周报写作练习 ' + botName.split(' · ').at(-1) + '。只聊天，不调用工具、不分工、不读写文件。请用一句话说明周报应如何突出成果。';
  const gallery = await stageExcerpt(page, botName, first);
  await button(gallery, '选择项目对话接收人，项目经理').click();
  const choices = page.getByRole('listbox', { name: '选择项目对话接收人' });
  await choices.waitFor();
  assert.equal(await choices.getByText(botName, { exact: true }).count(), 1, '刚创建的 Bot 应能直接用于项目');
  await page.keyboard.press('Escape');
  await choices.waitFor({ state: 'hidden' });
  await button(gallery, '发送并开始项目对话').click();
  const manager = page.locator('.t2-chat-shell:visible');
  await manager.locator('.t2-msg-user').filter({ hasText: first }).waitFor({ timeout });
  await manager.locator('[aria-label="专注阅读"]').first().waitFor({ state: 'attached', timeout });
  assert.equal(await manager.locator('.t2-msg-user').count(), 1);
  console.log('项目摘录、项目首问与原组队入口通过');

  await button(page.locator('.collab-nav:visible'), '添加成员').click();
  const invite = page.getByRole('dialog', { name: '添加成员', exact: true });
  const picked = invite.getByRole('checkbox', { name: botName, exact: true });
  await picked.click();
  assert.equal(await picked.getAttribute('aria-checked'), 'true');
  await button(invite, '添加 1 位成员').click();
  await invite.waitFor({ state: 'hidden' });
  await page.locator('.collab-nav-row:visible').filter({ has: page.getByText(botName, { exact: true }) }).click();
  const direct = page.getByLabel('给' + botName + '发消息', { exact: true });
  assert.equal(await editorText(direct), '', '保留已有成员草稿，停止验收');
  const question = '只聊天，不调用工具、不分工、不读写文件。用一句话把“本周完成三项需求”改写成周报摘要，若有已保存的标题前缀请沿用。';
  await direct.fill(question);
  await direct.press('Enter');
  const feed = page.locator('.collab-pane-scroll:visible');
  await feed.locator('.t2-msg-user').filter({ hasText: question }).waitFor({ timeout });
  const reply = feed.locator('.conversation-reply:has([aria-label="专注阅读"])').first();
  await reply.waitFor({ timeout });
  await reply.hover();
  await button(reply, '更多回答操作').click();
  await page.getByRole('menuitem', { name: '在聊天空间中继续', exact: true }).click();
  const back = page.getByRole('dialog', { name: '在聊天中继续', exact: true });
  const answer = (await back.getByLabel('摘录', { exact: true }).inputValue()).trim();
  assert.ok(answer, '应能转交成员回答');
  assert.ok(!answer.includes('蓝杉' + botName.split(' · ').at(-1)), '项目回答不应出现私聊记忆');
  await button(back, '放入草稿').click();
  await page.locator('.chat-space-title:visible').filter({ hasText: /^普通聊天$/ }).waitFor();
  const draft = page.getByLabel('聊天消息', { exact: true });
  assert.ok(normalize(await editorText(draft)) === normalize(answer), '普通聊天应仅包含刚才的回答');
  await page.locator('.temporary-chat.is-empty:visible').waitFor();
  console.log('Bot 跨空间选择、单独邀请、直接问答及转为普通聊天草稿通过');
}

export async function checkProjectBotReturn(page, stamp) {
  await openProject(page);
  await button(page, '新建工作空间').click();
  const picker = page.getByRole('dialog', { name: '新建工作空间', exact: true });
  const name = picker.getByLabel('工作空间名称');
  const title = '项目创建验证 · ' + stamp;
  const member = '项目校对 · ' + stamp;
  const selected = picker.getByRole('checkbox', { name: member, exact: true });
  await name.fill(title);
  await picker.getByLabel('搜索 Bot').fill(member);
  assert.equal(await selected.count(), 0, '请使用新的验收编号');
  await button(picker, '新建 Bot').click();
  const editor = page.getByRole('dialog', { name: '新建 Bot', exact: true });
  await editor.getByLabel('名称', { exact: true }).fill(member);
  await editor.getByLabel('职责描述').fill('只根据用户给出的文字校对数字。不要调用工具。');
  await button(editor, '保存').click();
  await selected.waitFor();
  assert.equal(await selected.getAttribute('aria-checked'), 'true');
  assert.equal(await name.inputValue(), title);
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  await button(page, '切换空间，Weave').click();
  await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  return member;
}

async function openProject(page) {
  await button(page, '切换空间，Weave').click();
  await page.locator('.studio-sidebar-space-menu').getByText('项目空间', { exact: true }).click();
  await page.locator('.spatial-folder-open[aria-description=' + JSON.stringify(project) + ']').click();
  await button(page, '新建工作空间').waitFor();
}

async function openChats(page) {
  await button(page, '切换空间，Weave').click();
  await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  await page.locator('.chat-space-owner:visible').waitFor();
}

export async function checkTransferCancellation(page, botName) {
  await openProject(page);
  const input = page.getByLabel('项目新聊天', { exact: true });
  assert.equal(await editorText(input), '', '已有项目原稿，停止验收');
  const draft = '周报草稿，仅用于取消转交检查';
  await input.fill(draft);
  const choose = button(page, '选择项目对话接收人，项目经理');
  await choose.click();
  await page.getByRole('listbox', { name: '选择项目对话接收人' }).getByText(botName, { exact: true }).click();
  const selected = button(page, '选择项目对话接收人，' + botName);
  await selected.waitFor();
  await openChats(page);
  await button(page.getByRole('list', { name: 'Bot', exact: true }), botName).click();
  await page.locator('.chat-space-owner:visible').filter({ hasText: botName }).waitFor();
  await page.locator('.temporary-messages .assistant-response').last().waitFor();
  const gallery = await stageExcerpt(page, botName, '只检查草稿，不发送');
  await gallery.getByText(/原项目草稿已保留/).waitFor();
  await choose.waitFor();
  await button(gallery, '取消转交').click();
  await selected.waitFor();
  assert.equal(await editorText(input), draft);
  await input.fill('');
  await openChats(page);
  console.log('取消转交恢复原问句和原接收人通过');
}

export async function checkRetainedProject(page, botName) {
  await openProject(page);
  const stamp = botName.split(' · ').at(-1);
  const rooms = page.locator('.spatial-board-open');
  await rooms.first().waitFor();
  const room = rooms.filter({ has: page.locator('.gallery-title').filter({ hasText: '周报写作练习 ' + stamp }) });
  // Earlier runs put the run ID only in the member name, verified before sending.
  if (await room.count()) await room.click();
  else await rooms.filter({ has: page.locator('.gallery-title').filter({ hasText: /^周报写作练习。/ }) }).click();
  await page.locator('.collab-nav-row:visible').filter({ has: page.getByText(botName, { exact: true }) }).click();
  const feed = page.locator('.collab-pane-scroll:visible');
  await feed.locator('.t2-msg-user').filter({ hasText: '本周完成三项需求' }).waitFor();
  const input = page.getByLabel('给' + botName + '发消息', { exact: true });
  assert.equal(await editorText(input), '', '保留已有成员草稿，停止验收');
  const replies = feed.locator('.conversation-reply:has([aria-label="专注阅读"])');
  await replies.first().waitFor();
  const count = await replies.count();
  const next = '只用一句话回答，不调用工具、不分工、不读写文件。请把“收集 12 条反馈，其中 2 条待确认”改写为一句周报摘要。';
  await input.fill(next);
  await input.press('Enter');
  await feed.locator('.t2-msg-user').filter({ hasText: next }).last().waitFor({ timeout });
  await replies.nth(count).waitFor({ timeout });
  assert.match(await replies.nth(count).innerText(), /反馈|待确认/);
  await openChats(page);
  console.log('重启后打开原项目，确认旧消息并与已授权的成员续聊通过');
}
