'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chatDurable } = require('./helpers/chat-durable.cjs');

test('built-in names follow project and chat space terminology without renaming custom profiles', () => {
  const { normalizeToolProfile } = require('../../electron/main/domains/tools/tool-profiles.cjs');
  const { normalizeHarnessProfile } = require('../../electron/main/core/settings/harness.cjs');
  for (const [normalize, id, name, label] of [
    [normalizeToolProfile, 'main-default', '主对话默认工具', '项目空间默认工具'],
    [normalizeToolProfile, 'main-default', '项目线程默认工具', '项目空间默认工具'],
    [normalizeToolProfile, 'temporary-default', '临时对话默认工具', '聊天空间默认工具'],
    [normalizeToolProfile, 'room-default', '房间只读工具', '房间默认工具'],
    [normalizeHarnessProfile, 'studio-coding', 'Studio 编码基线', '项目空间基线'],
    [normalizeHarnessProfile, 'studio-temporary', '临时对话基线', '聊天空间基线'],
  ]) {
    assert.equal(normalize({ id, name }).name, label);
    assert.equal(normalize({ id: 'my-chat', name }).name, name);
    assert.equal(normalize({ id, name: '核对用' }).name, '核对用');
    assert.equal(normalize({ id, name: name + '副本' }).name, name + '副本');
  }
  const room = { id: 'room-default', name: '核对用', enabled: ['ls'],
    description: '单独 @ 一位 Bot 时可读取、搜索和列出文件，每次调用都需确认。' };
  const updated = normalizeToolProfile(room);
  assert.match(updated.description, /受限只读/);
  assert.equal(updated.name, room.name);
  assert.deepEqual(updated.enabled, room.enabled);
  assert.equal(normalizeToolProfile({ ...room, description: '仅列目录' }).description, '仅列目录');
  assert.equal(normalizeToolProfile({ ...room, id: 'custom' }).description, room.description);
});

test('ordinary and private chats persist intent and re-resolve inherited defaults at request time', async t => {
  const { service, db, modelRef, faux, fauxAssistantMessage } = await chatDurable(t);
  const { saveChatBot } = require('../../electron/main/domains/team/chat-bots.cjs');
  const { chatSettings } = require('../../electron/main/domains/temporary-chat/chat-settings.cjs');
  const { roomTool } = require('../../electron/main/domains/temporary-chat/chat-capabilities.cjs');
  const other = modelRef.split('/')[0] + '/text-only';
  const id = randomUUID();
  const botId = saveChatBot({ name: '校对', description: '检查数据' });
  const follow = { modelMode: 'follow' };
  const fixed = { modelMode: 'fixed' };
  const preview = params => service.temporaryModel({ chatId: id, botId, ...params });
  const send = params => service.temporaryPrompt(1, {
    id, botId, requestId: randomUUID(), text: '检查一行数据', ...params,
  }, () => {});
  assert.throws(() => chatSettings({ noTools: 1 }), /无效/);
  const disabled = chatSettings({ settings: { roomReadOnly: false } });
  assert.equal(disabled.roomReadOnly, false);
  assert.equal(chatSettings({ settings: { modelMode: 'follow' } }, { settings: disabled }).roomReadOnly, false);
  assert.throws(() => chatSettings({ settings: { roomReadOnly: 'true' } }), /无效/);
  assert.deepEqual(chatSettings({}, { modelRef }), fixed);
  assert.equal((await preview()).modelRef, modelRef);
  await service.setChatDefaultModel({ modelRef: other });
  assert.equal((await service.temporaryModel()).modelRef, other);
  assert.equal((await preview()).modelRef, other);
  assert.equal((await preview({ modelRef, settings: follow })).modelRef, other);
  assert.equal((await preview({ modelRef, settings: fixed })).modelRef, modelRef);
  await assert.rejects(service.setChatDefaultModel({ modelRef: 'removed/unknown' }), /不可用/);
  assert.equal(service.chatDefaultModel().modelRef, other);

  faux.setResponses(['一', '二', '三'].map(text => () => fauxAssistantMessage(text)));
  await send({ settings: { ...follow, memoryDisabled: true, alwaysAsk: true }, noTools: true });
  assert.equal(db.getTemporaryChat(id).modelRef, other);
  assert.deepEqual(db.getTemporaryChat(id).settings, { ...follow, memoryDisabled: true, alwaysAsk: true });
  await service.setChatDefaultModel({ modelRef: '' });
  assert.equal((await preview()).modelRef, modelRef);
  await service.temporarySetSettings({ id, settings: fixed, modelRef: other });
  await service.shutdownTemporaryChats();
  assert.equal((await preview()).modelRef, other);
  await send();
  assert.equal(db.getTemporaryChat(id).modelRef, other);
  await service.temporarySetSettings({ id, settings: follow });
  await send();
  assert.equal(db.getTemporaryChat(id).modelRef, modelRef);
  assert.deepEqual(db.getTemporaryChat(id).settings, follow);

  const entry = { extension: { name: 'studio-mcp:reader' }, tool: { name: 'info' } };
  const method = { name: 'info', server: 'reader', readOnlyHint: true };
  assert.equal(roomTool(entry, [method]), true);
  for (const override of [{ readOnlyHint: 'true' }, { server: 'other' }, { enabledOverride: false }, { exposure: 'hidden' }]) {
    assert.equal(roomTool(entry, [{ ...method, ...override }]), false);
  }
  assert.equal(roomTool({ ...entry, extension: { name: 'unrelated' }, tool: { name: 'read' } }, []), false);
});
