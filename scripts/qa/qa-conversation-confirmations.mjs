import assert from 'node:assert/strict';
import { withConversationRenderer } from './fixtures/conversation-renderer.mjs';

const command = 'node scripts/check.mjs --path ' + 'sample/'.repeat(160) + 'index.ts\nnode scripts/finish.mjs';
const thread = {
  id: 'command', owner: { key: 'thread:t', title: '项目对话', cwd: '/sample', answerEventId: 'answer' },
  title: '需要授权', tool: 'bash', message: '执行命令 · ' + command, explanation: '检查本轮改动。',
  rememberScopes: ['once', 'session', 'workspace', 'always'],
  risk: { level: 'medium', title: '运行命令', detail: command },
};
const path = '/sample/' + 'long-folder/'.repeat(30) + '报告 → 终稿.md';
const temporary = {
  id: 'read', owner: { key: 'temporary:a', title: '聊天空间' }, tool: 'read', title: '需要授权',
  message: 'read → ' + path, rememberScopes: ['once'],
};

async function checkLayout(card) {
  const clipped = await card.evaluate(root => [
    root, ...root.querySelectorAll('.reply-card-body, .reply-card-bar, .reply-card-footer, button, .confirm-command, .confirm-target, .confirm-agent-head, .confirm-text, code'),
  ].filter(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1)
    .map(el => el.className || el.tagName));
  assert.deepEqual(clipped, []);
}

await withConversationRenderer('conversation-confirmations', async (page, origin) => {
  const arrive = item => page.evaluate(item => window.probe.arrive(item), item);
  const dismiss = id => page.evaluate(id => window.probe.dismiss(id), id);
  const results = () => page.evaluate(() => window.probe.responses);
  const inbox = page.getByRole('navigation');
  const draft = page.getByRole('textbox');
  const card = id => page.locator('#confirm-' + id);
  const threadCard = card(thread.id);
  const temporaryCard = card(temporary.id);

  for (const [width, theme] of [[960, 'light'], [360, 'dark']]) {
    await page.setViewportSize({ width, height: 960 });
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.probe?.ready(), null, { timeout: 30000 });
    await page.evaluate(async mode => { document.documentElement.dataset.theme = mode; await document.fonts.ready; }, theme);
    await draft.fill('尚未发送');
    await arrive(temporary);
    await arrive({ ...thread, id: 'old' });
    await card('old').waitFor();
    // The bridge can miss a dismissal during a reload. A live successor replaces
    // only the previous head of its own queue, without sending any response.
    await arrive(thread);
    await threadCard.waitFor();
    await card('old').waitFor({ state: 'detached' });
    await dismiss('old');
    assert.equal(await inbox.getByRole('button').count(), 2);
    assert.equal(await temporaryCard.count(), 1);
    assert.equal(await temporaryCard.isVisible(), false);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await draft.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await draft.inputValue(), '尚未发送\n');
    assert.deepEqual(await results(), []);
    assert.equal(await threadCard.locator('.confirm-command').textContent(), command);
    assert.ok(await threadCard.evaluate(card => card.querySelector('.confirm-risk').getBoundingClientRect().bottom
      <= card.querySelector('.confirm-command').getBoundingClientRect().top));
    assert.match(await threadCard.innerText(), /中风险 · 运行命令/);
    await checkLayout(threadCard);
    const rows = await threadCard.getByRole('radio').evaluateAll(options =>
      options.map(option => option.getBoundingClientRect().top));
    assert.equal(new Set(rows).size, width === 360 ? 2 : 1);
    await inbox.getByText('聊天空间').click();
    await temporaryCard.waitFor();
    assert.equal(await threadCard.isVisible(), false);
    assert.equal(await temporaryCard.locator('code').textContent(), path);
    assert.equal(await temporaryCard.getByRole('radio').count(), 0);
    await checkLayout(temporaryCard);
    await page.locator('[data-target="read"]').waitFor();
    await dismiss(temporary.id);
    await temporaryCard.waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-target]').count(), 0);
    assert.deepEqual(await results(), []);

    await inbox.getByText('项目对话').click();
    const once = threadCard.getByRole('radio', { name: '仅本次' });
    assert.equal(await once.getAttribute('aria-checked'), 'true');
    await once.press('ArrowRight');
    assert.equal(await threadCard.getByRole('radio', { name: '本会话中相同操作' }).getAttribute('aria-checked'), 'true');
    assert.deepEqual(await results(), []);
    await threadCard.getByRole('button', { name: '允许执行' }).click();
    await threadCard.waitFor({ state: 'detached' });
    const accepted = { id: 'command', accepted: true, remember: 'session' };
    assert.deepEqual(await results(), [accepted]);

    // The snapshot has an older head for each live queue, even one whose
    // successor has already closed. Only the untouched conversation is restored.
    const script = 'node check.mjs --file src/index.ts\n'.repeat(500).trim();
    const next = { ...thread, id: 'next', message: '执行命令 · ' + script };
    const reads = await page.evaluate(() => window.probe.reads());
    if (theme === 'dark') await page.evaluate(() => window.probe.failRead());
    await arrive(next);
    await dismiss('expired');
    await page.evaluate(items => window.probe.restore(items), [
      temporary, thread, { ...temporary, id: 'expired', owner: { key: 'temporary:b', title: '已过期' } },
      { ...next, title: '过期标题' }, { ...thread, id: 'old-thread' }, { ...temporary, id: 'old-temp' },
      { ...temporary, id: 'restored', owner: { key: 'temporary:b', title: '历史对话' } },
    ]);
    await card('restored').waitFor({ state: 'attached' });
    assert.equal(await page.evaluate(() => window.probe.reads()), reads + Number(theme === 'dark'));
    assert.deepEqual(await results(), [accepted], 'only the snapshot is retried');
    assert.deepEqual(await page.locator('.tool-confirm-card').evaluateAll(nodes => nodes.map(el => el.id)),
      ['confirm-next', 'confirm-restored']);
    assert.equal(await inbox.getByRole('button').count(), 2);
    const current = card('next');
    assert.equal(await current.locator('.confirm-command').textContent(), script);
    assert.equal(await current.locator('.confirm-token').count(), 0);
    assert.doesNotMatch(await current.innerText(), /过期标题/);
    assert.equal(await current.getByRole('radio', { name: '仅本次' }).getAttribute('aria-checked'), 'true');
    await current.getByRole('radio', { name: '当前工作区中相同操作' }).click();
    await current.getByRole('button', { name: '拒绝' }).press('Space');
    await dismiss('restored');
    await card('restored').waitFor({ state: 'detached' });
    assert.deepEqual(await results(), [accepted, { id: 'next', accepted: false }]);
    assert.equal(await inbox.getByRole('button').count(), 0);
    assert.equal(await page.locator('dialog[open], .tool-confirm-card').count(), 0);

    // A failed send must not carry a broad permission into the next click.
    await arrive({ ...thread, id: 'retry' });
    const retry = card('retry');
    await retry.getByRole('radio', { name: '所有工作区中的相同操作' }).click();
    await page.evaluate(() => window.probe.failSend());
    await retry.getByRole('button', { name: '允许执行' }).click();
    await retry.getByRole('alert').waitFor();
    assert.equal(await retry.getByRole('radio', { name: '仅本次' }).getAttribute('aria-checked'), 'true');
    await page.keyboard.press('Enter');
    assert.equal((await results()).length, 2);
    await retry.getByRole('button', { name: '允许执行' }).click();
    assert.deepEqual((await results()).at(-1), { id: 'retry', accepted: true });

    await arrive({
      owner: thread.owner, id: 'sensitive', tool: 'sensitive-input', title: '这段消息包含可能的凭据',
      message: '仅发送文本 · 测试凭据 · 指纹 abcdef0123', rememberScopes: ['session'],
      risk: { level: 'high', title: '凭据可能被模型或会话记录接收', detail: '检查用途' },
    });
    const sensitive = card('sensitive');
    assert.match(await sensitive.innerText(), /高风险 · 凭据可能被模型或会话记录接收/);
    await checkLayout(sensitive);
    await sensitive.getByRole('radio', { name: '本会话中相同凭据' }).click();
    await sensitive.getByRole('button', { name: '取消发送' }).click();
    assert.deepEqual((await results()).at(-1), { id: 'sensitive', accepted: false });

    for (const [scope, label] of [['session', '允许此对话'], ['always', '始终允许']]) {
      await arrive({
        owner: thread.owner, id: scope, tool: 'desktop_control_app', title: '允许使用示例应用？',
        message: 'Computer Use → 示例应用 (com.example.test)', rememberScopes: ['session', 'always'],
      });
      const desktop = card(scope);
      assert.match(await desktop.innerText(), /com\.example\.test/);
      await checkLayout(desktop);
      await desktop.getByRole('button', { name: label }).click();
      assert.deepEqual((await results()).at(-1), { id: scope, accepted: true, remember: scope });
    }
    // The application fallback has its own single queue head as well.
    await arrive({ id: 'fallback-old', title: '旧的应用确认', message: '前一项' });
    await page.getByRole('dialog', { name: '旧的应用确认' }).waitFor();
    await arrive({ id: 'fallback', title: '应用级确认', message: '测试操作' });
    const modal = page.getByRole('dialog', { name: '应用级确认' });
    await modal.waitFor();
    await dismiss('fallback-old');
    assert.equal(await page.locator('dialog[open]').count(), 1);
    // The exit animation already started before the bridge threw. The new
    // dialog must remain operable, without resending or leaking the error.
    const prior = await results();
    await page.evaluate(() => window.probe.failSend());
    await modal.getByRole('button', { name: '允许' }).click();
    await modal.getByRole('alert').waitFor();
    assert.doesNotMatch(await modal.innerText(), /simulated transport error/);
    assert.deepEqual(await results(), prior);
    await modal.getByRole('button', { name: '取消' }).click();
    await modal.waitFor({ state: 'detached' });
    assert.deepEqual((await results()).at(-1), { id: 'fallback', accepted: false });

    // A second click can land on the next card at exactly the same coordinates.
    // Use the browser's second-click count without relying on a time threshold.
    const first = { ...thread, id: 'first', message: '执行命令 · node one.mjs', rememberScopes: ['once', 'workspace'] };
    const second = { ...first, id: 'second', message: '执行命令 · node two.mjs' };
    await arrive(first);
    await page.evaluate(([id, next]) => { window.probe.queue(id, next); }, [first.id, second]);
    const before = (await results()).length;
    const accept = id => card(id).getByRole('button', { name: '允许执行' });
    const box = await accept(first.id).boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.click(point.x, point.y);
    await accept(second.id).waitFor();
    assert.equal(await accept(second.id).evaluate((button, { x, y }) => button.contains(document.elementFromPoint(x, y)), point), true);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    assert.deepEqual((await results()).slice(before), [{ id: first.id, accepted: true }]);

    // A live update between pointer-down and pointer-up must not inherit
    // either the pending click or the previous remember choice.
    await card(second.id).getByRole('radio', { name: '当前工作区中相同操作' }).click();
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await arrive({ ...second, rememberScopes: ['once', 'session'], message: '执行命令 · node updated.mjs' });
    await card(second.id).getByText('updated.mjs').waitFor();
    assert.equal(await card(second.id).getByRole('radio', { name: '仅本次' }).getAttribute('aria-checked'), 'true');
    await page.mouse.up();
    assert.equal((await results()).length, before + 1);
    await accept(second.id).press('Enter');
    assert.deepEqual((await results()).at(-1), { id: second.id, accepted: true });

    for (const owner of [thread.owner, undefined]) {
      const id = owner ? 'limited' : 'limited-dialog';
      await arrive({
        owner, id, tool: 'desktop_control_app', title: '受限应用', message: 'Computer Use → 示例应用',
        rememberScopes: ['session'],
      });
      const prompt = owner ? card(id) : page.getByRole('dialog', { name: '受限应用' });
      await prompt.waitFor();
      assert.equal(await prompt.getByRole('button', { name: '始终允许' }).count(), 0);
      await prompt.getByRole('button', { name: '允许此对话' }).click();
      await prompt.waitFor({ state: 'detached' });
      assert.deepEqual((await results()).at(-1), { id, accepted: true, remember: 'session' });
    }

    const args = { action: 'run', name: '右栏体验', task: '检查任务详情中的阅读位置。\n保留 <button>原文</button> 和换行。' };
    const message = 'subagent\n\n' + JSON.stringify(args, null, 2);
    const agent = {
      id: 'agent', owner: thread.owner, tool: 'subagent', title: '工具调用', message,
      explanation: '当前模式要求确认', rememberScopes: ['once', 'session'],
      risk: { level: 'medium', title: '工具调用', detail: 'subagent' },
    };
    const preview = card(agent.id);
    const previous = await results();
    await arrive(agent);
    await preview.waitFor();
    assert.match(await preview.innerText(), /运行子智能体「右栏体验」/);
    assert.equal(await preview.locator('.confirm-text').textContent(), args.task);
    assert.doesNotMatch(await preview.innerText(), /"action"/);
    const toggle = preview.getByRole('button', { name: '原始参数' });
    await toggle.press('Enter');
    assert.equal(await preview.locator('pre').textContent(), message);
    await checkLayout(preview);
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await preview.getByRole('radio', { name: '仅本次' }).getAttribute('aria-checked'), 'true');
    assert.deepEqual(await results(), previous);
    await preview.getByRole('button', { name: '允许', exact: true }).click();
    assert.deepEqual((await results()).at(-1), { id: agent.id, accepted: true });

    const long = { name: '检查侧栏与对话区的键盘焦点'.repeat(15), message: '检查焦点。'.repeat(160) };
    const longMessage = 'subagent\n\n' + JSON.stringify(long, null, 2);
    await arrive({ ...agent, id: 'long-agent', message: longMessage });
    const longCard = card('long-agent');
    await longCard.waitFor();
    await checkLayout(longCard);
    assert.equal(await longCard.locator('.confirm-text').textContent(), long.message);
    assert.equal(await longCard.locator('[data-hint-text]').evaluate(el => el.scrollWidth > el.clientWidth), true);
    await longCard.getByRole('button', { name: '原始参数' }).click();
    assert.equal(await longCard.locator('pre').textContent(), longMessage);
    await dismiss('long-agent');
    await longCard.waitFor({ state: 'detached' });

    // Anything the task view cannot represent must be visible without expanding it.
    for (const [index, raw] of [
      message.slice(0, -2), message + '\n\n使用凭据：示例',
      'subagent\n\n' + JSON.stringify({ ...args, cwd: '另一个目录' }),
      'subagent\n\n' + JSON.stringify({ ...args, action: 'send' }),
    ].entries()) {
      const id = 'raw-' + index;
      await arrive({ ...agent, id, message: raw });
      await card(id).waitFor();
      assert.equal(await card(id).locator('pre').innerText(), raw);
      assert.equal(await card(id).getByRole('button', { name: '原始参数' }).count(), 0);
      await checkLayout(card(id));
      await dismiss(id);
      await card(id).waitFor({ state: 'detached' });
    }
  }
});
console.log('PASS · 对话并行授权、子智能体任务与原始参数、草稿焦点、长命令与路径、切换来源、撤销、延迟与失败快照、发送失败恢复、防连点、授权范围更新、敏感消息、电脑操控与应用级确认');
