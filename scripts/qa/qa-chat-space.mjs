// Visible, real development profile. No injection or mock provider. Run after pnpm run web.
// node scripts/qa/qa-chat-space.mjs <mode> <new 6–14 digit run ID>
// Use the same ID for weekly → manage → project → project-resume → cancel → persisted → multitask.
// Use a fresh ID for history → history-read. ordinary, quick, style and delete can run separately. Use the same ID for style → long → styleInspect.
// Retain the live chats and rooms. Only the disposable Bot and chat created below are deleted.
import assert from 'node:assert/strict';
import { launchDevDesktop } from './qa-dev-desktop.mjs';
import { checkProjectBotReturn, checkProjectFlow, checkRetainedProject, checkTransferCancellation } from './chat-project-flow.mjs';

const mode = process.argv[2] || 'weekly';
const stamp = process.argv[3] || String(Date.now()).slice(-7);
assert.match(stamp, /^\d{6,14}$/);
const name = '周报助手 · ' + stamp;
const capture = async label => {
  if (process.argv.includes('--screens')) {
    await page.screenshot({ path: '.qa/chat-space-integration/' + label + '.png', scale: 'css' });
  }
};
const launched = Date.now();
const desktop = launchDevDesktop();
const errors = [];
let page;
const timeout = 120000;
const button = (label, scope = page) => scope.getByRole('button', { name: label, exact: true });
const item = label => page.getByRole('menuitem', { name: label, exact: true });
const robots = () => page.getByRole('list', { name: 'Bot', exact: true });
const contact = label => button(label, robots());
const owner = () => page.locator('.chat-space-owner:visible');
const editor = () => page.getByLabel('聊天消息', { exact: true });
const turn = () => page.locator('.temporary-messages [data-temp-outline-id]');
const message = () => page.locator('.temporary-messages .assistant-response:not(.is-narration)');
const header = () => page.locator('.chat-space-title');
const text = locator => locator.evaluate(el => (el.value ?? el.innerText).trim());
const waitIdle = () => page.locator('.temporary-composer.is-working').waitFor({ state: 'hidden', timeout });
async function botAction(label) {
  await robots().locator('.temp-history-row[aria-current="page"]').click({ button: 'right' });
  await item(label).click();
}
async function action(label) {
  await button('聊天选项').click();
  await item(label).click();
}
async function start() {
  await button('新聊天', page.locator('.temp-history-container')).click();
  await header().filter({ hasText: /^普通聊天$/ }).waitFor();
  await editor().waitFor();
  assert.equal(await text(editor()), '');
}
async function openPrivateChat(title) {
  await contact(name).click({ button: 'right' });
  await item('历史对话').click();
  await page.getByRole('menuitemcheckbox').filter({ hasText: title }).click();
  await header().filter({ hasText: title }).waitFor();
  await button(name + '的对话').click();
  await page.getByRole('menuitemcheckbox', { checked: true }).filter({ hasText: title }).waitFor();
  await page.keyboard.press('Escape');
}
async function send(prompt, onSent) {
  const n = await turn().count();
  const count = await message().count();
  await editor().fill(prompt);
  await button('发送消息').click();
  await turn().nth(n).waitFor();
  onSent?.();
  await waitIdle();
  await message().nth(count).waitFor({ timeout });
  assert.ok((await text(message().last())).length);
  assert.equal(await turn().count(), n + 1);
  console.log('回答已收到', await owner().innerText(), '第', n + 1, '轮');
}
async function makeBot(label, template = '周报助手') {
  await button('我的 Bot', page.getByRole('complementary', { name: '聊天' })).click();
  await button('新建 Bot', page.locator('.agent-roles-settings')).click();
  const dialog = page.getByRole('dialog', { name: '新建 Bot' });
  await button(template, dialog).click();
  await dialog.getByLabel('名称', { exact: true }).fill(label);
  await button('创建并聊天', dialog).click();
  await owner().filter({ hasText: label }).waitFor();
  await editor().waitFor();
  assert.equal(await turn().count(), 0);
}
async function freshBot(label = name) {
  await button(label + ' 的操作', robots()).click();
  await item('新对话').click();
  await owner().filter({ hasText: label }).waitFor();
  await page.locator('.chat-space-welcome h1').filter({ hasText: label }).waitFor();
  assert.equal(await text(editor()), '');
}
async function rename(name) {
  await action('重命名');
  const field = page.getByLabel('聊天名称', { exact: true });
  await field.fill(name);
  await field.press('Enter');
  await header().filter({ hasText: name }).waitFor();
}
async function resume(label) {
  await contact(label).click();
  await owner().filter({ hasText: label }).waitFor();
  await message().last().waitFor();
}

async function unified() {
  const settings = page.locator('.agent-roles-settings');
  const dialog = label => page.getByRole('dialog', { name: label, exact: true });
  const title = '统一 Bot · ' + stamp;
  const marker = '蓝杉' + stamp;
  const partner = '校对搭档 · ' + stamp;
  const phase = process.argv.find(arg => arg.startsWith('--phase='))?.slice(8) ?? 'new';
  if (phase === 'new') {
    await start();
    await send('请用一句话解释周报如何呈现成果。请勿调用工具。');
    await rename('普通对话 · ' + stamp);
    assert.equal(await contact(name).count(), 0);
    await makeBot(name);
    console.log('普通聊天、从设置创建并进入私聊通过');
  } else await contact(name).click();
  if (['new', 'private'].includes(phase)) {
    await botAction('编辑 Bot');
    const profile = dialog('编辑 Bot');
    const tab = label => profile.getByRole('tab', { name: label, exact: true });
    await tab('项目执行').click();
    await tab('项目权限').click();
    await tab('聊天').click();
    await profile.getByRole('button', { name: /^技能范围，/ }).waitFor();
    await profile.getByRole('button', { name: /^MCP 服务范围，/ }).click();
    await page.getByRole('option', { name: '不使用', exact: true }).click();
    await tab('性格与偏好').click();
    await profile.locator('[name="personality"]').fill('说话简洁，使用中文。');
    await button('保存', profile).click();
    await settings.waitFor({ state: 'hidden' });
    await send('本周完成三场访谈，下周整理反馈。请用一句话写周报，不调用工具。');
    await rename('私聊验证 · ' + stamp);
    await botAction('聊天记忆');
    await button('添加记忆').click();
    await page.getByLabel('记忆内容', { exact: true }).fill('写周报时，请用「' + marker + '」作为标题前缀。');
    await button('保存记忆').click();
    await page.getByText('已记住 · 1', { exact: true }).waitFor();
    await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
    console.log('独立聊天权限、编辑与私聊记忆保存通过');
  }
  if (['new', 'private', 'recall'].includes(phase)) {
    await freshBot();
    await send('本周整理七条建议，下周改进流程。按我保存的标题前缀写一份两行周报。请勿调用工具。');
    assert.ok((await text(message().last())).includes(marker), '新私聊未复用记忆');
    await rename('记忆验证 · ' + stamp);
    console.log('新私聊复用记忆通过');
  }
  if (phase !== 'inspect') {
    await button('新建房间', page.locator('.temp-history-container')).click();
    const picker = dialog('新建房间');
    await picker.getByLabel('房间名称').fill(title);
    await button('添加 ' + name, picker).click();
    await button('新建 Bot', picker).click();
    const create = dialog('新建 Bot');
    await create.getByLabel('名称', { exact: true }).fill(partner);
    await create.getByLabel('职责描述').fill('核对周报中的数字，简洁回复。');
    await button('创建并选中', create).click();
    await button('移除 ' + partner, picker).waitFor();
    assert.equal(await picker.getByLabel('房间名称').inputValue(), title);
    await button('创建房间', picker).click();
    await button('管理房间成员').waitFor();
    await button('选择回复成员').click();
    await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
    await send('本周收集十条建议，下周整理。写一份两行周报，如有已知的标题前缀请沿用，不调用工具。');
    assert.ok(!(await text(message().last())).includes(marker), '私聊记忆出现在房间');
    console.log('房间创建返回、点名与私聊隔离通过');
  }
  await button('我的 Bot', page.getByRole('complementary', { name: '聊天' })).click();
  await settings.locator('.role-directory').waitFor();
  assert.deepEqual(await settings.locator('.agents-roles-toolbar [role=tab]').allTextContents(), ['Bot', 'Bot 模板']);
  await settings.getByLabel('搜索 Bot 或工作空间').fill(name);
  await button('取消固定 ' + name, settings).click();
  await button('固定 ' + name, settings).click();
  await button(name + ' 的更多操作', settings).click();
  await item('复制 Bot').click();
  const copy = dialog('新建 Bot');
  assert.ok((await copy.locator('[name=roleName]').inputValue()).includes('副本'));
  assert.equal(await copy.locator('[name=memory]').inputValue(), '');
  await button('取消', copy).click();
  await button('继续聊天 · ' + name, settings).click();
  await owner().filter({ hasText: name }).waitFor();
  await message().last().waitFor();
  console.log('统一列表、固定、复制预览、继续聊天通过');
}

async function quick() {
  await start();
  await capture('new-chat');
  const elapsed = Date.now();
  await button('我的 Bot', page.getByRole('complementary', { name: '聊天' })).click();
  await button('新建 Bot', page.locator('.agent-roles-settings')).click();
  const dialog = page.getByRole('dialog', { name: '新建 Bot' });
  await button('周报助手', dialog).click();
  const label = await dialog.getByLabel('名称', { exact: true }).inputValue();
  assert.match(label, /^周报助手(?: [0-9]+)?$/);
  await capture('template');
  await button('创建并聊天', dialog).click();
  await owner().filter({ hasText: label }).waitFor();
  await page.getByRole('heading', { name: label, exact: true }).waitFor();
  const first = '我刚开始写周报。本周整理了 12 条读者建议，还有 2 条需要确认，下周计划回访。请帮我整理成 150 字以内的周报。';
  await send(first, () => {
    const now = Date.now();
    console.log('已配置模型的开发桌面', label, '从启动到首次发送', now - launched, 'ms，从新建 Bot 到发送', now - elapsed, 'ms');
    assert.ok(now - (process.argv.includes('--verify-existing') ? elapsed : launched) < 60000);
  });
  console.log('从启动到收到首次回复', Date.now() - launched, 'ms');
  await rename('第一次写周报 · 读者回访 ' + stamp);
  await capture('weekly-result');
  assert.match(await text(message().last()), /读者|建议|回访/);
  console.log('普通新聊天直接使用周报模板通过');
}

async function persisted() {
  await resume(name);
  await botAction('编辑 Bot');
  const profile = page.getByRole('dialog', { name: '编辑 Bot' });
  await profile.getByRole('tab', { name: '项目执行' }).waitFor();
  const description = profile.getByLabel('职责描述');
  const old = await description.inputValue();
  await description.fill('仅检查影响范围，放弃此编辑。');
  await button('关闭弹框', profile).click();
  await button('放弃更改').click();
  await profile.waitFor({ state: 'hidden' });
  await botAction('编辑 Bot');
  await description.waitFor();
  assert.equal(await description.inputValue(), old);
  await button('关闭弹框', profile).click();
  await profile.waitFor({ state: 'hidden' });
  await botAction('聊天记忆');
  await page.getByText('已记住 · 1', { exact: true }).waitFor();
  await page.locator('.chat-memory-row').filter({ hasText: '300 字以内' }).first().waitFor();
  await capture('persisted');
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await start();
  await openPrivateChat('第二周 · 使用记忆 ' + stamp);
  await message().first().waitFor();
  assert.equal((await owner().innerText()).trim(), name);
  await button('本次提供了 1 条记忆').first().click();
  await page.locator('.chat-memory-row').filter({ hasText: '历史版本' }).filter({ hasText: '500 字以内' }).waitFor();
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  console.log('重启后项目授权、聊天记忆、历史、历史记忆回看通过');
}

async function rememberStyle() {
  await start();
  const shortcut = button('周报助手', page.locator('.scratch-ideas'));
  await shortcut.waitFor();
  if (await shortcut.getAttribute('title') === '继续和周报助手聊天') {
    await shortcut.click();
    await owner().filter({ hasText: /^周报助手$/ }).waitFor();
    await start();
    console.log('已有周报助手可从首页直接打开。');
  }
  if (process.argv.includes('--resume')) {
    await resume(name);
    await header().filter({ hasText: '周报 · 写法样本 ' + stamp }).waitFor();
  } else {
    assert.equal(await contact(name).count(), 0, '请选择新的验收编号');
    await makeBot(name);
    await send('给主管写一份两行周报。第一行用「进展」开头，写本周访谈 17 位读者，第二行用「计划」开头，写下周整理反馈。请用普通文本，不调用工具。');
    await rename('周报 · 写法样本 ' + stamp);
  }
  const close = () => page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  const edit = page.getByLabel('记忆内容', { exact: true });
  const dialog = page.getByRole('dialog', { name: '记住这种写法' });
  for (const save of [false, true]) {
    const line = message().last().locator('p, li').first();
    await line.scrollIntoViewIfNeeded();
    await line.click({ clickCount: 3, position: { x: 18, y: 10 } });
    await button('更多回答操作').last().click();
    await page.getByRole('menuitem', { name: '记住这种写法' }).click();
    await edit.waitFor();
    assert.match(await text(page.locator('.chat-memory-example')), /进展/);
    assert.doesNotMatch(await edit.inputValue(), /17|读者/);
    if (!save) {
      await button('取消', dialog).click();
      await edit.waitFor({ state: 'hidden' });
      assert.equal(await page.getByText('已记住 · 1', { exact: true }).count(), 0);
    } else {
      await edit.fill('写周报时只写两行，第一行以「进展」开头，第二行以「计划」开头。');
      await button('确认记住', dialog).click();
      await page.getByText('已记住 · 1', { exact: true }).waitFor();
    }
    await close();
  }
  await freshBot();
  await send('本周发出活动邀请，下周收集报名。请沿用上次的写法整理一份周报，直接给正文。');
  await rename('周报 · 沿用写法 ' + stamp);
  await button('本次提供了 1 条记忆').waitFor();
  const answer = await text(message().last());
  assert.match(answer, /进展[\s\S]+计划/);
  assert.doesNotMatch(answer, /17|读者/);
  console.log('选中写法、取消、确认、跨聊天复用通过。');
  await checkBotChatList();
}

async function checkBotChatList() {
  await button(name + ' 的操作', robots()).click();
  await item('历史对话').press('ArrowRight');
  const rows = page.getByRole('menu', { name: name + '的历史对话', exact: true });
  await rows.getByText('周报 · 写法样本 ' + stamp, { exact: true }).waitFor();
  await rows.getByText('周报 · 沿用写法 ' + stamp, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await contact(name).waitFor();
  console.log('按 Bot 查看记录通过。');
}

async function longMaterial() {
  await checkBotChatList();
  const notes = Array.from({ length: 72 }, (_, i) =>
    '第' + (i + 1) + '场访谈，参与者建议' + ['提前两天公布活动时间，方便安排。', '在通知中注明场地位置和交通方式。', '在报名后发送日历提醒，避免错过。'][i % 3],
  ).join('\n');
  await freshBot();
  await send(notes + '\n请按上次写法帮我写周报，下周更新通知。不要逐条复述，不调用工具。');
  await rename('周报 · 长材料验证 ' + stamp);
  const receipt = button('本次提供了 1 条记忆');
  await receipt.waitFor();
  await send('这次请忽略记忆，给上面这份周报写一个短标题，直接输出标题。');
  assert.equal(await receipt.count(), 1);
  console.log('长材料末尾要求和单次忽略记忆通过。');
}

async function inspectStyle() {
  await checkBotChatList();
  await openPrivateChat('周报 · 长材料验证 ' + stamp);
  await message().nth(1).waitFor();
  const receipt = button('本次提供了 1 条记忆');
  assert.equal(await receipt.count(), 1);
  await receipt.click();
  await page.getByText('本次提供给模型的记忆', { exact: true }).waitFor();
  await page.getByText(/写周报时只写两行/).first().waitFor();
  const layout = await page.locator('.rw-tabbar:visible').evaluate(bar => {
    const list = bar.querySelector('.rw-tabs');
    const clipped = [...list.querySelectorAll('.rw-tab-label')].some(label => label.scrollWidth > label.clientWidth + 1);
    const spare = parseFloat(getComputedStyle(bar.querySelector('.rw-actions')).marginInlineStart);
    const gap = bar.querySelector('.rw-tab-add').getBoundingClientRect().left - list.lastElementChild.getBoundingClientRect().right;
    return { clipped, spare, overflow: list.scrollWidth > list.clientWidth + 1, gap, expected: parseFloat(getComputedStyle(bar).columnGap) };
  });
  assert.ok(!layout.clipped || layout.spare <= 1, '右栏仍有空间时应显示完整标题');
  if (!layout.overflow) assert.ok(Math.abs(layout.gap - layout.expected) <= 1, '加号应紧跟最后一个标签');
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await openPrivateChat('周报 · 沿用写法 ' + stamp);
  assert.match(await text(message().last()), /进展[\s\S]+计划/);
  assert.doesNotMatch(await text(message().last()), /17|读者/);
  console.log('重启后写法记忆、来源回执、从 Bot 历史对话找回周报通过。');
}

async function recallFormat() {
  await freshBot();
  await send('这次帮我按记住的格式写周报。本周完成读者访谈，下周整理纪要。直接给出周报，不调用工具。');
  await rename('周报 · 沿用偏好 ' + stamp);
  await button('本次提供了 1 条记忆').last().waitFor();
  await freshBot();
  await send('我之前要求周报控制在 300 字以内吗？请复述我记住的周报写法，一句话回答，不调用工具。');
  await rename('周报 · 确认字数 ' + stamp);
  await button('本次提供了 1 条记忆').last().waitFor();
  assert.match(await text(message().last()), /300|三百/);
  console.log('2 个新会话均提供已确认的偏好，询问字数未覆盖原记忆。');
}

async function memoryHistory(readOnly) {
  const title = '记忆回看 · ' + stamp;
  const note = '周报开头用「本周小结」，控制在 500 字以内。';
  const close = () => page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  const panel = page.locator('.chat-memory-body');
  const receipt = panel.locator('.chat-memory-row').filter({ hasText: '历史版本' });
  const dialog = page.getByRole('alertdialog');
  if (readOnly) {
    await openPrivateChat(title);
    await button('本次提供了 1 条记忆').click();
  } else {
    await start();
    assert.equal(await contact(name).count(), 0, '请使用未占用的验收编号');
    await makeBot(name);
    await botAction('聊天记忆');
    await button('添加记忆').click();
    await page.getByLabel('记忆内容', { exact: true }).fill(note);
    await button('保存记忆').click();
    await panel.getByText('已记住 · 1').waitFor();
    await close();
    await send('本周组织了两次讨论，下周准备调研。请写一句周报，不调用工具。');
    await rename(title);
    await button('本次提供了 1 条记忆').click();
    await button('编辑', panel).click();
    await page.getByLabel('记忆内容', { exact: true }).fill('周报控制在 300 字以内。');
    await button('保存记忆').click();
    await receipt.filter({ hasText: note }).waitFor();
    const controls = panel.locator('.chat-memory-controls');
    await button('清空记忆', controls).click();
    await dialog.getByRole('checkbox').check();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await button('清空记忆', controls).click();
    assert.equal(await dialog.getByRole('checkbox').isChecked(), false);
    await button('清空记忆', dialog).click();
  }
  await panel.getByText('已记住 · 0').waitFor();
  await receipt.filter({ hasText: note }).waitFor();
  await button('删除历史原文', panel).click();
  await button('取消', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  await close();
  if (!readOnly) {
    await freshBot();
    await send('本周整理了三条建议，请写一句周报，不调用工具。');
    assert.equal(await button('本次提供了 1 条记忆').count(), 0);
    await rename('清空后新对话 · ' + stamp);
  }
  console.log('历史原文与当前记忆分离、取消删除通过', readOnly ? '重启后回看' : '清空后新私聊无记忆');
}

async function weekly() {
  const elapsed = Date.now();
  const existing = contact(name);
  assert.equal(await existing.count(), 0, '请使用未占用的验收编号');
  await makeBot(name);
  const pref = '以后周报请在开头单独写本周小结，控制在 500 字以内。';
  await editor().fill(pref);
  const ms = Date.now() - elapsed;
  console.log('创建并开始输入用时', ms, 'ms');
  assert.ok(ms < 60000);
  await send(pref);
  if ((await text(header())) !== '第一周 · 格式偏好 ' + stamp) await rename('第一周 · 格式偏好 ' + stamp);
  await botAction('聊天记忆');
  await button('确认记住').click();
  await page.getByText('已记住 · 1', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await send('本周访谈了四名读者，整理三条建议，下周计划回访。请直接写一份简短周报。');
  await freshBot();
  await send('第二周发布了新版手册，下周收集反馈。请根据我的格式偏好写一份周报，不添加其他事实。');
  await rename('第二周 · 使用记忆 ' + stamp);
  await button('本次提供了 1 条记忆').last().click();
  await page.getByText('本次提供给模型的记忆', { exact: true }).waitFor();
  await page.getByText(/控制在 500 字以内/).first().waitFor();
  assert.doesNotMatch(await text(message().last()), /四名读者|三条建议/);
  await button('编辑', page.locator('.chat-memory-row').filter({ has: button('编辑') })).click();
  const edit = page.getByLabel('记忆内容', { exact: true });
  await edit.fill('周报开头单独写本周小结，控制在 300 字以内。');
  await button('保存记忆').click();
  await page.getByText(/300 字以内/).last().waitFor();
  await button('暂停使用').click();
  await button('恢复使用').waitFor();
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await freshBot();
  await send('请用一句话告诉我写周报时要注意什么。');
  assert.equal(await page.getByRole('button', { name: /本次提供了 .* 条记忆|条记忆建议待确认/ }).count(), 0);
  await botAction('聊天记忆');
  await button('恢复使用').click();
  await button('暂停使用').waitFor();
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await freshBot();
  await send('请只说明我希望周报控制在多少字以内。不确定就说不知道。');
  await button('本次提供了 1 条记忆').click();
  await page.getByText('本次提供给模型的记忆', { exact: true }).waitFor();
  assert.match(await text(page.locator('.chat-memory-row').first()), /300/);
  assert.doesNotMatch(await text(page.locator('.chat-memory-row').first()), /500/);
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await rename('周报偏好修订 · ' + stamp);
  console.log('个人记忆建议、确认、跨会话回执、改写、暂停和恢复通过');
}

async function ordinary() {
  await start();
  assert.equal(await button('聊天记忆').count(), 0);
  const attachment = page.locator('.temporary-composer input[type=file]');
  await attachment.setInputFiles({ name: '周报素材.txt', mimeType: 'text/plain', buffer: Buffer.from('本周优化了会议安排，减少两场例会。') });
  await page.locator('.temporary-attachments').getByText('周报素材').waitFor();
  await send('读这份周报素材，只用一句话概括。');
  await rename('普通聊天 · 文本附件 ' + stamp);
  await page.locator('.session-row.temp-history-row.is-active').click({ button: 'right' });
  await item('做成 Bot').click();
  const dialog = page.getByRole('dialog', { name: '新建 Bot' });
  const second = '会议助手 · ' + stamp;
  await dialog.getByLabel('名称', { exact: true }).fill(second);
  await dialog.getByLabel('职责描述').fill('把会议纪要整理成条理清晰的行动项。');
  await button('创建并聊天').click();
  await owner().filter({ hasText: second }).waitFor();
  assert.equal(await turn().count(), 0);
  await send('请列出两条提高会议效率的建议。');
  await botAction('聊天记忆');
  await page.getByText('已记住 · 0', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await freshBot(second);
  await editor().fill('下周一的会议主题');
  await start();
  await editor().fill('普通聊天的草稿');
  await contact(second).click();
  await owner().filter({ hasText: second }).waitFor();
  assert.equal(await text(editor()), '下周一的会议主题');
  await send('请给这场会议取一个简洁的主题。目标是降低例会频率。');
  await rename('会议主题 ' + stamp);
  await action('归档');
  await page.locator('.temp-archived-section button').first().click();
  await page.locator('.temp-archived-section .temp-history-row').filter({ hasText: '会议主题 ' + stamp }).click();
  await action('取消归档');
  await botAction('取消固定');
  await button(second + ' 的操作', robots()).click();
  await item('固定到顶部').waitFor();
  await page.keyboard.press('Escape');
  await contact(second).waitFor();
  await page.locator('[aria-label="未发送的草稿"] .temp-history-row').filter({ hasText: '普通聊天的草稿' }).first().click();
  assert.equal(await text(editor()), '普通聊天的草稿');
  await editor().fill('');
  console.log('普通聊天、文本附件、做成 Bot、多会话草稿隔离、归档恢复和取消固定通过');
}

async function manage() {
  await button('我的 Bot', page.getByRole('complementary', { name: '聊天' })).click();
  const library = page.locator('.agent-roles-settings');
  await library.getByLabel('搜索 Bot').fill(name);
  await button('编辑 ' + name, library).click();
  const profile = page.getByRole('dialog', { name: '编辑 Bot' });
  await profile.getByRole('tab', { name: '聊天' }).click();
  await profile.getByRole('button', { name: /^工具方案，/ }).waitFor();
  await profile.getByRole('button', { name: /^权限方案，/ }).waitFor();
  await button('取消', profile).click();
  await button(name + ' 的更多操作', library).click();
  await item('复制 Bot').click();
  const dialog = page.getByRole('dialog', { name: '新建 Bot' });
  const label = '周报精简版 · ' + stamp;
  await dialog.getByLabel('名称', { exact: true }).fill(label);
  await button('创建并聊天', dialog).click();
  await owner().filter({ hasText: label }).waitFor();
  await botAction('编辑 Bot');
  await profile.getByLabel('职责描述').fill('把我提供的本周材料整理为简短周报，不添加未说明的成果。');
  await button('保存', profile).click();
  await profile.waitFor({ state: 'hidden' });
  await botAction('聊天记忆');
  await page.getByText('已记住 · 0', { exact: true }).waitFor();
  const closeMemory = () => page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await closeMemory();
  await send('以后每次写周报，请使用三段式结构，控制在 500 字以内。');
  await botAction('聊天记忆');
  await button('确认记住').click();
  await page.getByText('已记住 · 1', { exact: true }).waitFor();
  await closeMemory();
  await freshBot(label);
  await send('以后改成 300 字以内。');
  await botAction('聊天记忆');
  const row = page.locator('.chat-memory-row').filter({ has: button('确认替换') });
  await row.waitFor();
  assert.match(await text(row), /三段式/);
  assert.match(await text(row), /300/);
  await button('确认替换', row).click();
  await row.waitFor({ state: 'hidden' });
  await page.getByText('已记住 · 1', { exact: true }).waitFor();
  await closeMemory();
  await rename('将周报从 500 字改为 300 字 · ' + stamp);
  await freshBot(label);
  await send('请用一句话复述我对周报结构和篇幅的要求。');
  await button('本次提供了 1 条记忆').click();
  const selected = await text(page.locator('.chat-memory-row').first());
  assert.match(selected, /300/);
  assert.match(selected, /三段式/);
  assert.doesNotMatch(selected, /500/);
  await closeMemory();
  await rename('精简周报 · 结构与字数 ' + stamp);
  console.log('搜索、查看高级能力、复制、改职责、隔离记忆、更新单条偏好及复用通过');
}

async function multitask() {
  const other = '周报精简版 · ' + stamp;
  await freshBot(name);
  const first = '帮我拟一份新同事周报写作提纲，给出六个具体建议。';
  await editor().fill(first);
  await button('发送消息').click();
  await button('停止回复').waitFor();
  const next = '将第一条建议缩成十个字以内。';
  await editor().fill(next);
  await button('排队发送').click();
  await button('取消排队').click();
  assert.equal(await text(editor()), next);
  await button('排队发送').click();
  await button('取消排队').waitFor();
  await freshBot(other);
  await send('请只说出一个常用的周报小标题。');
  assert.doesNotMatch(await text(page.locator('.temporary-messages')), /新同事周报写作提纲/);
  await rename('单独提问 · ' + stamp);
  await contact(name).click();
  await owner().filter({ hasText: name }).waitFor();
  await turn().nth(1).waitFor({ timeout });
  await waitIdle();
  await message().nth(1).waitFor({ timeout });
  assert.equal(await turn().count(), 2);
  assert.ok((await text(page.locator('.temporary-messages'))).includes(next));
  const title = '周报提纲 · 连续提问 ' + stamp;
  await rename(title);
  await start();
  await openPrivateChat(title);
  await start();
  await editor().fill('写一份详细的周报撰写指南，包含十个例子。');
  await button('发送消息').click();
  await button('停止回复').waitFor();
  await editor().fill('请用一句话总结。');
  await button('排队发送').click();
  await button('停止回复').click();
  await waitIdle();
  assert.equal(await button('取消排队').count(), 0);
  assert.equal(await text(editor()), '请用一句话总结。');
  await send('请只用一句话概括写周报的重点。');
  await rename('普通聊天 · 停止后继续 ' + stamp);
  console.log('后台排队、取消和重新排队、跨 Bot 对话、打开历史对话、停止后保留草稿并继续通过');
}

async function cleanupCase() {
  await start();
  const label = '删除验收 · ' + stamp;
  await makeBot(label, '写作搭档');
  await send('请用一句话鼓励第一次写周报的人。');
  const title = '删除验收记录 ' + stamp;
  await rename(title);
  await botAction('聊天记忆');
  await button('添加记忆').click();
  await page.getByLabel('记忆内容', { exact: true }).fill('我喜欢简短的小标题');
  await button('保存记忆').click();
  await page.getByText('已记住 · 1', { exact: true }).waitFor();
  await button('清空记忆').click();
  await button('清空记忆', page.getByRole('alertdialog')).click();
  await page.getByText('已记住 · 0', { exact: true }).waitFor();
  await page.getByRole('button', { name: /^关闭.*聊天记忆/ }).first().click();
  await button('我的 Bot', page.getByRole('complementary', { name: '聊天' })).click();
  await button(label + ' 的更多操作', page.locator('.agent-roles-settings')).click();
  await item('删除 Bot').click();
  await button('删除 Bot', page.getByRole('alertdialog')).click();
  await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
  await button('切换空间，Weave').click();
  await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  await page.locator('.temporary-chat').getByText(/Bot 已删除|已删除此 Bot/).first().waitFor();
  assert.equal(await editor().count(), 0);
  assert.equal(await text(header()), title);
  await action('删除聊天');
  await button('删除聊天', page.getByRole('alertdialog')).click();
  await header().filter({ hasText: title }).waitFor({ state: 'hidden' });
  console.log('手动添加、清空记忆、删除 Bot 后保留只读记录、单独删除聊天通过');
}

console.log('真实聊天验收', mode, stamp);
try {
  page = await desktop.connect();
  page.on('pageerror', error => errors.push(error.message.slice(0, 160)));
  page.setDefaultTimeout(12500);
  await page.locator('.spatial-shell').waitFor({ timeout });
  await page.locator('.launch-screen').waitFor({ state: 'hidden', timeout });
  if (!await owner().count()) {
    await button('切换空间，Weave').click();
    await page.locator('.studio-sidebar-space-menu').getByText('聊天空间', { exact: true }).click();
  }
  await owner().waitFor();
  if (mode === 'unified') await unified();
  else if (mode === 'project-bot') {
    const member = await checkProjectBotReturn(page, stamp);
    await contact(member).click();
    await owner().filter({ hasText: member }).waitFor();
    assert.equal(await text(editor()), '');
    await send('本周回收 12 份问卷，其中 3 份有建议。请给出比例，不调用工具。');
    assert.match(await text(message().last()), /25\s*[%％]|四分之一/);
    await rename('项目创建后私聊 · ' + stamp);
    console.log('项目新建 Bot、自动勾选与返回聊天空间直接私聊通过');
  }
  else if (mode === 'history' || mode === 'history-read') await memoryHistory(mode === 'history-read');
  else if (mode === 'weekly') await weekly();
  else if (mode === 'quick') {
    if (process.argv.includes('--verify-existing')) await persisted();
    await quick();
  }
  else if (mode === 'style') await rememberStyle();
  else if (mode === 'long') await longMaterial();
  else if (mode === 'styleInspect') await inspectStyle();
  else if (mode === 'recall') await recallFormat();
  else if (mode === 'persisted') await persisted();
  else if (mode === 'ordinary') await ordinary();
  else if (mode === 'multitask') await multitask();
  else if (mode === 'manage') await manage();
  else if (mode === 'delete') await cleanupCase();
  else if (mode === 'cancel') await checkTransferCancellation(page, name);
  else if (mode === 'project-resume') await checkRetainedProject(page, name);
  else if (mode === 'project') {
    await resume(name);
    await checkProjectFlow(page, name);
  } else throw new Error('未知的验收场景');
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) {
    console.error('当前可见异常', errors, await page.locator('.temporary-chat [role=alert]:visible,.role-profile-dialog .dialog-error:visible,.chat-space-notice:visible').allTextContents().catch(() => []));
    if (process.argv.includes('--screens')) await page.screenshot({ path: '.qa/chat-space-integration/' + mode + '-error.png', scale: 'css' }).catch(() => {});
  }
  throw error;
} finally { await desktop.close(); }
