// Visible development Electron, real configured chat model. Requires pnpm run web.
// node scripts/qa/qa-chat-groups.mjs create <fresh numeric ID>
// Repeat with the same ID for discuss, members, interrupt, queue, reopen and inspect in that order.
// Optionally follow with reuse, review, archived and restored for the new group created from an excerpt.
// Then quote, quoteRestore, quoteInspect and quoteQueue check reply references in a separate group.
// Finally pinCreate, pinRestore and pinInspect verify a pinned weekly group across restarts.
// Use draftSave, draftRestore and draftInspect in that order to verify restart recovery.
// queueExit and queueCheck use two existing templates 周报助手 and 周报助手 2 with a fresh ID.
// excerptRestart, historyReference, excerptInspect follow draftInspect with the same stamp.
// discussionStart → discussionContinue → discussionInspect reuse the Bots from members in a separate group.
// greetingStart → greetingInspect use the same two Bots for collective and named replies.
// discussionStop → discussionStopInspect check cancel, resubmit and reopen in another group.
// recoveryStop → recoveryDrafts → recoveryReopen → recoveryExit → recoveryInspect check stop and draft recovery.
// modelRefresh uses a fresh group. usageToggle --personal=<ordinary ID> temporarily disables Studio Metrics.
// usageInspect --personal=<ordinary ID> checks retained calls from ordinary and discussionContinue.
// Add the same --run=<new number> to keep another copy with the same source Bots.
// All conversations and newly created Bots remain available in the development profile.
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';

const [mode, stamp] = process.argv.slice(2);
const recoveryModes = ['recoveryStop', 'recoveryDrafts', 'recoveryReopen', 'recoveryExit', 'recoveryInspect'];
const discussionModes = ['discussionStart', 'discussionContinue', 'discussionInspect', 'discussionStop', 'discussionStopInspect',
  'greetingStart', 'greetingInspect'];
assert.ok(['create', 'discuss', 'members', 'interrupt', 'queue', 'reopen', 'inspect', 'reuse', 'review', 'archived', 'restored', 'quote', 'quoteRestore', 'quoteInspect', 'quoteQueue', 'pinCreate', 'pinRestore', 'pinInspect', 'draftSave', 'draftRestore', 'draftInspect', 'queueExit', 'queueCheck', 'excerptRestart', 'historyReference', 'excerptInspect', ...discussionModes, ...recoveryModes, 'modelRefresh', 'usageToggle', 'usageInspect'].includes(mode));
assert.match(stamp, /^\d{6,14}$/);
const runId = process.argv.find(arg => arg.startsWith('--run='))?.slice(6) ?? stamp;
assert.match(runId, /^\d{6,14}$/);
const reviewTitle = '周报互审 · ' + stamp;
const title = ['excerptRestart', 'historyReference', 'excerptInspect'].includes(mode) ? '周报参考 · ' + stamp
  : mode === 'usageToggle' ? '周报 · 用量核对 ' + runId
  : mode === 'modelRefresh' ? '周报 · 模型刷新 ' + runId
  : recoveryModes.includes(mode) ? '周报 · 讨论恢复 ' + runId
  : mode.startsWith('discussionStop') ? '周报 · 自由提问 ' + runId
  : mode.startsWith('greeting') ? '周报 · 房间问候 ' + runId
  : discussionModes.includes(mode) ? '周报 · 自然讨论 ' + runId
  : ['queueExit', 'queueCheck'].includes(mode) ? '周报点名 · ' + stamp
  : mode.startsWith('draft') ? '周报草稿 · ' + stamp
  : mode.startsWith('pin') ? '周报例会 · ' + stamp
  : mode.startsWith('quote') ? '周报追问 · ' + stamp
  : ['review', 'archived', 'restored'].includes(mode) ? reviewTitle : '周报讨论 · ' + stamp;
const editor = '周报编辑 · ' + stamp;
const reader = '读者代表 · ' + stamp;
const reviewer = '事实核对 · ' + stamp;
const desktop = launchDevDesktop();
const errors = [];
let page;
const timeout = 120000;
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
const sidebar = () => page.locator('.temp-history-container');
const navigation = name => sidebar().getByRole('list', { name, exact: true });
const chatTitle = name => page.locator('.chat-space-title').filter({ hasText: name });
const dialog = name => page.getByRole('dialog', { name, exact: true });
const message = () => page.getByLabel('聊天消息', { exact: true });
const selected = () => page.locator('.group-address');
const feed = () => page.locator('.temporary-messages');
const authors = () => feed().locator('.assistant-turn-name');
const prompts = () => feed().locator('[data-temp-outline-id]');
const records = () => chatRow(title);
const managing = () => button('管理房间成员', page.locator('.room-roster'));
const candidate = (picker, name) => button('添加 ' + name, picker.getByRole('group', { name: '可选 Bot' }));
const replyOrder = picker => picker.getByRole('list', { name: '成员顺序' }).getByRole('listitem');
const memberNames = picker => replyOrder(picker).evaluateAll(rows =>
  rows.map(row => row.getAttribute('aria-label').replace(/，第 \d+ 位$/, '')));
const menu = () => button('选择回复成员', composer());
const membersInRoom = () => page.locator('.room-roster .room-member');
const rosterNames = () => membersInRoom().evaluateAll(rows => rows.map(row => row.dataset.hintHeading));
async function startPlainChat() {
  await button('新聊天', sidebar()).click();
  await page.locator('strong.chat-space-owner').filter({ hasText: /^普通聊天$/ }).waitFor();
}
async function openPrivateHistory(title, botPattern) {
  const contacts = navigation('Bot').locator('.temp-history-row').filter({ hasText: botPattern });
  for (const contact of await contacts.all()) {
    await contact.click({ button: 'right' });
    const history = page.getByRole('menuitem', { name: '历史对话', exact: true });
    if (await history.isEnabled()) {
      await history.press('ArrowRight');
      await page.getByRole('menu', { name: /的历史对话$/ }).waitFor();
      if (await relatedRow(title).count()) {
        await relatedRow(title).click();
        await chatTitle(title).waitFor();
        return;
      }
      await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Escape');
  }
  throw new Error('Bot 历史对话中未找到 ' + title);
}

async function checkRoster(count) {
  await managing().waitFor();
  await membersInRoom().nth(count - 1).waitFor();
  await membersInRoom().nth(count).waitFor({ state: 'detached' });
  assert.equal(await membersInRoom().count(), count);
}

async function checkUnaddressed() {
  await menu().waitFor();
  await composer().locator('.group-addresses').waitFor({ state: 'hidden' });
}

async function addressAll() {
  await menu().click();
  await page.getByRole('menuitemcheckbox', { name: '所有人', exact: true }).click();
  await selected().first().waitFor();
  assert.deepEqual(await selected().locator('span[data-hint-text]').allTextContents(),
    await rosterNames());
}

const screenshot = async name => {
  if (process.argv.includes('--screens') || name.endsWith('-error')) {
    await page.screenshot({ path: '.qa/chat-groups-live/' + name + '.png', scale: 'css' });
  }
};

async function add(picker, name, description) {
  const search = picker.getByLabel('搜索 Bot');
  await search.fill(name);
  const available = candidate(picker, name);
  const remove = button('移除 ' + name, picker);
  if (await available.count()) {
    await available.click();
  } else if (!await remove.count()) {
    await button('新建 Bot', picker).click();
    const form = dialog('新建 Bot');
    await form.getByLabel('名称', { exact: true }).fill(name);
    await form.getByLabel('职责描述').fill(description);
    await button('创建并选中', form).click();
    await form.waitFor({ state: 'hidden' });
  }
  await remove.waitFor();
  assert.equal(await available.count(), 0);
  await search.fill('');
}

async function create() {
  assert.equal(await records().count(), 0, '请使用新的验收编号');
  await button('新建房间', sidebar()).click();
  const picker = dialog('新建房间');
  await picker.getByLabel('房间名称').fill(title);
  await add(picker, editor, '把用户提供的进展改写为一句简明周报，不编造数据。');
  assert.ok(await button('创建房间', picker).isDisabled());
  await add(picker, reader, '站在读者的角度审读上一位的文案，指出最需要澄清的一点。');
  await screenshot('new-group');
  await button('创建房间', picker).click();
  await picker.waitFor({ state: 'hidden' });
  await managing().waitFor();
  await menu().waitFor();
  await chatTitle(title).waitFor();
  assert.equal(await button('聊天记忆').count(), 0);
  assert.equal(await prompts().count(), 0);
  await screenshot('empty');
  console.log('创建两位 Bot 和房间通过');
}

async function open() {
  await records().click();
  await chatTitle(title).waitFor();
  await managing().waitFor();
  await menu().waitFor();
  await message().waitFor();
}

async function waitForReplies(expected, count) {
  await authors().nth(count + expected.length - 1).waitFor({ timeout });
  await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  assert.deepEqual((await authors().allTextContents()).slice(count), expected);
  const answers = feed().locator('.assistant-turn');
  for (let index = count; index < count + expected.length; index++) {
    const answer = answers.nth(index).locator('.assistant-response:not(.is-narration)').last();
    await answer.waitFor({ timeout: 10000 });
    assert.ok((await answer.innerText()).trim());
  }
  assert.equal(await feed().locator('.assistant-turn.has-error').count(), 0);
}

async function ask(text, expected) {
  const count = await authors().count();
  const turns = await prompts().count();
  await message().fill(text);
  await button('发送消息').click();
  await prompts().nth(turns).waitFor();
  await waitForReplies(expected, count);
  assert.equal(await prompts().count(), turns + 1);
  assert.equal(await selected().count(), 0);
  console.log('已核对第', turns + 1, '个问题，发言顺序', expected);
}

async function discuss() {
  assert.equal(await prompts().count(), 0);
  await page.locator('.temporary-composer input[type=file]').setInputFiles({
    name: '本周素材.txt', mimeType: 'text/plain', buffer: Buffer.from('本周收集了 12 条建议，其中 2 条还需要确认，下周逐一回访。'),
  });
  await page.locator('.temporary-attachments').getByText('本周素材').waitFor();
  await addressAll();
  await ask('请第一位根据附件写一句周报，第二位引用上一位回答中的一小段，给一句具体建议。每人不超过 80 字。', [editor, reader]);
  assert.match(await feed().locator('.assistant-turn').first().innerText(), /12|十二/);
  await screenshot('discussion');
  await message().press('@');
  const option = page.getByRole('option').filter({ hasText: reader });
  await option.click();
  await button('取消点名 ' + reader).waitFor();
  await ask('请只用一句话回答，前面还需确认多少条建议？', [reader]);
  assert.match(await feed().locator('.assistant-turn').last().innerText(), /2|两|二/);
  await menu().click();
  await page.getByRole('menuitemcheckbox', { name: editor, exact: true }).click();
  await page.keyboard.press('Escape');
  await button('取消点名 ' + editor).waitFor();
  await message().fill('保留这个房间的草稿');
  await startPlainChat();
  assert.equal(await menu().count(), 0);
  await open();
  assert.equal(await message().innerText(), '保留这个房间的草稿');
  await button('取消点名 ' + editor).waitFor();
  await ask('请根据刚才读者的建议，重新写一句周报。', [editor]);
  console.log('附件、多人依次回答、键入 @、菜单点名和草稿隔离通过');
}

async function members() {
  await managing().click();
  const picker = dialog('管理房间成员');
  await add(picker, reviewer, '根据素材检查事实，保留数字，简短指出错误或确认无误。');
  await button('保存更改', picker).click();
  await picker.waitFor({ state: 'hidden' });
  await checkRoster(3);
  await menu().click();
  for (const name of [reviewer, editor]) {
    await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
  }
  await page.keyboard.press('Escape');
  assert.equal(await selected().count(), 2);
  await ask('请第一位核对原始数字，第二位根据核对结果定稿，每人一句话。', [reviewer, editor]);
  await managing().click();
  await button('移除 ' + reader, picker).click();
  await candidate(picker, reader).waitFor();
  assert.deepEqual(await memberNames(picker), [editor, reviewer]);
  await button('保存更改', picker).click();
  await picker.waitFor({ state: 'hidden' });
  await checkRoster(2);
  assert.ok((await authors().allTextContents()).includes(reader));
  await screenshot('members-updated');
  console.log('邀请第三位、按点名顺序发言、移除后历史署名保留通过');
}

async function interrupt() {
  const text = '请以“周报练习”开头列出五条写作建议，每条给出一个例子。';
  await addressAll();
  await message().fill(text);
  await button('发送消息').click();
  await button('停止回复').waitFor();
  await button('更多消息操作', prompts().last()).waitFor({ state: 'attached' });
  await button('停止回复').click();
  await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  await button('编辑后重试').waitFor();
  assert.equal(await page.locator('.temporary-composer-dock .chat-space-notice').count(), 0);
  await screenshot('interrupted');
  await button('编辑后重试').click();
  assert.equal(await message().innerText(), text);
  await button('取消点名 ' + editor).click();
  await button('取消点名 ' + reviewer).waitFor();
  await ask('请只用一句话复述最早素材里的两个数字。', [reviewer]);
  const reply = await feed().locator('.assistant-turn').last().innerText();
  assert.doesNotMatch(reply, /周报练习/);
  assert.match(reply, /12|十二/);
  await button('聊天选项').click();
  await page.getByRole('menuitem', { name: '归档', exact: true }).click();
  await page.locator('.temp-archived-section button').first().click();
  await page.locator('.temp-archived-section .temp-history-row').filter({ hasText: title }).click();
  await button('恢复聊天').click();
  await menu().waitFor();
  console.log('停止、继续点名、归档和恢复通过');
}

async function queue() {
  const count = await authors().count();
  const turns = await prompts().count();
  await addressAll();
  await message().fill('请依次给周报写两个备选标题。每人各给两个短标题，不添加其他信息。');
  await button('发送消息').click();
  await button('停止回复').waitFor();
  await message().fill('@' + reviewer + '，请核实刚才的标题，用一句话说有没有新增数字。');
  await button('取消点名 ' + reviewer).waitFor();
  await button('排队发送').click();
  await button('取消排队').waitFor();
  await startPlainChat();
  assert.equal(await message().innerText().then(value => value.trim()), '');
  await open();
  await waitForReplies([editor, reviewer, reviewer], count);
  assert.equal(await prompts().count(), turns + 2);
  assert.equal(await feed().locator('.group-to').last().innerText(), '@' + reviewer);
  assert.equal(await selected().count(), 0);
  await screenshot('queued');
  console.log('切换聊天后仍按指定成员顺序排队发送通过');
}

async function option(name) {
  await button('聊天选项').click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function reuse() {
  const picker = dialog('新建房间');
  const roster = replyOrder(picker);
  const order = () => memberNames(picker);
  assert.equal(await page.locator('.temp-history-row').filter({ hasText: reviewTitle }).count(), 0);
  await rowAction(button(editor, navigation('Bot')), '新对话');
  await button(editor + '的对话').waitFor();
  await message().fill('仅用于核对私聊草稿，不要转发');
  await rowAction(button(editor, navigation('Bot')), '与此 Bot 新建房间');
  await button('移除 ' + editor, picker).waitFor();
  assert.deepEqual(await order(), [editor]);
  assert.ok(await button('创建房间', picker).isDisabled());
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.match(await message().innerText(), /仅用于核对/);
  await message().fill('');
  await open();
  await rowAction(records(), '用这些成员新建房间');
  await button('移除 ' + reviewer, picker).waitFor();
  assert.deepEqual(await order(), [editor, reviewer]);
  assert.ok(await button('创建房间', picker).isEnabled());
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  console.log('单聊邀请、用原班成员开新房间和取消后保留原稿通过');

  const source = feed().locator('.assistant-turn').last();
  await source.hover();
  await button('更多回答操作', source).click();
  await page.getByRole('menuitem', { name: '引用到新聊天' }).click();
  const excerpt = dialog('引用到新聊天');
  const input = excerpt.getByLabel('引用的内容');
  const original = (await input.inputValue()).trim();
  assert.ok(original && !original.includes('仅用于核对'));
  const text = original + '\n\n请两位各用一句话，提出一个需要澄清的问题。';
  await input.fill(text);
  await excerpt.getByRole('button', { name: /^聊天对象，/ }).click();
  await page.getByRole('listbox', { name: '聊天对象' }).getByRole('option', { name: '新建房间' }).click();
  await button('选择房间成员', excerpt).click();
  await picker.waitFor();
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), text);
  await button('选择房间成员', excerpt).click();
  await picker.getByLabel('房间名称').fill(reviewTitle);
  await roster.first().dragTo(roster.last());
  assert.deepEqual(await order(), [reviewer, editor]);
  await roster.first().press('ArrowDown');
  assert.deepEqual(await order(), [editor, reviewer]);
  await roster.last().press('ArrowUp');
  assert.deepEqual(await order(), [reviewer, editor]);
  await screenshot('roster');
  await button('创建房间', picker).click();
  await picker.waitFor({ state: 'hidden' });
  await excerpt.waitFor({ state: 'hidden' });
  await chatTitle(reviewTitle).waitFor();
  assert.equal((await message().innerText()).trim(), text);
  assert.equal(await prompts().count(), 0);
  assert.equal(await authors().count(), 0);
  assert.equal(await page.locator('.temporary-attachments').count(), 0);
  await screenshot('new-topic');
  await addressAll();
  await button('发送消息').click();
  await waitForReplies([reviewer, editor], 0);
  assert.equal(await prompts().count(), 1);
  console.log('摘录后退、拖放及键盘排序、新房间仅有摘录草稿，手动发送后按顺序回答通过');
}

async function review() {
  await authors().nth(1).waitFor();
  assert.deepEqual((await authors().allTextContents()).slice(0, 2), [reviewer, editor]);
  await message().fill('＠' + reader + '，只请你回复');
  await message().press('Enter');
  await button('重新点名').waitFor();
  assert.ok(await button('发送消息').isDisabled());
  await button('重新点名').click();
  await page.getByRole('option').filter({ hasText: editor }).click();
  await button('取消点名 ' + editor).click();
  assert.equal((await message().innerText()).trim(), '只请你回复');
  assert.ok(await button('发送消息').isDisabled());
  await button('清除点名').click();
  await message().fill('@media 这个单词怎么用？');
  await button('作为正文保留').click();
  assert.ok(await button('发送消息').isEnabled());
  await message().fill('＠' + editor + '，请只说需要确认的范围。');
  await button('取消点名 ' + editor).click();
  await message().fill('');
  await menu().click();
  for (const name of [editor, reviewer]) {
    await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
  }
  assert.deepEqual(await selected().locator('span[data-hint-text]').allTextContents(), [editor, reviewer]);
  await screenshot('ordered-picks');
  await page.keyboard.press('Escape');
  await ask('请第一位写一条不假定回访范围的周报，第二位核对有没有引入材料中没有的事实，各一句话。', [editor, reviewer]);
  await option('归档');
  await page.locator('.temp-archived-section button').first().click();
  await page.locator('.temp-archived-section .temp-history-row').filter({ hasText: title }).click();
  await button('恢复聊天').waitFor();
  await feed().locator('.assistant-turn').last().waitFor();
  await page.locator('.temporary-scroll').hover();
  await page.mouse.wheel(0, -440);
  await screenshot('archive-open');
  console.log('全角点名、无效对象拦截、保留原文及一次多选反序回答、归档打开通过');
}

async function archived() {
  await button('恢复聊天').waitFor();
  await authors().nth(3).waitFor();
  assert.equal(await message().count(), 0);
  assert.equal(await prompts().count(), 2);
  await button('恢复聊天').click();
  await message().waitFor();
  await managing().waitFor();
  assert.equal(await prompts().count(), 2);
  console.log('归档房间重启恢复到原记录，通过恢复聊天重新可写');
}

const composer = () => page.locator('.temporary-composer');
const excerptPreview = () => composer().locator('.chat-group-quote');
const answers = () => feed().locator('.assistant-turn');

async function replyTo(row) {
  await row.hover();
  await button('引用回复', row).click();
  await excerptPreview().waitFor();
}

async function openOrCreateFrom(sourceTitle) {
  if (await records().count()) await open();
  else {
    await chatRow(sourceTitle).click();
    await managing().waitFor();
    await rowAction(chatRow(sourceTitle), '用这些成员新建房间');
    const picker = dialog('新建房间');
    await picker.getByLabel('房间名称').fill(title);
    await button('创建房间', picker).click();
    await picker.waitFor({ state: 'hidden' });
    await chatTitle(title).waitFor();
    await message().waitFor();
  }
}

async function quote() {
  await openOrCreateFrom(reviewTitle);
  if (!await prompts().count()) {
    await addressAll();
    await ask('收到读者建议18条，其中7条涉及导出，另有4条希望增加模板。请第一位先核对数字关系，第二位写一句简短的周报。每人只说一句，不要假设各类是否重叠。', [reviewer, editor]);
  }
  await answers().nth(1).waitFor();
  if (await prompts().count() === 1) {
    const draft = '请核对引用的这句话，有没有假定两类建议互不重叠？一句话回答。';
    await message().fill(draft);
    await replyTo(answers().nth(1));
    await button('取消点名 ' + editor).waitFor();
    assert.equal(await message().innerText(), draft);
    await message().press('Escape');
    await excerptPreview().waitFor({ state: 'hidden' });
    assert.equal(await selected().count(), 0);
    assert.equal(await message().innerText(), draft);
    await replyTo(answers().nth(1));
    await button('请' + reviewer + '回复下一条').first().click();
    await button('取消点名 ' + reviewer).waitFor();
    await startPlainChat();
    assert.equal(await excerptPreview().count(), 0);
    await open();
    assert.equal(await message().innerText(), draft);
    await button('取消点名 ' + reviewer).waitFor();
    assert.ok((await excerptPreview().innerText()).includes(editor));
    await button('查看原文', excerptPreview()).click();
    await answers().nth(1).locator('.guide-highlight').waitFor();
    await screenshot('quoted-draft');
    await ask(draft, [reviewer]);
    assert.ok((await prompts().last().locator('.chat-group-quote').innerText()).includes(editor));
    assert.equal(await excerptPreview().count(), 0);
    console.log('自动点名、切换回复成员、取消保留输入、切换聊天和引用原文定位通过');
  }

  if (await prompts().count() === 2) {
    const first = prompts().first();
    const original = first.locator('.user-text');
    await original.scrollIntoViewIfNeeded();
    const box = await original.boundingBox();
    await page.mouse.move(box.x + 1, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 148, box.y + 12, { steps: 12 });
    await page.mouse.up();
    await button('引用回复', first).click();
    const text = await excerptPreview().locator('.chat-group-quote-text').innerText();
    assert.ok(text.length > 3 && text.length < 25 && (await original.innerText()).includes(text), text);
    assert.equal(await selected().count(), 0);
    await screenshot('selected-passage');
    await addressAll();
    await ask('只看引用的片段，读者建议一共多少条？各用一句话回答。', [reviewer, editor]);
    assert.equal(await prompts().last().locator('.chat-group-quote-text').innerText(), text);
    console.log('选区引用自己的原话，保持全员回复通过');
  }
  assert.equal(await prompts().count(), 3);
  await screenshot('quote-history');
}

async function quoteRestore() {
  await answers().nth(4).waitFor();
  const linked = prompts().nth(1);
  assert.ok((await linked.locator('.chat-group-quote').innerText()).includes(editor));
  await button('查看原文', linked).click();
  await answers().nth(1).locator('.guide-highlight').waitFor();
  await button('查看原文', prompts().nth(2)).click();
  await prompts().first().locator('.guide-highlight').waitFor();
  await replyTo(answers().nth(2));
  await button('取消点名 ' + reviewer).waitFor();
  const text = await excerptPreview().locator('.chat-group-quote-text').innerText();
  await message().fill('把这段引用逐点展开解释，每点附上多个详细例子。');
  await button('发送消息').click();
  await button('停止回复').waitFor();
  await button('引用回复', prompts().last()).waitFor({ state: 'attached' });
  await button('停止回复').click();
  await composer().and(page.locator('.is-working')).waitFor({ state: 'hidden', timeout });
  await button('编辑后重试').waitFor();
  await screenshot('quote-stop');
  await button('编辑后重试').click();
  assert.equal(await excerptPreview().locator('.chat-group-quote-text').innerText(), text);
  await button('取消点名 ' + reviewer).waitFor();
  await message().fill('把引用里的意见浓缩成一句可执行的建议。');
  const before = await authors().count();
  await button('发送消息').click();
  await authors().nth(before).waitFor({ timeout });
  await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  assert.equal(await authors().last().innerText(), reviewer);
  await answers().last().locator('.assistant-response:not(.is-narration)').last().waitFor();
  assert.equal(await prompts().last().locator('.chat-group-quote-text').innerText(), text);
  await screenshot('quote-retry');
  console.log('重启后两条引用定位原文，主动停止、编辑重试和继续回答通过');
}

async function quoteInspect() {
  await prompts().nth(4).waitFor();
  const last = prompts().nth(4);
  assert.ok((await last.locator('.chat-group-quote').innerText()).includes(reviewer));
  await button('查看原文', last).click();
  await answers().nth(2).locator('.guide-highlight').waitFor();
  assert.ok(await message().isEditable());
  assert.equal(await excerptPreview().count(), 0);
  await message().fill('留在这里的草稿');
  await replyTo(answers().nth(1));
  if (process.argv.includes('--hot-refresh')) {
    // Let Vite refresh an action component through its normal file watcher.
    const { utimes } = await import('node:fs/promises');
    const refresh = page.waitForEvent('console', entry => entry.text().includes('hot updated') &&
      entry.text().includes('ChatMessageTools.tsx'));
    const now = new Date();
    await utimes(new URL('../../web/src/features/temporary-chat/ChatMessageTools.tsx', import.meta.url), now, now);
    await refresh;
    await button('引用回复', answers().first()).waitFor({ state: 'attached' });
    console.log('聊天工具栏热更新通过');
  }
  await button('取消引用', excerptPreview()).click();
  assert.equal(await message().innerText(), '留在这里的草稿');
  await message().fill('');
  if (await prompts().count() === 7) {
    assert.ok((await prompts().last().locator('.chat-group-quote').innerText()).includes(editor));
    await button('查看原文', prompts().last()).click();
    await answers().nth(1).locator('.guide-highlight').waitFor();
    await page.locator('.temporary-scroll').hover();
    await page.mouse.wheel(0, 5000);
  }
  console.log('重开后引用与原作者仍在，取消引用保留正文通过');
}

async function quoteQueue() {
  await prompts().nth(4).waitFor();
  const count = await authors().count();
  const turns = await prompts().count();
  assert.equal(turns, 5);
  await addressAll();
  await message().fill('请按顺序分别给出两种不同的周报标题，每个标题说明选择理由。');
  await button('发送消息').click();
  await button('停止回复').waitFor();
  await replyTo(answers().nth(1));
  await button('取消点名 ' + editor).waitFor();
  await message().fill('请只根据引用的那一句，用一句话写出周报定稿，保留原始数字。');
  await button('排队发送').click();
  await button('取消排队').waitFor();
  await startPlainChat();
  assert.equal(await excerptPreview().count(), 0);
  await open();
  await authors().nth(count + 2).waitFor({ timeout });
  await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  assert.deepEqual((await authors().allTextContents()).slice(count), [reviewer, editor, editor]);
  assert.equal(await prompts().count(), turns + 2);
  assert.ok((await prompts().last().locator('.chat-group-quote').innerText()).includes(editor));
  assert.equal(await selected().count(), 0);
  assert.equal(await excerptPreview().count(), 0);
  assert.match(await answers().last().innerText(), /18|十八/);
  await screenshot('quote-queued');
  console.log('排队引用在两人答完后单独请原作者回答，跨聊天保留通过');
}

async function restored() {
  await authors().nth(3).waitFor();
  assert.equal(await prompts().count(), 2);
  assert.deepEqual(await authors().allTextContents(), [reviewer, editor, editor, reviewer]);
  await checkRoster(2);
  assert.ok(await message().isEditable());
  assert.equal((await message().innerText()).trim(), '');
  await screenshot('restored-review');
  console.log('恢复后重启，四次发言顺序和输入框通过');
}

async function inspect() {
  await records().waitFor();
  const count = await prompts().count();
  const face = async target => {
    const avatar = target.locator('.porcelain-avatar, img').first();
    return (await avatar.getAttribute('src')) || [
      await avatar.getAttribute('data-shape'), await avatar.getAttribute('data-color'),
    ].join('/');
  };
  const speakers = await Promise.all([editor, reviewer].map(name => face(button('请' + name + '回复下一条').last())));
  await managing().click();
  const picker = dialog('管理房间成员');
  const order = replyOrder(picker);
  const faces = () => Promise.all([editor, reviewer].map(name => face(order.filter({ has: button('移除 ' + name) }))));
  assert.deepEqual(await faces(), speakers);
  await order.first().press('ArrowDown');
  assert.deepEqual(await memberNames(picker), [reviewer, editor]);
  assert.deepEqual(await faces(), speakers);
  await order.last().press('ArrowUp');
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  await message().press('@');
  const list = page.getByRole('listbox', { name: '房间成员' });
  await list.getByRole('option').nth(1).waitFor();
  assert.equal(await list.getByRole('option').count(), 3);
  await list.getByRole('option').filter({ hasText: '所有人' }).waitFor();
  await message().press('ArrowDown');
  await message().press('Enter');
  await button('取消点名 ' + reviewer).click();
  await menu().click();
  await page.getByRole('menuitemcheckbox', { name: editor, exact: true }).waitFor();
  await screenshot('reply-menu');
  await page.keyboard.press('Escape');
  const action = async name => {
    await button('聊天选项').click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await action('重命名');
  const name = page.getByLabel('聊天名称', { exact: true });
  assert.equal(await name.inputValue(), title);
  await name.press('Escape');
  await action('删除聊天');
  const warning = page.getByText('房间里的消息、草稿和附件会永久删除，成员和私聊将保留。', { exact: true });
  await warning.waitFor();
  await page.keyboard.press('Escape');
  await warning.waitFor({ state: 'hidden' });
  await action('在项目中继续');
  const transfer = dialog('带到项目');
  const preview = await transfer.getByLabel('摘录', { exact: true }).inputValue();
  assert.ok(preview.trim());
  assert.doesNotMatch(preview, /群成员 .* 的回答|【本次回答者】/);
  await page.keyboard.press('Escape');
  await transfer.waitFor({ state: 'hidden' });
  assert.equal(await prompts().count(), count);
  console.log('按成员找房间、键盘点名、改名与删除取消、项目摘录预览通过');
}

const recent = () => sidebar().getByRole('list', { name: /^(?:房间|普通聊天)$/ }).locator('.temp-history-row');
const chatRow = name => recent().filter({ has: page.getByText(name, { exact: true }) });
const relatedRow = name => page.getByRole('menuitemcheckbox').filter({ has: page.getByText(name, { exact: true }) });
const discussion = '周报讨论 · ' + stamp;
const followup = '周报追问 · ' + stamp;

async function rowAction(row, name) {
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function firstPin(name) {
  await recent().first().filter({ hasText: name }).locator('.chat-space-pin').waitFor();
  assert.equal(await chatRow(name).getAttribute('draggable'), 'false');
}

async function pinCreate() {
  const draft = '这条未发送的草稿只留在追问房间';
  const fresh = !await records().count();
  if (fresh) {
    await chatRow(followup).click();
    await prompts().first().waitFor();
    assert.equal((await message().innerText()).trim(), '');
    await message().fill(draft);
    const picker = dialog('新建房间');
    await rowAction(chatRow(discussion), '用这些成员新建房间');
    await button('移除 ' + reviewer, picker).waitFor();
    assert.deepEqual(await memberNames(picker), [editor, reviewer]);
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    assert.equal(await message().innerText(), draft);
    await rowAction(chatRow(discussion), '用这些成员新建房间');
    await picker.getByLabel('房间名称').fill(title);
    await button('创建房间', picker).click();
    await picker.waitFor({ state: 'hidden' });
    await chatTitle(title).waitFor();
    await message().waitFor();
    assert.equal((await message().innerText()).trim(), '');
    assert.equal(await prompts().count(), 0);
  } else await open();
  if (!await records().getAttribute('data-pinned')) await option('置顶聊天');
  await firstPin(title);
  if (!await prompts().count()) {
    await addressAll();
    await ask('本周处理 9 条建议，已确认 6 条，余下 3 条待跟进。请先写一句周报，再核对数据。每人限一句。', [editor, reviewer]);
  }
  await firstPin(title);
  await option('相同成员的房间');
  await relatedRow(reviewTitle).waitFor();
  assert.equal(await relatedRow(title).getAttribute('aria-checked'), 'true');
  assert.equal(await relatedRow(discussion).getAttribute('aria-checked'), 'false');
  await screenshot('pin-header');
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('menuitem', { name: '相同成员的房间', exact: true }).click();
  await relatedRow(followup).click();
  await prompts().nth(6).waitFor();
  if (fresh) assert.equal(await message().innerText(), draft);
  if ((await message().innerText()).trim() === draft) await message().fill('');
  await open();
  await authors().nth(1).waitFor();
  console.log('侧栏复用其他房间的成员顺序、草稿隔离、置顶后真实房间、同成员反序查找与切换通过');
}

async function pinRestore() {
  await firstPin(title);
  await open();
  await authors().nth(1).waitFor();
  await rowAction(chatRow(title), '取消置顶');
  await chatRow(title).locator('.chat-space-pin').waitFor({ state: 'detached' });
  await option('置顶聊天');
  await firstPin(title);
  await option('归档');
  await chatRow(title).waitFor({ state: 'detached' });
  await chatRow(discussion).click();
  await managing().waitFor();
  await option('相同成员的房间');
  await relatedRow('已归档 · ' + title).click();
  await button('恢复聊天').waitFor();
  assert.equal(await message().count(), 0);
  await button('恢复聊天').click();
  await message().waitFor();
  await firstPin(title);
  console.log('重启后置顶、取消、重新置顶、归档只读、恢复通过');
}

async function renameGroup(name) {
  await option('重命名');
  const input = page.getByLabel('聊天名称', { exact: true });
  await input.fill(name);
  await input.press('Enter');
  await page.locator('.chat-space-header').filter({ hasText: name }).waitFor();
}

async function pinInspect() {
  const sameTitle = process.argv.includes('--same-title');
  if (sameTitle) {
    await recent().first().locator('.chat-space-pin').waitFor();
    if ((await recent().first().locator('.session-title').innerText()) === reviewTitle) {
      await recent().first().click();
      await authors().nth(1).waitFor();
      assert.equal(await prompts().count(), 1);
      await renameGroup(title);
    }
  }
  await firstPin(title);
  // Optionally include existing quick and ordinary fixtures from qa-chat-space.
  const personal = process.argv.find(arg => arg.startsWith('--personal='))?.slice('--personal='.length);
  if (personal) {
    assert.match(personal, /^\d{6,14}$/);
    const ordinary = '普通聊天 · 停止后继续 ' + personal;
    const weekly = '第一次写周报 · 读者回访 ' + personal;
    const favorites = navigation('Bot');
    const original = await favorites.innerText();
    await chatRow(ordinary).click();
    await chatTitle(ordinary).waitFor();
    await option('置顶聊天');
    const firstOrdinary = navigation('普通聊天').locator('.temp-history-row').first();
    await firstOrdinary.filter({ hasText: ordinary }).locator('.chat-space-pin').waitFor();
    await openPrivateHistory(weekly, /^周报助手/);
    await option('置顶聊天');
    await option('取消置顶');
    assert.equal(await firstOrdinary.getAttribute('data-pinned'), 'true');
    await rowAction(chatRow(ordinary), '取消置顶');
    await firstPin(title);
    assert.equal(await favorites.innerText(), original);
    console.log('普通聊天和单 Bot 置顶、分组独立排序、Bot 列表保持独立通过');
  }
  await open();
  await authors().nth(1).waitFor();
  assert.deepEqual(await authors().allTextContents(), [editor, reviewer]);
  assert.equal(await prompts().count(), 1);
  const draft = '取消菜单时保留这段文字';
  assert.equal((await message().innerText()).trim(), '');
  await message().fill(draft);
  await option('相同成员的房间');
  await relatedRow(title).waitFor();
  await page.keyboard.press('Escape');
  await relatedRow(title).waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await message().press('Escape');
  await button('聊天选项').click();
  await page.getByRole('menuitem', { name: '管理房间成员' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await message().innerText(), draft);
  await message().fill('');
  console.log('连续 Esc 关闭菜单，聊天空间、当前房间及草稿保持原状');
  if (sameTitle) {
    await renameGroup(reviewTitle);
    try {
      await option('相同成员的房间');
      const pairs = page.getByRole('menuitemcheckbox').filter({ hasText: reviewTitle });
      await pairs.nth(1).waitFor();
      const dates = await pairs.locator('.action-menu-desc').allTextContents();
      assert.equal(new Set(dates).size, 2);
      assert.ok(dates.every(date => date.startsWith('创建于 ')));
      await screenshot('pin-duplicates');
      await pairs.and(page.getByRole('menuitemcheckbox', { checked: false })).click();
      await prompts().nth(1).waitFor();
      assert.equal(await prompts().count(), 2);
    } finally {
      if (await page.getByRole('menu').isVisible()) await page.keyboard.press('Escape');
      await recent().first().filter({ hasText: reviewTitle }).click();
      await page.locator('.chat-space-header').filter({ hasText: reviewTitle }).waitFor();
      await renameGroup(title);
      await firstPin(title);
      await authors().nth(1).waitFor();
      assert.equal(await prompts().count(), 1);
    }
    console.log('同名房间可按创建时间区分、选择后定位正确，已恢复原名');
  }
  await screenshot('pin-restored');
  console.log('再次启动后置顶顺序、房间消息和作者均保留');
}

const queuedText = '下周增加回访计划，请用一句话补充。';

async function queueExit() {
  assert.equal(await records().count(), 0, '请使用新的验收编号');
  await button('新建房间', sidebar()).click();
  const picker = dialog('新建房间');
  await picker.getByLabel('房间名称').fill(title);
  for (const name of ['周报助手', '周报助手 2']) {
    await candidate(picker, name).click();
  }
  await button('创建房间', picker).click();
  await picker.waitFor({ state: 'hidden' });
  await managing().waitFor();
  await message().click();
  await page.keyboard.insertText('@周报助手');
  await page.keyboard.type(' ');
  assert.equal(await selected().count(), 0);
  await page.keyboard.type('2 ');
  await button('取消点名 周报助手 2').waitFor();
  await page.keyboard.insertText('本周访谈了四位读者，有两位提出改进建议，请用三段整理成给主管的周报。');
  assert.equal(await selected().count(), 1);
  await button('发送消息').click();
  await prompts().first().waitFor();
  await button('停止回复').waitFor();
  await message().fill(queuedText);
  await button('排队发送').click();
  await button('取消排队').waitFor();
  await screenshot('before-queue-exit');
  console.log('相同前缀逐字点名第二位，排队后退出。');
}

async function queueCheck() {
  await open();
  await page.getByText('上次排队的消息已恢复到草稿，请确认后发送。').waitFor();
  assert.equal(await message().innerText(), queuedText);
  assert.equal(await prompts().count(), 1);
  assert.match(await prompts().first().innerText(), /周报助手 2/);
  assert.equal(await button('取消排队').count(), 0);
  assert.equal(await button('停止回复').count(), 0);
  await screenshot('queue-check');
  console.log('已排队的消息重启后只恢复为草稿，等待手动发送。');
}

const draftText = '请结合原话和附件核对还剩几条，简短回答。';
const ordinaryText = '下周整理读者建议 · ' + stamp;

async function draftSave() {
  await openOrCreateFrom('周报复盘 · ' + stamp);
  if (!await prompts().count()) {
    await addressAll();
    await ask('我们收到 24 条建议。请编辑在一句话里写出「已采纳 16 条」，只加粗数字 16。', [editor, reviewer]);
  }
  assert.equal(await prompts().count(), 1);
  await replyTo(answers().first());
  await button('请' + reviewer + '回复下一条').last().click();
  await button('取消点名 ' + reviewer).waitFor();
  await page.locator('.temporary-composer input[type=file]').setInputFiles({
    name: '复盘素材.txt', mimeType: 'text/plain', buffer: Buffer.from('已采纳 16 条，其余待评估。'),
  });
  await page.locator('.temporary-attachments').getByText('复盘素材').waitFor();
  await message().fill(draftText);
  await startPlainChat();
  if (!await chatRow(ordinaryText).count()) await message().fill(ordinaryText);
  await open();
  assert.equal(await message().innerText(), draftText);
  await screenshot('draft-save');
  console.log('房间的点名、引用、正文和附件已填好，另有普通聊天草稿。');
}

async function draftRestore() {
  await chatRow(ordinaryText).click();
  await page.locator('strong.chat-space-owner').filter({ hasText: /^普通聊天$/ }).waitFor();
  assert.equal(await message().innerText(), ordinaryText);
  await message().fill('');
  await open();
  await button('取消点名 ' + reviewer).waitFor();
  assert.equal(await prompts().count(), 1);
  assert.equal(await selected().count(), 1);
  assert.equal(await message().innerText(), draftText);
  assert.equal(await excerptPreview().locator('.chat-group-quote-name').innerText(), editor);
  await page.locator('.temporary-attachments').getByText('复盘素材').waitFor();
  await screenshot('draft-restored');
  await button('发送消息').click();
  await waitForReplies([reviewer], 2);
  assert.match(await answers().last().innerText(), /8|八/);
  console.log('恢复普通聊天和房间草稿，保留点名、附件与引用，手动发送后收到核对员回答。');
}

async function draftInspect() {
  await open();
  await authors().nth(2).waitFor();
  assert.equal(await prompts().count(), 2);
  assert.equal(await selected().count(), 0);
  assert.equal(await excerptPreview().count(), 0);
  assert.equal(await page.locator('.temporary-attachments').count(), 0);
  assert.equal((await message().innerText()).trim(), '');
  assert.ok(await button('发送消息').isDisabled());
  assert.equal(await chatRow(ordinaryText).count(), 0);
  await button('查看原文', prompts().last()).click();
  await answers().first().locator('.guide-highlight').waitFor();
  const visiblePhrase = '已采纳 16 条';
  if ((await answers().first().innerText()).includes(visiblePhrase)) {
    assert.ok((await prompts().last().locator('.chat-group-quote-text').innerText()).includes(visiblePhrase));
  }
  console.log('再次重启后，已清空和已发送的草稿都没有重现，引用仍能回到原文。');
}

// Reuse the real weekly group created by draftSave/Restore. Do not send any
// of the working drafts: these cases verify the boundary before submission.
async function excerptRestart() {
  const seed = '周报草稿 · ' + stamp;
  if (!await records().count()) {
    await chatRow(seed).click();
    const original = feed().locator('.assistant-turn').first();
    await original.hover();
    await button('更多回答操作', original).click();
    await page.getByRole('menuitem', { name: '引用到新聊天' }).click();
    const excerpt = dialog('引用到新聊天');
    const text = await excerpt.getByLabel('引用的内容').inputValue();
    assert.match(text, /16/);
    await excerpt.getByRole('button', { name: /^聊天对象，/ }).click();
    await page.getByRole('listbox', { name: '聊天对象' }).getByRole('option', { name: '新建房间' }).click();
    await button('选择房间成员', excerpt).click();
    const picker = dialog('新建房间');
    await picker.getByLabel('房间名称').fill(title);
    await button('创建房间', picker).click();
    await picker.waitFor({ state: 'hidden' });
    await managing().waitFor();
    await message().waitFor();
    assert.equal((await message().innerText()).trim(), text.trim());
  } else {
    await open();
    assert.match(await message().innerText(), /16/);
  }
  assert.equal(await prompts().count(), 0);
  console.log('新房间只保留摘录，未触碰输入或发送。');
}

async function historyReference() {
  await open();
  const draft = (await message().innerText()).trim();
  assert.match(draft, /16/);
  assert.equal(await prompts().count(), 0);
  await menu().click();
  await page.getByRole('menuitemcheckbox', { name: editor, exact: true }).click();
  await page.keyboard.press('Escape');
  await button('取消点名 ' + editor).click();
  await button('清除点名').waitFor();
  assert.ok(await button('发送消息').isDisabled());
  await message().press('Enter');
  assert.equal(await prompts().count(), 0);
  assert.equal((await message().innerText()).trim(), draft);
  await button('清除点名').click();
  await checkUnaddressed();
  assert.ok(await button('发送消息').isEnabled());
  console.log('未编辑的房间摘录已恢复，取消最后一人后回车不发送，清除点名后可继续聊天。');

  const seed = '周报草稿 · ' + stamp;
  const preview = dialog('引用到当前聊天');
  await rowAction(chatRow(seed), '引用到当前聊天');
  await preview.getByLabel('参考内容').waitFor();
  assert.ok((await preview.getByLabel('参考内容').inputValue()).includes(seed));
  await page.keyboard.press('Escape');
  await preview.waitFor({ state: 'hidden' });
  assert.equal((await message().innerText()).trim(), draft);
  if (process.argv.includes('--verify-existing')) return;
  const source = chatRow(seed);
  await source.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '引用到当前聊天', exact: true }).click();
  await preview.getByLabel('参考内容').waitFor();
  assert.match(await preview.getByLabel('参考内容').inputValue(), /8|八/);
  await screenshot('quote-existing');
  await button('放入草稿', preview).click();
  await preview.waitFor({ state: 'hidden' });
  const added = (await message().innerText()).trim();
  assert.ok(added.startsWith(draft) && added.includes(seed));
  assert.equal(await prompts().count(), 0);
  console.log('将历史消息添加到非空房间，原文保留，没有发出。');
}

async function inspectUsage() {
  const personalId = process.argv.find(arg => arg.startsWith('--personal='))?.slice(11) ?? runId;
  assert.match(personalId, /^\d{6,14}$/);
  await button('切换空间，Weave').click();
  await page.locator('.studio-sidebar-space-menu').getByText('系统设置', { exact: true }).click();
  await page.locator('.settings-nav-row').filter({ hasText: '使用量' }).click();
  const calls = page.locator('.usage-settings [data-metric="requests"] .usage-stat-value');
  await calls.waitFor();
  assert.match(await calls.innerText(), /[1-9]/);
  await page.locator('.settings-nav-row').filter({ hasText: '调用记录' }).click();
  const search = page.getByLabel('搜索调用记录', { exact: true });
  const rows = page.locator('.req-event-row');
  const drawer = page.locator('.req-detail-drawer');
  const groupName = '周报 · 自然讨论 ' + runId;
  for (const name of [groupName, '普通聊天 · 文本附件 ' + personalId, '会议主题 ' + personalId]) {
    await search.fill(name);
    const matches = rows.filter({ hasText: name });
    const labels = name === groupName ? ['聊天回复', '房间选人'] : ['聊天回复', '自动命名'];
    for (const role of labels) {
      const hit = matches.filter({ hasText: role });
      await hit.first().waitFor();
      if (name === groupName) assert.equal(await hit.count(), role === '聊天回复' ? 8 : 5);
      await hit.first().click();
      const heading = drawer.locator('.req-detail-conv-name');
      await heading.waitFor();
      assert.equal((await heading.innerText()).trim(), name);
      const tokens = await drawer.getByText('Token 总量', { exact: true }).locator('..').locator('dd').innerText();
      assert.match(tokens, /^[1-9][\d,]*$/);
      if (role !== '自动命名') {
        const details = drawer.locator('.req-detail-tech');
        if (!await details.evaluate(node => node.open)) await details.locator('summary').click();
        await details.getByText(role, { exact: true }).waitFor();
      }
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
      console.log(name, role, await hit.count(), '条，标题、请求用途和用量通过');
    }
  }
  await search.fill('');
}

// Requires the two retained conversations from qa-chat-space.mjs ordinary.
// Use only on an idle development desktop. The switch applies to the whole app.
async function checkCollectionSwitch() {
  const personalId = process.argv.find(arg => arg.startsWith('--personal='))?.slice(11) ?? runId;
  assert.match(personalId, /^\d{6,14}$/);
  const chats = ['普通聊天 · 文本附件 ' + personalId, '会议主题 ' + personalId, title];
  const detail = page.locator('.extension-detail-dialog');
  const toggle = detail.getByRole('switch', { name: /^(启用|停用) Studio 指标$/ });
  const switchSpace = async name => {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText(name, { exact: true }).click();
  };
  async function metrics() {
    if (!await detail.isVisible()) {
      if (!await page.locator('.builtin-extension-section').isVisible()) {
        if (!await button('扩展管理', page.locator('.spatial-subnav')).isVisible()) await switchSpace('能力中心');
        await button('扩展管理', page.locator('.spatial-subnav')).click();
      }
      const builtin = page.locator('.builtin-extension-section');
      await builtin.waitFor();
      if (!await builtin.evaluate(node => node.open)) await builtin.locator('summary').first().click();
      await button('打开 Studio 指标 设置').click();
    }
    await toggle.waitFor();
    return await toggle.getAttribute('aria-checked') === 'true';
  }
  async function setEnabled(enabled) {
    if (await metrics() !== enabled) await toggle.click();
    await detail.locator('.extension-enable-controls [role=switch][aria-checked=' + enabled + ']:enabled').waitFor();
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'hidden' });
    await switchSpace('聊天空间');
    await page.locator('.chat-space-owner:visible').waitFor();
  }
  async function sendThree(n) {
    for (const [i, name] of chats.entries()) {
      if (i === 1) await openPrivateHistory(name, '会议助手 · ' + personalId);
      else await chatRow(name).click();
      await page.locator('.chat-space-title').filter({ hasText: name }).waitFor();
      if (i === 2) await checkUnaddressed();
      else await prompts().first().waitFor();
      assert.equal((await message().innerText()).trim(), '');
      const old = await prompts().count();
      const previous = await answers().count();
      const text = '会议纪要练习。' + n + ' 条建议已采纳 6 条，还剩多少？只需一人用一句话回答。';
      await message().fill(text);
      await button('发送消息').click();
      await prompts().nth(old).waitFor();
      await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
      assert.equal(await prompts().count(), old + 1);
      assert.ok(await answers().count() > previous);
      assert.equal(await feed().locator('.assistant-turn.has-error').count(), 0);
      console.log(name, '第', old + 1, '轮完成');
    }
  }
  await chatRow(chats[0]).waitFor();
  await openPrivateHistory(chats[1], '会议助手 · ' + personalId);
  await openOrCreateFrom(discussion);
  await checkUnaddressed();
  assert.ok(await metrics(), '原已停用 Studio 指标，保留原设置');
  assert.ok(await toggle.isEnabled());
  try {
    await setEnabled(false);
    console.log('Studio 指标已关闭');
    await sendThree(15);
  } finally {
    await setEnabled(true);
    console.log('Studio 指标已恢复开启');
  }
  await sendThree(16);
}

async function refreshDuringReplies() {
  await openOrCreateFrom(discussion);
  await checkRoster(2);
  assert.equal(await prompts().count(), 0);
  await addressAll();
  await message().fill('周报编辑先根据本周收到的 36 条改进建议，写出一份 8 节的周报模板，每节 150 字，包含填写指南和示例。然后请事实核对员列出还需要核对的内容。');
  await button('发送消息').click();
  await page.locator('.temporary-composer.is-working').waitFor();
  await button('当前会话模型').click();
  const picker = dialog('切换模型');
  await button('刷新模型目录', picker).click();
  await picker.locator('.thread-picker-refresh[aria-busy=false]:enabled').waitFor({ timeout });
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  await page.locator('.temporary-composer-dock .composer-feedback').filter({ hasText: '房间模型配置已变化' }).waitFor();
  assert.deepEqual(await authors().allTextContents(), [editor]);
  assert.equal(await prompts().count(), 1);
  await addressAll();
  await ask('请两位成员各用一句话总结目前已经掌握的信息。', [editor, reviewer]);
  console.log('刷新模型目录后，第一位成员的回复保留，旧轮停止。下一轮全员正常。');
}

async function recoveryChecks() {
  const first = `请按顺序分两步回复。第一位「${reviewer}」先算出 60 份问卷中 18 份有建议的比例，只回答计算结果。第二位「${editor}」再把结果写成一句周报。`;
  const pending = '请事实核对员根据附件确认，还剩几份待处理？只答一个数字。';
  const next = '请把引用中的比例换成百分数，再用一句话说清楚。';
  const last = '请事实核对员算出附件中已处理的比例。只需一位成员给出百分数。';
  const attachment = () => composer().locator('.temporary-attachments').getByText('核对素材');
  const attach = async () => {
    await composer().locator('input[type=file]').setInputFiles({
      name: '核对素材.txt', mimeType: 'text/plain', buffer: Buffer.from('收到 20 份问卷，已处理 15 份。'),
    });
    await attachment().waitFor();
  };
  const idle = () => page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
  const checkStopped = async () => {
    await prompts().first().locator('.group-delivery-status').filter({ hasText: '已停止' }).waitFor();
    assert.equal((await prompts().first().locator('.user-text').innerText()).trim(), first);
  };
  const checkFile = async text => {
    await attachment().waitFor();
    assert.equal((await message().innerText()).trim(), text);
    assert.equal(await excerptPreview().count(), 0);
    await checkUnaddressed();
  };
  const checkQuote = async () => {
    await button('取消点名 ' + reviewer).waitFor();
    assert.equal((await message().innerText()).trim(), next);
    assert.equal(await excerptPreview().locator('.chat-group-quote-name').innerText(), reviewer);
    assert.equal(await attachment().count(), 0);
  };
  const startSelection = async text => {
    await attach();
    await message().fill(text);
    await button('发送消息').click();
    await page.locator('.temporary-composer-dock .narrative-live-status').filter({ hasText: '正在选择发言人' }).waitFor();
  };
  const sendOnce = async (text, index) => {
    await button('发送消息').click();
    await prompts().nth(index).waitFor({ timeout });
    await idle();
    assert.equal(await prompts().count(), index + 1);
    assert.equal((await prompts().nth(index).locator('.user-text').innerText()).trim(), text);
    assert.equal((await message().innerText()).trim(), '');
    assert.equal(await feed().locator('.assistant-turn.has-error').count(), 0);
    await checkStopped();
  };

  if (mode === 'recoveryStop') {
    await openOrCreateFrom(discussion);
    assert.equal(await prompts().count(), 0, '此房间已有对话，请用新编号保留原记录');
    await checkUnaddressed();
    await message().fill(first);
    await button('发送消息').click();
    await page.locator('.temporary-composer-dock .narrative-live-status').filter({ hasText: '正在查看是否需要补充' }).waitFor({ timeout });
    await button('停止回复').click();
    await idle();
    await checkStopped();
    await button('关闭输入提示').click();
    await checkStopped();
    assert.deepEqual(await authors().allTextContents(), [reviewer]);
    console.log('第一位成员回答后停止，关闭提示后保留已停止。');
    return;
  }
  await open();
  await checkStopped();
  if (mode === 'recoveryDrafts') {
    assert.equal(await prompts().count(), 1);
    await startSelection(pending);
    await replyTo(answers().first());
    await message().fill(next);
    await button('停止回复').click();
    await idle();
    await button('恢复未发送的消息').waitFor();
    await checkQuote();
    await button('恢复未发送的消息').click();
    await checkFile(pending);
    await button('切换草稿').click();
    await checkQuote();
    assert.equal(await prompts().count(), 1);
    console.log('取消选人后，两份草稿的正文、附件、点名和引用均独立保留。');
  } else if (mode === 'recoveryReopen') {
    assert.equal(await prompts().count(), 1);
    await checkQuote();
    await button('切换草稿').click();
    await checkFile(pending);
    await button('切换草稿').click();
    await checkQuote();
    await sendOnce(next, 1);
    await button('恢复草稿').click();
    await checkFile(pending);
    await sendOnce(pending, 2);
    await button('恢复草稿').waitFor({ state: 'hidden' });
    console.log('重启后两份草稿切换并各发送一次，旧回合保持已停止。');
  } else if (mode === 'recoveryExit') {
    assert.equal(await prompts().count(), 3);
    await startSelection(last);
    console.log('正在选人，正常退出桌面。');
  } else {
    assert.equal(await prompts().count(), 3);
    await checkFile(last);
    await page.getByText('上一条消息已恢复到草稿，请确认后发送。').waitFor();
    await sendOnce(last, 3);
    console.log('选人中退出，重新打开恢复原文和附件，手动确认后仅发送一次。');
  }
}

async function roomGreeting() {
  if (mode === 'greetingStart') await openOrCreateFrom(discussion);
  else await open();
  const roster = [editor, reviewer];
  await checkRoster(2);
  await checkUnaddressed();
  assert.deepEqual(await rosterNames(), roster);
  if (mode === 'greetingStart') {
    assert.equal(await prompts().count(), 0, '此房间已有对话，请用 --run=<新编号> 保留原记录');
    await menu().click();
    const picker = page.getByRole('menu', { name: '选择回复成员' });
    await picker.waitFor();
    assert.deepEqual(await picker.getByRole('menuitemcheckbox').allInnerTexts(), ['所有人', ...roster]);
    await page.keyboard.press('Escape');
    await ask('你们好啊', roster);
    await menu().click();
    await page.getByRole('menuitemcheckbox', { name: reviewer, exact: true }).click();
    await page.keyboard.press('Escape');
    await button('取消点名 ' + reviewer).waitFor();
    await ask('大家早！', [reviewer]);
    await checkUnaddressed();
    await ask('你们互相认识一下', roster);
    await message().fill('@所有人，请各用一句话分享一个小技巧。');
    await button('取消点名 ' + reviewer).waitFor();
    assert.deepEqual(await selected().locator('span[data-hint-text]').allTextContents(), roster);
    await ask('请各用一句话分享一个小技巧。', roster);
  }
  await authors().nth(6).waitFor({ timeout });
  assert.equal(await prompts().count(), 4);
  assert.deepEqual(await authors().allTextContents(), [...roster, reviewer, ...roster, ...roster]);
  assert.deepEqual(await feed().locator('.group-to').allTextContents(),
    ['@' + reviewer, roster.map(name => '@' + name).join(' ')]);
  assert.equal(await feed().locator('.assistant-turn.has-error').count(), 0);
  await checkUnaddressed();
  await screenshot('room-greeting');
  console.log('全员自然问候、菜单点名优先、相互介绍、@所有人和历史署名通过。');
}

async function onDemandDiscussion() {
  const roster = [editor, reviewer, reader];
  const questions = [
    '本周共收到 45 条建议，已采纳 26 条。只需一位负责事实核对的成员判断「剩余 19 条待评估」是否正确，用一句话回答即可，无需其他人补充。',
    `请两位成员分工。第一位「${reviewer}」先核对 45 条建议中已采纳 26 条，剩下的数量是多少？第二位「${editor}」再根据核对结果写一句周报。每人只说一句，不需要读者点评。`,
    '请将引用的周报缩写成一句话，保留三个数字。',
    '作为读者，还想了解哪一点？只提一个问题。',
    '请各自用一句话概括这份周报的重点。',
  ];
  const order = [[reviewer], [reviewer, editor], [editor], [reader], roster];
  async function checkRounds() {
    await page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout: timeout * 3 });
    const count = await prompts().count();
    assert.ok(count <= questions.length);
    for (let i = 0; i < count; i++) {
      const question = prompts().nth(i);
      const text = (await question.locator('.user-text').innerText()).trim();
      const previousPrompt = '请两位成员分工。先由事实核对员核对 45 条建议中已采纳 26 条，剩下的数量是多少？然后请周报编辑根据核对结果写一句周报。每人只说一句，不需要读者点评。';
      if (i !== 1 || text !== previousPrompt) assert.equal(text, questions[i]);
      const labels = question.locator('.group-to');
      if (i < 2) assert.equal(await labels.count(), 0);
      else assert.equal((await labels.innerText()).trim(), order[i].map(name => '@' + name).join(' '));
    }
    const rounds = await feed().locator('[data-temp-outline-id], .assistant-turn').evaluateAll(items => {
      const result = [];
      for (const node of items) {
        if (node.hasAttribute('data-temp-outline-id')) result.push([]);
        else result.at(-1).push(node.querySelector('.assistant-turn-name')?.textContent);
      }
      return result;
    });
    console.log(title, count, '轮，实际发言顺序', rounds);
    assert.deepEqual(rounds, order.slice(0, count));
    assert.equal(await feed().locator('.assistant-turn.has-error').count(), 0);
    for (const row of await answers().all()) {
      assert.ok((await row.locator('.assistant-response:not(.is-narration)').last().innerText()).trim());
    }
    return count;
  }

  await chatRow(discussion).waitFor();
  if ((mode === 'discussionStart' || mode === 'discussionStop') && !await chatRow(title).count()) {
    await chatRow(discussion).click();
    await checkRoster(2);
    await rowAction(chatRow(discussion), '用这些成员新建房间');
    const picker = dialog('新建房间');
    await picker.getByLabel('房间名称').fill(title);
    await candidate(picker, reader).click();
    await button('移除 ' + reader, picker).waitFor();
    assert.deepEqual(await memberNames(picker), roster);
    await button('创建房间', picker).click();
    await picker.waitFor({ state: 'hidden' });
    await chatTitle(title).waitFor();
    await checkRoster(3);
  } else {
    await chatRow(title).click();
    await page.locator('.chat-space-title').filter({ hasText: title }).waitFor();
    await message().waitFor();
  }
  if (mode.startsWith('discussionStop')) {
    const question = '本周收回 60 份问卷，其中 18 份提出建议。说「每四人就有一人提出建议」准确吗？用一句话说明。';
    const idle = () => page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout: timeout * 3 });
    if (mode === 'discussionStop') {
      assert.equal(await prompts().count(), 0, '此房间已有对话，请用 --run=<新编号> 保留原记录');
      await checkUnaddressed();
      const draft = (await message().innerText()).trim();
      if (draft) assert.equal(draft, question);
      await message().fill(question);
      await button('发送消息').click();
      await page.locator('.temporary-composer-dock .narrative-live-status').filter({ hasText: '正在选择发言人' }).waitFor();
      await button('停止回复').click();
      await idle();
      await checkUnaddressed();
      assert.equal(await prompts().count(), 0);
      assert.equal(await answers().count(), 0);
      assert.equal((await message().innerText()).trim(), question);
      await screenshot('discussion-stopped');
      console.log('选人中停止，草稿完整，无残留问题或回复。');
      await button('发送消息').click();
    }
    await prompts().first().waitFor();
    await idle();
    await checkUnaddressed();
    assert.equal(await prompts().count(), 1);
    assert.equal((await prompts().locator('.user-text').innerText()).trim(), question);
    assert.equal(await prompts().locator('.group-to').count(), 0);
    assert.equal((await message().innerText()).trim(), '');
    const speakers = await authors().allTextContents();
    assert.ok(speakers.length >= 1 && speakers.length <= 3 && speakers.every(name => roster.includes(name)));
    assert.equal(new Set(speakers).size, speakers.length);
    assert.equal(await feed().locator('.assistant-turn.has-error').count(), 0);
    const text = (await feed().locator('.assistant-response:not(.is-narration)').allInnerTexts()).join('\n');
    assert.match(text, /30\s*[%％]|三成|十分之三|百分之三十|0\.3/);
    assert.doesNotMatch(text, /只为房间选择下一位发言人|只输出一个半角数字/);
    console.log(title, '未点名提问仅一条，默认回复、回答内容和发言人通过。', speakers);
    return;
  }
  let count = await checkRounds();
  if (mode === 'discussionStart') {
    assert.ok(count <= 2);
    await checkUnaddressed();
    while (count < 2) {
      assert.equal((await message().innerText()).trim(), '');
      await message().fill(questions[count]);
      await button('发送消息').click();
      await prompts().nth(count).waitFor();
      count++;
      assert.equal(await checkRounds(), count);
      await checkUnaddressed();
    }
    await screenshot('discussion-auto');
    await chatRow(discussion).click();
    await checkRoster(2);
    console.log('自动选人、提前结束、两人接续和各房间隔离通过。');
    return;
  }
  assert.ok(count >= 2);
  if (mode === 'discussionContinue') {
    if (count < 4) await checkUnaddressed();
    while (count < questions.length) {
      assert.equal((await message().innerText()).trim(), '');
      if (count === 2) {
        await replyTo(answers().nth(2));
        await button('取消点名 ' + editor).waitFor();
      } else if (count === 3) {
        await menu().click();
        await page.getByRole('menuitemcheckbox', { name: reader, exact: true }).click();
        await page.keyboard.press('Escape');
        await button('取消点名 ' + reader).waitFor();
      } else await addressAll();
      await ask(questions[count], order[count]);
      count++;
      if (count < questions.length) await checkUnaddressed();
    }
    await checkRounds();
  }
  assert.equal(count, questions.length);
  await checkRoster(3);
  await button('查看原文', prompts().nth(2)).click();
  await answers().nth(2).locator('.guide-highlight').waitFor();
  await screenshot('discussion-restored');
  console.log('引用自动轮第二位成员、单次点名覆盖、恢复全员、原文定位通过。');
}

async function reopen() {
  const names = await authors().allTextContents();
  assert.deepEqual(names.slice(0, 6), [editor, reader, reader, editor, reviewer, editor]);
  assert.equal(names.at(-1), reviewer);
  assert.doesNotMatch(await feed().locator('.assistant-response:not(.is-narration)').allInnerTexts().then(rows => rows.join('\n')), /^群成员 ["“]周报编辑 .*的回答[：:]/mu);
  await checkRoster(2);
  assert.equal(await prompts().count(), await feed().locator('.group-to').count());
  await button('请' + reviewer + '回复下一条').last().click();
  await button('取消点名 ' + reviewer).click();
  await button('清除点名').click();
  await addressAll();
  await ask('讨论到这里，请各用一句话总结本周成果和下周计划。', [editor, reviewer]);
  await screenshot('restored');
  console.log('重启后房间成员、原回答者、继续对话通过');
}

try {
  page = await desktop.connect();
  page.on('pageerror', error => errors.push(error.message.slice(0, 160)));
  page.setDefaultTimeout(14000);
  await page.locator('.spatial-shell').waitFor({ timeout });
  await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout });
  if (!await page.locator('.chat-space-owner:visible').count()) {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  }
  await page.locator('.chat-space-owner:visible').waitFor();
  if (mode === 'create') await create();
  else if (mode.startsWith('greeting')) await roomGreeting();
  else if (discussionModes.includes(mode)) await onDemandDiscussion();
  else if (recoveryModes.includes(mode)) await recoveryChecks();
  else if (mode === 'usageToggle') await checkCollectionSwitch();
  else if (mode === 'usageInspect') await inspectUsage();
  else if (mode === 'modelRefresh') await refreshDuringReplies();
  else if (mode === 'archived') await archived();
  else if (mode === 'quote') await quote();
  else if (mode === 'queueExit') await queueExit();
  else if (mode === 'queueCheck') await queueCheck();
  else if (mode === 'excerptRestart') await excerptRestart();
  else if (mode === 'historyReference') await historyReference();
  else if (mode === 'excerptInspect') {
    await open();
    assert.match(await message().innerText(), /参考资料《周报草稿/);
    assert.equal(await prompts().count(), 0);
    console.log('重启后参考资料与原有草稿均保留。');
  }
  else if (mode.startsWith('draft')) await ({ draftSave, draftRestore, draftInspect })[mode]();
  else if (mode.startsWith('pin')) await ({ pinCreate, pinRestore, pinInspect })[mode]();
  else {
    await open();
    await ({ discuss, members, interrupt, queue, reopen, inspect, reuse, review, restored, quoteRestore, quoteInspect, quoteQueue })[mode]();
  }
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) {
    await screenshot(mode + '-error').catch(() => {});
    console.error('桌面错误', errors, await page.locator('[role=alert]:visible').allTextContents().catch(() => []));
  }
  throw error;
} finally {
  await desktop.close();
}
