'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { chatDurable } = require('./helpers/chat-durable.cjs');

test('manual compaction uses chat storage, serializes work and keeps public room history', async t => {
  const { service, faux, fauxAssistantMessage, fauxThinking, fauxText } = await chatDurable(t);
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatGroupCreate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const botId = saveChatBot({ name: '作者', description: '私聊指令标识' });
  const other = saveChatBot({ name: '读者', description: '读者指令标识' });
  const room = await chatGroupCreate({ memberIds: [botId, other] });
  const compact = id => service.temporaryCompact(42, id);
  await assert.rejects(compact('unknown'), /未找到/);
  for (const target of [{ id: randomUUID() }, { id: randomUUID(), botId },
    { id: room.id, groupRevision: room.group.revision, recipientIds: [botId] }]) {
    const { id } = target;
    const seen = [];
    const reply = context => {
      seen.push(JSON.stringify(context));
      return fauxAssistantMessage([fauxThinking('私密思考'), fauxText('公开回答')]);
    };
    faux.setResponses([reply, reply, context => {
      seen.push(JSON.stringify(context));
      return fauxAssistantMessage('已压缩的概要');
    }, reply]);
    const send = text => service.temporaryPrompt(42, { ...target, requestId: randomUUID(), text }, () => {});
    await send('第一轮内容');
    assert.equal(await compact(id), 'skipped');
    await send('第二轮内容' + 'a'.repeat(92000));
    const task = compact(id);
    await assert.rejects(compact(id), /等待/);
    await assert.rejects(send('冲突'), /等待/);
    assert.equal(await task, 'completed');
    assert.equal((await service.temporaryRead(id)).messages.length, 4);
    assert.match(seen[2], /第一轮内容/);
    assert.doesNotMatch(seen[2], /私密思考|指令标识/);
    if (target.groupRevision) assert.match(seen[2], /群成员/);
    await send('继续');
    assert.match(seen[3], /已压缩的概要/);
    service.setTemporaryChatArchived(id, true);
    await assert.rejects(compact(id), /归档/);
  }
});

test('room summarization excludes tool steps and declines without a live room binding', async () => {
  const { roomCompactionExtension } = require('../../electron/main/domains/temporary-chat/chat-compaction.cjs');
  const bindings = new Map();
  const extension = roomCompactionExtension({
    defineExtension: value => value, hook: (_, handlers) => handlers,
  }, { getExtension: () => ({ enabled: false }) }, bindings);
  const api = { conversationId: 'room', now: Date.now };
  const text = text => ({ type: 'text', text });
  const input = { messages: [
    { role: 'system', content: 'internal instructions' },
    { role: 'user', content: [text('公开问题'), { type: 'image', data: 'private bytes' }] },
    { role: 'assistant', stopReason: 'toolUse', content: [
      text('internal step'), { type: 'toolCall', id: 'read', arguments: { path: 'private' } },
    ] },
    { role: 'toolResult', toolCallId: 'read', content: [text('internal data')] },
    { role: 'assistant', stopReason: 'stop', content: [{ type: 'thinking', thinking: 'internal' }, text('公开回答')] },
  ] };
  const summarize = () => extension.hooks[0].beforeCompact(input, api, {});
  assert.deepEqual(await summarize(), { kind: 'decline' });
  bindings.set('room', {
    signal: new AbortController().signal, assertCurrent() {},
    models: { async completeSimple(_, request, options) {
      assert.equal(options.disableContinuation, true);
      assert.deepEqual(JSON.parse(request.messages[0].content), [
        { role: 'user', text: '公开问题' }, { role: 'assistant', text: '公开回答' },
      ]);
      return { stopReason: 'stop', content: [text('摘要')] };
    } },
  });
  assert.deepEqual(await summarize(), { kind: 'summary', summary: '摘要' });
});
