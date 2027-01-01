'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('a group reply references one verified public excerpt from its own Durable history', async t => {
  const { service, faux, fauxAssistantMessage, fauxThinking, fauxText } = await chatDurable(t, { groupOnly: true });
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatGroupCreate, chatGroupUpdate } = require('../../electron/main/domains/temporary-chat/chat-groups.cjs');
  const first = saveChatBot({ name: '主笔', description: '整理材料' });
  const second = saveChatBot({ name: '责编', description: '提出建议', instructions: '责编内部指令' });
  const third = saveChatBot({ name: '读者', description: '理解文章' });
  const group = await chatGroupCreate({ memberIds: [first, second], settings: { roomReadOnly: false } });
  const other = await chatGroupCreate({ memberIds: [first, second], settings: { roomReadOnly: false } });
  const id = group.id;
  const events = [];
  const contexts = [];
  const send = payload => service.temporaryPrompt(42, payload, e => {
    if (e.type === 'message' && !e.message.streaming) events.push(e.message);
  });
  const input = { id, requestId: randomUUID(), groupRevision: group.group.revision,
    text: '本周收到 12 条建议，请整理。', textFiles: [{ name: '摘录.txt', text: '附件中的文字' }] };
  const answer = text => request => {
    contexts.push(JSON.stringify(request));
    return fauxAssistantMessage([fauxThinking('隐藏的过程'), fauxText(text)]);
  };
  const long = '🦊'.repeat(2001);
  faux.setResponses([answer('一段很长的内容' + long), answer('<think>内部草稿</think>群成员 “责编” 的回答：先核实\n\n   反馈范围。')]);
  await send(input);
  assert.doesNotMatch(JSON.stringify(events), /内部草稿/);
  const quote = { requestId: input.requestId, speakerId: second, text: '先核实\n\n   反馈范围' };
  const reply = { id, requestId: randomUUID(), groupRevision: group.group.revision, chatQuote: quote, text: '可以举个例子吗？' };

  await t.test('reject invalid routes, untrusted fragments, hidden content and attachments before another generation', async () => {
    await assert.rejects(send({ ...reply, id: other.id }), /本房间/);
    await assert.rejects(send({ ...reply, id: randomUUID(), groupRevision: undefined }), /房间/);
    for (const chatQuote of [
      null, {}, { ...quote, requestId: 'group:' + input.requestId + ':1' }, { ...quote, requestId: randomUUID() },
      { ...quote, speakerId: null }, { ...quote, speakerId: first }, { ...quote, speakerId: third },
      { ...quote, text: '  ' }, { ...quote, text: '先核实 反馈范围' }, { ...quote, text: '先核实范围' },
      { ...quote, text: '群成员 “责编” 的回答' },
      { ...quote, text: '隐藏的过程' }, { ...quote, text: '内部草稿' }, { ...quote, text: '责编内部指令' }, { ...quote, text: '轮到你发言' },
      { ...quote, text: long, speakerId: first }, { requestId: input.requestId, text: '附件中的文字' },
    ]) await assert.rejects(send({ ...reply, chatQuote }), /引用|本房间/);
    assert.equal(faux.state.callCount, 2);
    assert.equal((await service.temporaryRead(id)).messages.length, 3);
  });

  await t.test('removed authors remain referenceable, with original labels and no new privileges', async () => {
    const changed = chatGroupUpdate({ id, revision: group.group.revision, memberIds: [third, first] });
    reply.groupRevision = changed.group.revision;
    await service.shutdownTemporaryChats();
    events.length = 0;
    faux.setResponses([answer('先界定哪些建议已核实'), answer('我同意读者的意见')]);
    await send({ ...reply, chatQuote: { ...quote, speakerName: '伪造署名', extra: '私密备注' } });
    assert.equal(events.length, 3);
    assert.deepEqual(events[0].chatQuote, { ...quote, speakerName: '责编' });
    assert.deepEqual(events[0].content, [{ type: 'text', text: reply.text }]);
    assert.deepEqual(events.slice(1).map(m => m.chatSpeaker.id), [third, first]);
    for (const context of contexts.slice(-2)) {
      assert.match(context, /用户引用了本房间.*群成员 责编.*先核实.*反馈范围.*可以举个例子吗/);
      assert.doesNotMatch(context, /伪造署名|私密备注|隐藏的过程|内部草稿|责编内部指令/);
      assert.equal(context.match(/用户引用了本房间/gu).length, 1);
    }
    await service.shutdownTemporaryChats();
    const saved = await service.temporaryRead(id);
    assert.deepEqual(saved.messages.slice(-3), events);
    events.length = 0;
    await send(reply);
    assert.deepEqual(events, saved.messages.slice(-3));
    assert.equal(faux.state.callCount, 4);
  });

  await t.test('a user quote includes only display text, never nested quotes or metadata', async () => {
    const chatQuote = { requestId: reply.requestId, text: '举个例子' };
    const next = { ...reply, requestId: randomUUID(), recipientIds: [first], chatQuote };
    await assert.rejects(send({ ...next, chatQuote: { ...chatQuote, text: quote.text } }), /本房间/);
    faux.setResponses([answer('补充一个例子')]);
    await send(next);
    const saved = await service.temporaryRead(id);
    assert.deepEqual(saved.messages.at(-2).chatQuote, chatQuote);
    assert.match(contexts.at(-1), /作者.*用户.*原文.*举个例子/);
  });

  await t.test('the limit counts Unicode code points and a truncated answer cannot become a quote', async () => {
    const chatQuote = { requestId: input.requestId, speakerId: first, text: long.slice(0, 4000) };
    const next = { ...reply, requestId: randomUUID(), recipientIds: [first], chatQuote };
    faux.setResponses([fauxAssistantMessage('未完成的回答', { stopReason: 'length' })]);
    await assert.rejects(send(next), /长度上限/);
    assert.deepEqual((await service.temporaryRead(id)).messages.at(-2).chatQuote, { ...chatQuote, speakerName: '主笔' });
    await assert.rejects(send({ ...next, requestId: randomUUID(),
      chatQuote: { requestId: next.requestId, speakerId: first, text: '未完成的回答' } }), /本房间/);
  });
});
