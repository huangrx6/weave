'use strict';

const { chatDurable } = require('./helpers/chat-durable.cjs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');

test('a Bot can switch providers inside one chat without changing its other conversations', async t => {
  const { service, models, faux, modelRef, db, fauxAssistantMessage } = await chatDurable(t);
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { fauxProvider } = await import('@earendil-works/pi-ai/providers/faux');
  const second = fauxProvider({ provider: 'second', api: 'second-faux', tokensPerSecond: 10000,
    models: [{ id: 'faux-1', input: ['text', 'image'] }] });
  models.setProvider(second.provider);
  const botId = saveChatBot({ name: '周报助手', description: '编辑周报', model: modelRef });
  const first = randomUUID();
  const other = randomUUID();
  const changed = 'second/faux-1';
  const preview = (chatId, options) => service.temporaryModel({ botId, chatId, ...options });
  const send = (id, text, options) => service.temporaryPrompt(1,
    { id, requestId: randomUUID(), botId, text, ...options }, () => {});
  faux.setResponses([() => fauxAssistantMessage('已记录'), () => fauxAssistantMessage('新主题')]);
  second.setResponses([() => fauxAssistantMessage('继续编辑'), () => fauxAssistantMessage('已确认')]);
  await send(first, '草稿');
  const original = db.getTemporaryChat(first);
  assert.equal(original.modelRef, modelRef);
  assert.equal((await preview(first, { modelRef: changed })).modelRef, changed);
  assert.equal((await preview(first)).modelRef, modelRef);
  await send(first, '请接着改', { modelRef: changed });
  assert.equal((await preview(first)).modelRef, changed);
  await send(first, '确认');
  assert.equal(db.getTemporaryChat(first).durableId, original.durableId);
  assert.equal((await service.temporaryRead(first)).messages.filter(m => m.role === 'assistant').length, 3);
  assert.equal((await preview(other)).modelRef, modelRef);
  await send(other, '新的一周');
  assert.equal(faux.state.callCount, 2);
  assert.equal(second.state.callCount, 2);
  assert.equal(db.getTemporaryChat(other).modelRef, modelRef);
  assert.equal((await preview(first)).modelRef, changed);
});
