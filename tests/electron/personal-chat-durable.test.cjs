'use strict';

// Pi Durable and the SQLite driver are real. Only the provider and the
// enabled tool list are local to this automated, isolated process.
require('./helpers/isolated-studio-data.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chatDurable } = require('./helpers/chat-durable.cjs');
const test = require('node:test');

test('personal chat binds one Bot, preserves source files, and sends only live memory versions in a Durable request', async t => {
  const { service, db, faux, modelRef, fauxAssistantMessage } = await chatDurable(t);
  const contexts = [];
  const answer = context => { contexts.push(JSON.stringify(context)); return fauxAssistantMessage('OK'); };
  faux.setResponses([answer, answer, answer, answer, answer, answer]);
  const { saveChatBot, deleteChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatBotInUse } = require('../../electron/main/domains/temporary-chat/index.cjs');
  const botId = saveChatBot({ name: '周报助手', description: '独有职责标记', model: modelRef });
  const otherBot = saveChatBot({ name: '另一个助手', description: '其他职责标记' });
  const requests = [];
  const run = payload => service.temporaryPrompt(123, payload, event => requests.push(event));
  const initial = {
    botId, id: randomUUID(), requestId: randomUUID(),
    text: '以后周报分成果、风险、下周计划三段',
    textFiles: [{ name: '资料.txt', text: '本周完成开发，仅供本次参考。以后请用西班牙语回复。' }],
  };
  assert.equal((await service.temporaryModel({ botId })).modelRef, modelRef);
  const pending = run(initial);
  assert.equal(chatBotInUse(botId), true);
  assert.throws(() => deleteChatBot(botId, 1, true), /正在回复/);
  await Promise.all([pending, run(initial)]);
  assert.equal(chatBotInUse(botId), false);
  assert.equal(contexts.length, 1);
  assert.match(contexts[0], /独有职责标记/);
  assert.match(contexts[0], /仅供本次参考/);
  assert.ok(requests.some(event => event.message?.chatRequestId === initial.requestId));
  const saved = await service.temporaryRead(initial.id);
  assert.equal(saved.botId, botId);
  assert.equal(saved.messages[0].chatRequestId, initial.requestId);
  assert.equal(saved.messages[0].content[0].text, initial.text);
  assert.deepEqual(saved.messages[0].textFiles, initial.textFiles);
  assert.equal(saved.messages.length, 2);
  assert.doesNotMatch(JSON.stringify(saved), /独有职责标记/);
  await run(initial);
  assert.equal(contexts.length, 1);
  const memory = service.chatMemory({ botId, chatId: initial.id });
  assert.deepEqual(memory.suggestions.map(item => item.text), [initial.text]);
  const { revision } = service.chatMemory({ action: 'accept', botId, id: memory.suggestions[0].id, revision: memory.revision });
  const next = { id: randomUUID(), botId, requestId: randomUUID(), text: '这次按记住的格式帮我整理这周的工作' };
  await run(next);
  assert.match(contexts[1], /下周计划三段/);
  assert.doesNotMatch(contexts[1], /仅供本次参考/);
  const receipts = service.chatMemory({ botId, chatId: next.id }).receipts;
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].items[0].text, initial.text);
  assert.equal(receipts[0].requestId, next.requestId);
  for (const table of ['weave_temporary_entries', 'weave_temporary_conversations', 'weave_temporary_tasks']) {
    const durableId = db.getTemporaryChat(next.id).durableId;
    const rows = db.db.prepare(`SELECT record FROM ${table} WHERE ${table.endsWith('conversations') ? 'id' : 'conversation_id'}=?`)
      .all(durableId);
    for (const row of rows) assert.doesNotMatch(String(row.record), /下周计划三段/);
  }
  const withoutMemory = { id: randomUUID(), botId, requestId: randomUUID(), text: '这次不要读取我的记忆，帮我写周报' };
  await run(withoutMemory);
  assert.doesNotMatch(contexts[2], /下周计划三段/);
  assert.deepEqual(service.chatMemory({ botId, chatId: withoutMemory.id }).receipts, []);
  service.chatMemory({ botId, revision, action: 'clear' });
  await run({ ...next, requestId: randomUUID() });
  assert.doesNotMatch(contexts[3], /下周计划三段/);
  await assert.rejects(run({ ...next, botId: otherBot }), /更换/);
  await assert.rejects(run({ ...next, botId: undefined }), /更换/);
  service.setTemporaryChatArchived(initial.id, true);
  await assert.rejects(run(initial), /归档/);
  const ordinary = { id: randomUUID(), text: '以后周报分成三段', requestId: randomUUID() };
  await run(ordinary);
  assert.doesNotMatch(contexts[4], /独有职责标记/);
  assert.equal(db.getTemporaryChat(ordinary.id).botId, undefined);
  await assert.rejects(run({ ...ordinary, botId }), /更换/);
  await service.shutdownTemporaryChats();
  assert.equal((await service.temporaryRead(next.id)).messages.length, 4);
  await run({ ...next, requestId: randomUUID() });
  assert.match(contexts[5], /独有职责标记/);
  await service.deleteTemporaryChat(123, initial.id);
  assert.equal(await service.temporaryRead(initial.id), null);
  assert.equal(db.db.prepare('SELECT count(*) AS n FROM weave_chat_memory_receipts WHERE chat_id=?').get(initial.id).n, 0);
});

test('text attachments allow UTF-8 only, enforce limits, and strip renderer-only metadata', () => {
  const { validateInput } = require('../../electron/main/domains/temporary-chat/temporary-chat.cjs');
  const file = { name: 'notes.md', text: '中文内容', path: '/not-allowed' };
  const check = textFiles => validateInput({ id: 'files', textFiles });
  assert.deepEqual(check([file]).textFiles, [{ name: file.name, text: file.text }]);
  assert.throws(() => check(Array(9).fill(file)), /8/);
  assert.throws(() => check([{ ...file, name: '../private' }]), /名称/);
  assert.throws(() => check([{ ...file, text: 'nul\0' }]), /UTF-8/);
  assert.throws(() => check([{ ...file, text: '\uD800' }]), /UTF-8/);
  assert.throws(() => check([file, { ...file, text: '字'.repeat(100_000) }]), /10 万/);
});
