'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('an interrupted question is not carried into the next group prompt, even with no abort event', () => {
  const { transcript } = require('../../electron/main/domains/temporary-chat/group-turn.cjs');
  const question = text => ({ role: 'user', content: [
    { type: 'text', text: '【本次回答者】"编辑"' }, { type: 'text', text },
  ] });
  const answered = [question('第一条'), { role: 'assistant', content: [{ type: 'text', text: '收到' }] }];
  const compact = { role: 'user', content: [{ type: 'text',
    text: 'The conversation history before this point was compacted into the following summary:\n\n<summary>\n上期交付\n</summary>' }] };
  const pending = question('继续');
  assert.deepEqual(transcript([compact, question('已中断'), pending]), [compact, { ...pending, content: pending.content.slice(1) }]);
  assert.deepEqual(transcript([compact, pending], { includePending: false }), [compact]);
  for (const stop of [[], [{ role: 'assistant', stopReason: 'aborted', content: [{ type: 'text', text: '草稿' }] }]]) {
    const input = [...answered, question('列二十条'), ...stop, question('只回答一句')];
    assert.deepEqual(transcript(input).map(m => m.content[0].text), ['第一条', '群成员 "编辑" 的回答：\n收到', '只回答一句']);
    assert.equal(input[2].content[1].text, '列二十条');
  }
});

test('tool protocol belongs to one named submission, not another question to the same member', () => {
  const { transcript, project } = require('../../electron/main/domains/temporary-chat/group-turn.cjs');
  const entry = id => ({ role: 'user', content: [
    { type: 'text', text: '【本次回答者】' + JSON.stringify({ name: '编辑', requestId: id }) },
    { type: 'text', text: id },
  ] });
  const active = entry('active');
  const group = { allowTools: true, toolInput: active.content[0].text };
  const call = id => ({ role: 'assistant', stopReason: 'toolUse', content: [
    { type: 'toolCall', name: 'read', id, arguments: { path: id } },
  ] });
  const output = id => ({ role: 'toolResult', toolCallId: id, content: [{ type: 'text', text: id }] });
  const live = [entry('cancelled'), call('old'), output('old'), active, call('live'), output('old'), output('live')];
  const current = transcript(live, { group });
  assert.deepEqual(current.map(row => row.role), ['user', 'assistant', 'toolResult']);
  assert.match(JSON.stringify(current), /live/);
  assert.doesNotMatch(JSON.stringify(current), /old|cancelled|requestId/);
  assert.deepEqual(transcript(live, { includePending: false }), []);
  const answered = [...live, { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '结论' }] }];
  const later = transcript([...answered, entry('next')], { group });
  assert.deepEqual(later.map(row => row.content[0].text), ['active', '群成员 "编辑" 的回答：\n结论', 'next']);
  const cursor = { chatReadOnly: true, chatSpeaker: { id: 'member', name: '编辑' } };
  const rejected = { role: 'assistant', stopReason: 'error', errorMessage: 'bad input: hidden-result',
    content: [{ type: 'text', text: 'hidden-result' }] };
  assert.equal(project(cursor, rejected, true), null);
  assert.doesNotMatch(JSON.stringify(project(cursor, rejected)), /hidden-result/);
  for (const streaming of [true, false]) {
    assert.equal(project(cursor, call('hidden'), streaming), null);
    assert.equal(project(cursor, output('hidden'), streaming), null);
  }
});

test('private reasoning in text blocks is neither streamed nor reused as a group answer', () => {
  const { project } = require('../../electron/main/domains/temporary-chat/group-turn.cjs');
  const cursor = { chatSpeaker: { id: 'editor', name: '编辑' } };
  const render = (parts, streaming = false) => project(cursor, {
    role: 'assistant', content: parts.map(text => ({ type: 'text', text })),
  }, streaming)?.content[0]?.text;
  const hidden = '<THINKING>隐含的分析\n不会展示</THINKING>';
  for (let length = 1; length <= hidden.length; length++) {
    assert.equal(render(['正文', ...hidden.slice(0, length)], true), '正文');
  }
  assert.equal(render(['<think>推理', '</think>公开', hidden, '内容']), '公开\n内容');
  assert.equal(render(['<think>未结束']), undefined);
  const code = '`<think>` 是示例。\n~~~xml\n<think>示例</think>\n~~~';
  assert.equal(render([code]), code);
});

test('a streamed group answer only drops a copied attribution for its own author', () => {
  const { project } = require('../../electron/main/domains/temporary-chat/group-turn.cjs');
  const name = '周报编辑 · 123101';
  const cursor = { chatSpeaker: { id: 'editor', name } };
  const render = (text, streaming = true) => project(cursor, {
    role: 'assistant', content: [{ type: 'text', text }],
  }, streaming)?.content[0]?.text;
  for (const prefix of ['群成员 "' + name + '" 的回答：', '群成员“' + name + '”的回答:', '群成员 「' + name + '」 的回答：']) {
    for (let end = 1; end <= prefix.length; end++) assert.equal(render(prefix.slice(0, end)), undefined);
    assert.equal(render(prefix + ' 定稿：本周进度'), '定稿：本周进度');
    assert.equal(render(prefix + '\n定稿：本周进度', false), '定稿：本周进度');
  }
  for (const prefix of [name + '：\n\n', '**' + name + '：**\n', '**' + name + '**:\r\n']) {
    for (let end = 1; end <= prefix.length; end++) assert.equal(render(prefix.slice(0, end)), undefined);
    assert.equal(render(prefix + '定稿'), '定稿');
    assert.equal(render(prefix + '定稿', false), '定稿');
    assert.equal(render(prefix + '    code'), '    code');
  }
  for (const text of [name + '：行内原文', '另一位：\n定稿', '群成员 “另一位” 的回答：证据', '群成员 "' + name + '2" 的回答：原话',
    '群成员 “' + name + '” 的回答很完整', '引用群成员 "' + name + '" 的回答：原文']) {
    assert.equal(render(text), text);
    assert.equal(render(text, false), text);
  }
});

test('multi-Bot chat uses one Durable transcript and one bounded round per user question', async t => {
  const { service, db, faux, modelRef, fauxAssistantMessage, fauxThinking, fauxText } = await chatDurable(t, { groupOnly: true });
  const { saveChatBot, deleteChatBot, chatBots } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatBotInUse } = require('../../electron/main/domains/temporary-chat/index.cjs');
  const { chatGroupCreate, chatGroupUpdate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const first = saveChatBot({ name: '主笔', description: '主笔职责标记', model: 'private/no-access' });
  const second = saveChatBot({ name: '校对', description: '校对职责标记', instructions: '校对私有指令' });
  const third = saveChatBot({ name: '读者', description: '读者职责标记' });
  const { revision } = service.chatMemory({ botId: second });
  service.chatMemory({ botId: second, action: 'save', text: '私聊马卡龙偏好', revision });
  const { id, group } = await chatGroupCreate({ memberIds: [first, second], settings: { modelMode: 'fixed', roomReadOnly: false } });
  const events = [];
  const send = (payload, notify) => service.temporaryPrompt(42, payload, event => {
    events.push(event);
    notify?.(event);
  });
  const contexts = [];
  const answer = text => request => {
    contexts.push(JSON.stringify(request));
    return fauxAssistantMessage([fauxThinking('秘密推理'), fauxText(text)]);
  };
  const initial = {
    id, requestId: randomUUID(), groupRevision: group.revision,
    text: '以后请把我的周报写成三段式',
    textFiles: [{ name: '周报.txt', text: '群聊中的素材标记' }],
    images: [{ mimeType: 'image/png', data: 'aGVsbG8=' }],
  };

  await t.test('reject invalid, stale, duplicate and foreign identities before model access', async () => {
    for (const extra of [
      { groupRevision: 0 }, { groupRevision: undefined }, { recipientIds: [] },
      { recipientIds: [first, first] }, { recipientIds: [third] }, { botId: first },
      { id: randomUUID() }, { mountedPlugins: ['private-tool'] },
    ]) await assert.rejects(send({ ...initial, ...extra }), /房间/);
    assert.throws(() => service.setTemporaryMountedPlugins(id, ['x']), /房间/);
    assert.equal(faux.state.callCount, 0);
    assert.deepEqual((await service.temporaryRead(id)).messages, []);
  });

  await t.test('answer in order, stream by speaker and exclude private data, tools and previous reasoning', async () => {
    faux.setResponses([answer('群成员 "主笔" 的回答：\n我的原稿'), answer('群成员 “校对” 的回答： 我的建议')]);
    const pending = send(initial);
    assert.ok(chatBotInUse(second));
    assert.throws(() => chatGroupUpdate({ id, revision: group.revision, memberIds: [first, third] }), /停止/);
    assert.throws(() => deleteChatBot(second, 1), /回复/);
    await Promise.all([pending, send(initial)]);
    assert.equal(contexts.length, 2);
    assert.match(contexts[0], /主笔职责标记/);
    assert.doesNotMatch(contexts[0], /校对职责标记|校对私有指令/);
    assert.match(contexts[1], /校对职责标记/);
    assert.match(contexts[1], /校对私有指令/);
    assert.match(contexts[1], /主笔.*我的原稿/);
    assert.equal(contexts[1].match(/群成员 .*? 的回答：/gu)?.length, 1);
    assert.doesNotMatch(contexts[1], /主笔职责标记/);
    for (const context of contexts) {
      assert.match(context, /群聊中的素材标记/);
      assert.doesNotMatch(context, /私聊马卡龙偏好|秘密推理/);
    }
    assert.equal(service.chatMemory({ botId: first }).suggestions.length, 0);
    assert.equal(service.chatMemory({ botId: second }).suggestions.length, 0);
    assert.equal(db.db.prepare('SELECT count(*) AS n FROM weave_chat_memory_receipts WHERE chat_id=?').get(id).n, 0);
    assert.deepEqual(events.filter(e => e.type === 'speaker').map(e => [e.speaker.id, e.index, e.total]), [[first, 1, 2], [second, 2, 2]]);
    const answerEvents = events.filter(e => e.type === 'message' && e.message.role === 'assistant');
    assert.ok(answerEvents.every(e => e.message.chatSpeaker?.id && e.message.chatRequestId === initial.requestId));
    assert.deepEqual(answerEvents.filter(e => !e.message.streaming).map(e => e.message.chatSpeaker.id), [first, second]);
    assert.doesNotMatch(JSON.stringify(events), /秘密推理|校对私有指令/);
  });

  await t.test('restart and retry recover one real user and both attributed answers without another generation', async () => {
    await service.shutdownTemporaryChats();
    const saved = await service.temporaryRead(id);
    assert.equal(saved.modelRef, modelRef);
    assert.deepEqual(saved.messages.map(m => m.role), ['user', 'assistant', 'assistant']);
    assert.deepEqual(saved.messages[0].chatRecipients.map(r => r.id), [first, second]);
    assert.equal(saved.messages[0].content[0].text, initial.text);
    assert.equal(saved.messages[0].content[1].data, initial.images[0].data);
    assert.deepEqual(saved.messages[0].textFiles, initial.textFiles);
    assert.deepEqual(saved.messages.slice(1).map(m => m.chatSpeaker.id), [first, second]);
    assert.deepEqual(saved.messages.slice(1).map(m => m.content[0].text), ['我的原稿', '我的建议']);
    assert.doesNotMatch(JSON.stringify(saved), /秘密推理|校对私有指令|主笔职责标记|轮到你发言|请接着前面的发言/);
    events.length = 0;
    await send(initial);
    assert.deepEqual(events.filter(e => e.type === 'message').map(e => e.message), saved.messages);
    assert.equal(contexts.length, 2);
  });

  await t.test('membership changes retain old attribution and accept only newly selected speakers', async () => {
    const changed = chatGroupUpdate({ id, revision: group.revision, memberIds: [second, third, first] });
    const bot = chatBots().find(bot => bot.id === first);
    saveChatBot({ ...bot, name: '新主笔' });
    await assert.rejects(send(initial), /房间成员/);
    initial.groupRevision = changed.group.revision;
    faux.setResponses([answer('读者意见')]);
    await send({ id, requestId: randomUUID(), groupRevision: initial.groupRevision, recipientIds: [third], text: '结合大家的说法' });
    assert.match(contexts.at(-1), /读者职责标记/);
    assert.match(contexts.at(-1), /群成员 .*主笔.*我的原稿.*群成员 .*校对.*我的建议/);
    assert.doesNotMatch(contexts.at(-1), /校对私有指令|秘密推理/);
    const saved = await service.temporaryRead(id);
    assert.equal(saved.group.members[2].name, '新主笔');
    assert.equal(saved.messages[1].chatSpeaker.name, '主笔');
    assert.equal(saved.messages.at(-1).chatSpeaker.id, third);
    assert.equal(saved.messages.length, 5);
  });

  await t.test('stopping a round leaves the chat reusable and never resumes remaining speakers on replay', async () => {
    faux.setResponses([answer('第一位已回答'), answer('不应调用')]);
    const interrupted = { id, requestId: randomUUID(), groupRevision: initial.groupRevision, recipientIds: [third, first, second], text: '准备停止' };
    await assert.rejects(send(interrupted, event => {
      if (event.type === 'speaker' && event.index === 2) void service.stopTemporary(42, id);
    }), /尚未完成/);
    await assert.rejects(send(interrupted), /尚未完成/);
    assert.equal(contexts.at(-1).includes('读者职责标记'), true);
    assert.equal(faux.getPendingResponseCount(), 1);
    faux.setResponses([answer('单独继续')]);
    await send({ ...interrupted, requestId: randomUUID(), recipientIds: [first], text: '请继续' });
    const saved = await service.temporaryRead(id);
    assert.equal(saved.messages.at(-1).chatSpeaker.name, '新主笔');
    assert.equal(saved.messages.at(-1).content[0].text, '单独继续');
  });

  await t.test('a stopped stream replays the same partial after restarting, without leaking it or later answers', async () => {
    for (const afterFirst of [false, true]) {
      const question = afterFirst ? '请主笔与读者讨论' : '列出两百条细节';
      const attempt = { id, requestId: randomUUID(), groupRevision: initial.groupRevision,
        recipientIds: afterFirst ? [first, third, second] : [third, second], text: question };
      const story = '读者半成品'.repeat(500);
      faux.setResponses([...(afterFirst ? [answer('已完成的原稿')] : []), answer(story), answer('不应调用')]);
      let stopping;
      await assert.rejects(send(attempt, event => {
        if (event.message?.streaming && event.message.chatSpeaker?.id === third) {
          stopping ??= service.stopTemporary(42, id);
        }
      }), /读者、校对 尚未完成/);
      assert.ok(stopping);
      await stopping;
      assert.equal(faux.getPendingResponseCount(), 1);
      await service.shutdownTemporaryChats();
      const saved = (await service.temporaryRead(id)).messages.filter(m => m.chatRequestId === attempt.requestId);
      assert.equal(saved.length, afterFirst ? 3 : 2);
      assert.equal(saved.at(-1).chatSpeaker.id, third);
      assert.equal(saved.at(-1).stopReason, 'aborted');
      const partial = saved.at(-1).content[0].text;
      assert.ok(partial && partial.length < story.length && story.startsWith(partial));

      faux.setResponses([answer('新消息的回复')]);
      await send({ ...attempt, requestId: randomUUID(), recipientIds: [second], text: '现在只回答新问题' });
      assert.doesNotMatch(contexts.at(-1), /读者半成品|列出两百条细节/);
      if (afterFirst) assert.match(contexts.at(-1), /已完成的原稿/);
      const calls = faux.state.callCount;
      events.length = 0;
      await assert.rejects(send(attempt), /读者、校对 尚未完成/);
      assert.deepEqual(events.filter(e => e.type === 'message').map(e => e.message), saved);
      assert.equal(faux.state.callCount, calls);
    }
  });

  await t.test('length cutoffs and provider errors stay in history, not the next prompt or another replay', async () => {
    for (const invalid of [
      fauxAssistantMessage('写到一半', { stopReason: 'length' }),
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Unsupported provider model' }),
    ]) {
      const attempt = { id, requestId: randomUUID(), groupRevision: initial.groupRevision, text: '这一轮回答不完整' };
      faux.setResponses([invalid, answer('不应调用')]);
      await assert.rejects(send(attempt), /尚未完成/);
      assert.equal(faux.getPendingResponseCount(), 1);
      await service.shutdownTemporaryChats();
      const saved = (await service.temporaryRead(id)).messages.slice(-2);
      assert.equal(saved.at(-1).stopReason, invalid.stopReason);
      events.length = 0;
      await assert.rejects(send(attempt), invalid.stopReason === 'error' ? /Unsupported provider model/ : /长度上限/);
      assert.deepEqual(events.filter(e => e.type === 'message').map(e => e.message), saved);
      faux.setResponses([answer('新的答复')]);
      await send({ ...attempt, requestId: randomUUID(), recipientIds: [first], text: '另一个问题' });
      assert.doesNotMatch(contexts.at(-1), /这一轮回答不完整|写到一半|Unsupported provider model/);
    }
  });

  await t.test('a failed model or protocol-only answer does not dispatch the next member or leak into another request', async () => {
    const { fauxToolCall } = await import('@earendil-works/pi-ai/providers/faux');
    for (const invalid of [
      fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Unsupported provider model' }),
      fauxAssistantMessage([fauxThinking('秘密推理')]),
      fauxAssistantMessage('<tool_calls:abc><tool_call:abc>read</tool_call:abc></tool_calls:abc>'),
      fauxAssistantMessage([fauxToolCall('read', { path: 'ignored' })], { stopReason: 'toolUse' }),
    ]) {
      const attempt = { id, requestId: randomUUID(), groupRevision: initial.groupRevision, text: '检查接力' };
      events.length = 0;
      faux.setResponses([invalid, answer('不应调用')]);
      await assert.rejects(send(attempt), /尚未完成/);
      await assert.rejects(send(attempt), /尚未完成/);
      assert.equal(faux.getPendingResponseCount(), 1);
      assert.doesNotMatch(JSON.stringify(events), /秘密推理|<tool_calls|ignored/);
    }
    const fresh = { id, requestId: randomUUID(), groupRevision: initial.groupRevision,
      recipientIds: [first, third], text: '按指定顺序继续' };
    faux.setResponses([answer('第一条'), answer('第二条')]);
    await send(fresh);
    assert.doesNotMatch(contexts.at(-1), /秘密推理|<tool_calls|ignored|Unsupported provider model|检查接力/);
    assert.match(contexts.at(-1), /新主笔.*第一条/);
    const saved = await service.temporaryRead(id);
    assert.deepEqual(saved.messages.slice(-2).map(message => message.chatSpeaker.id), [first, third]);
    assert.doesNotMatch(JSON.stringify(saved), /秘密推理|<tool_calls/);
  });

  await t.test('text-only switching uses answered image context even after a failed group turn and restart', async () => {
    const { id: chatId, group } = await chatGroupCreate({ memberIds: [first, second], settings: { modelMode: 'fixed', roomReadOnly: false } });
    const prompt = { id: chatId, groupRevision: group.revision, recipientIds: [first], text: '请描述图片', images: initial.images };
    const textOnly = { chatId, modelRef: faux.provider.id + '/text-only' };
    const followUp = () => send({ id: chatId, requestId: randomUUID(), modelRef: textOnly.modelRef,
      text: '继续写作', groupRevision: group.revision, recipientIds: [first] });
    const rejection = fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'Unsupported provider model' });
    faux.setResponses([rejection]);
    const firstAttempt = send({ ...prompt, requestId: randomUUID() });
    await assert.rejects(service.temporaryModel(textOnly), /当前消息带有图片/);
    await assert.rejects(firstAttempt, /尚未完成/);
    await service.shutdownTemporaryChats();
    assert.equal((await service.temporaryModel(textOnly)).supportsImages, false);
    faux.setResponses([answer('文字回答')]);
    await followUp();
    assert.doesNotMatch(contexts.at(-1), /请描述图片|aGVsbG8=/);
    // The failed question still belongs to the visible record.
    assert.equal((await service.temporaryRead(chatId)).messages[0].content[1].type, 'image');
    faux.setResponses([answer('有效图片回答'), rejection]);
    await assert.rejects(send({ ...prompt, modelRef, requestId: randomUUID(), recipientIds: [first, second] }), /尚未完成/);
    await service.shutdownTemporaryChats();
    const before = (await service.temporaryRead(chatId)).messages.length;
    await assert.rejects(service.temporaryModel(textOnly), /聊天记录中有图片/);
    await assert.rejects(followUp(), /聊天记录中有图片/);
    assert.equal((await service.temporaryRead(chatId)).messages.length, before);
  });
});
