import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyModelSelection } from '../../web/src/types/model-types.ts';
import {
  addTemporaryImages, appendTemporaryReference, chatResourceRequest, getChatDrafts, evictTemporaryChat, loadTemporaryRecord, peekTemporary,
  prepareTemporaryHistory, retainTemporaryCanvas, saveChatSettings, selectChatModel, sendTemporary, subscribeTemporaryHistory, temporaryState, updateTemporary,
} from '../../web/src/features/temporary-chat/temporary-chat-store.ts';

const model = { ...createEmptyModelSelection(), modelRef: 'model/demo', supportsImages: false };
let dispatch;
const api = {
  onTemporary: listen => { dispatch = listen; return () => {}; },
  temporaryClose: async () => {},
  temporaryModel: async () => model,
};
globalThis.window = { piApi: api };

function chat(t, id, patch = {}) {
  const leave = retainTemporaryCanvas(id);
  temporaryState(id, model);
  updateTemporary(id, patch);
  t.after(() => { leave(); evictTemporaryChat(id); });
  return leave;
}

test('pin changes refresh only the sidebar and preserve active and unloaded chat state', t => {
  const id = 'pin-draft';
  chat(t, id, { draft: '下周再跟进', busy: true, run: 2 });
  const before = peekTemporary(id);
  let changes = 0;
  t.after(subscribeTemporaryHistory(() => { changes++; }));
  dispatch({ id, type: 'pin', pinnedAt: 123 });
  dispatch({ id, type: 'pin' });
  dispatch({ id: 'not-loaded', type: 'pin', pinnedAt: 456 });
  assert.equal(changes, 3);
  assert.equal(peekTemporary(id), before);
  assert.equal(peekTemporary('not-loaded'), undefined);
});

function record(input, timestamp, role = 'user', stopReason) {
  const chatRequestId = role === 'user' ? input.requestId : undefined;
  dispatch({ id: input.id, type: 'message', message: {
    timestamp, role, stopReason, chatRequestId, content: [{ type: 'text', text: input.text }],
  } });
}

test('appending a reference preserves draft resources and hides tokens in the sidebar', t => {
  const id = 'quick-link';
  appendTemporaryReference(id, '我的草稿');
  t.after(() => evictTemporaryChat(id));
  const plugins = [{ id: 'guide', name: '指南' }];
  updateTemporary(id, { mountedPlugins: plugins, autoSubmit: true });
  appendTemporaryReference(id, 'sk-abcdef123456789');
  assert.equal(peekTemporary(id).draft, '我的草稿\n\nsk-abcdef123456789');
  assert.equal(peekTemporary(id).autoSubmit, false);
  assert.deepEqual(peekTemporary(id).mountedPlugins, plugins);
  assert.doesNotMatch(getChatDrafts().find(row => row.id === id).label, /sk-abcdef/);
});

test('an ordinary question never carries a Bot and sending a text file works with a text-only model', async t => {
  const id = 'ordinary';
  const leave = chat(t, id);
  await addTemporaryImages(id, [new File(['本周整理'], '周报.md')]);
  leave();
  await Promise.resolve();
  assert.deepEqual(getChatDrafts().map(draft => draft.id), [id]);
  let input;
  api.temporaryPrompt = async payload => { input = payload; record(input, 100); };
  await sendTemporary(id);
  assert.equal('botId' in input, false);
  assert.ok(input.requestId);
  assert.deepEqual(input.textFiles, [{ name: '周报.md', text: '本周整理' }]);
  assert.deepEqual(getChatDrafts(), []);
  assert.equal(peekTemporary(id).messages.length, 1);
});

test('one-turn restrictions survive a rejected send, then clear on admission without changing the chat settings', async t => {
  const id = 'one-turn-tools';
  chat(t, id, { draft: '核对内容', botId: 'editor', noTools: true });
  const settings = { modelMode: 'follow', memoryDisabled: true, alwaysAsk: true };
  await saveChatSettings(id, settings);
  const prompts = [];
  api.temporaryPrompt = async payload => {
    prompts.push(payload);
    if (prompts.length === 1) throw Error('未受理');
    record(payload, prompts.length);
    return { ok: true };
  };
  await sendTemporary(id);
  assert.equal(peekTemporary(id).noTools, true);
  await sendTemporary(id);
  assert.equal(peekTemporary(id).noTools, undefined);
  updateTemporary(id, { draft: '继续' });
  await sendTemporary(id);
  assert.deepEqual(prompts.map(p => p.noTools), [true, true, undefined]);
  assert.deepEqual(prompts.map(p => p.settings), [settings, settings, settings]);
  assert.equal(prompts[0].requestId, prompts[1].requestId);
});

test('a saved room persists fixed and follow choices separately and a failed preference save never changes the current choice', async t => {
  const id = 'room-model-settings';
  chat(t, id, { group: { revision: 1, members: [{ id: 'a' }, { id: 'b' }] } });
  const saved = [];
  t.after(() => { delete api.temporarySetSettings; });
  api.temporarySetSettings = async input => {
    saved.push(input);
    if (saved.length === 3) throw Error('设置已变化');
    return { id, settings: input.settings };
  };
  const fixed = { modelMode: 'fixed', roomReadOnly: true };
  const follow = { modelMode: 'follow', roomReadOnly: true };
  await saveChatSettings(id, fixed, { ...model, modelRef: 'org/fixed', thinkingLevel: 'high' });
  assert.deepEqual(saved[0], { id, settings: fixed, modelRef: 'org/fixed', thinkingLevel: 'high' });
  await saveChatSettings(id, follow, model);
  assert.deepEqual(saved[1], { id, settings: follow });
  await assert.rejects(saveChatSettings(id, { ...follow, roomReadOnly: false }), /设置已变化/);
  assert.deepEqual(peekTemporary(id).settings, follow);
  assert.equal(peekTemporary(id).savingSettings, false);
  assert.equal(peekTemporary(id).selection.modelRef, model.modelRef);
});

test('preview names only plugin IDs, observes draft restrictions, and distinguishes a discussion from one addressee', t => {
  const id = 'preview-params';
  chat(t, id, { botId: 'editor', mountedPlugins: [{ id: 'notes', name: '笔记', iconDataUrl: 'icon' }] });
  const draft = { modelMode: 'follow', mcpDisabled: true };
  const request = chatResourceRequest(id, peekTemporary(id), draft);
  assert.deepEqual(request.mountedPlugins, ['notes']);
  assert.equal(request.settings, draft);
  assert.equal(peekTemporary(id).settings.mcpDisabled, undefined);
  const room = 'preview-room';
  chat(t, room, { group: { revision: 1, members: [{ id: 'a' }, { id: 'b' }] }, settings: { roomReadOnly: true } });
  assert.equal(chatResourceRequest(room, peekTemporary(room)).discussion, true);
  updateTemporary(room, { recipientIds: ['a'], noTools: true });
  const one = chatResourceRequest(room, peekTemporary(room));
  assert.deepEqual(one.recipientIds, ['a']);
  assert.equal(one.discussion, false);
  assert.equal(one.noTools, true);
});

test('mixed uploads retain valid files and name the failed file without dropping the draft', async t => {
  const id = 'invalid';
  chat(t, id, { draft: '别丢' });
  for (const file of [
    new File([Uint8Array.of(255)], 'binary.txt'),
    new File(['a\0b'], 'binary.docx'),
    new File(['x'.repeat(100_001)], 'huge.md'),
    new File(['a'], '../secret.txt'),
  ]) {
    updateTemporary(id, { textFiles: [] });
    await addTemporaryImages(id, [new File(['valid'], 'one.md'), file]);
    assert.deepEqual(peekTemporary(id).textFiles, [{ name: 'one.md', text: 'valid' }]);
    assert.ok(peekTemporary(id).error.includes(file.name));
    assert.equal(peekTemporary(id).draft, '别丢');
  }
});

test('documents can be prepared before selecting a model but cannot be submitted yet', async t => {
  const id = 'offline-draft';
  chat(t, id, { selection: createEmptyModelSelection() });
  await addTemporaryImages(id, [new File(['资料'], '计划.md')]);
  assert.deepEqual(peekTemporary(id).textFiles, [{ name: '计划.md', text: '资料' }]);
  await sendTemporary(id);
  assert.equal(peekTemporary(id).textFiles.length, 1);
});

test('one chat may wait for its own answer while another Bot runs concurrently', async t => {
  const first = 'writer-june', second = 'reviewer-june';
  const leave = chat(t, first, { botId: 'writer', draft: '起草' });
  chat(t, second, { botId: 'reviewer', draft: '阅读' });
  const started = [], gate = Promise.withResolvers();
  const release = Promise.withResolvers();
  api.temporaryPrompt = async payload => {
    started.push(payload);
    const n = started.length;
    record(payload, n * 10);
    if (n === 1) await gate.promise;
    if (n === 3) await release.promise;
    record(payload, n * 10 + 1, 'assistant', 'stop');
  };
  const sending = sendTemporary(first);
  await sendTemporary(first);
  updateTemporary(first, { draft: '再简练一些' });
  updateTemporary(first, { queued: true });
  leave();
  await sendTemporary(second);
  assert.deepEqual(started.map(input => input.botId), ['writer', 'reviewer']);
  assert.equal(peekTemporary(second).busy, false);
  assert.equal(peekTemporary(first).busy, true);
  gate.resolve();
  await sending;
  assert.deepEqual(started.map(input => input.text), ['起草', '阅读', '再简练一些']);
  assert.equal(started[2].id, first);
  assert.equal(started[2].botId, 'writer');
  assert.notEqual(started[2].requestId, started[0].requestId);
  assert.equal(peekTemporary(first).busy, true);
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(peekTemporary(first), undefined);
});

test('stopping, failing, editing or changing a model never submits the queued draft', async t => {
  for (const change of ['error', 'aborted', 'draft', 'selection']) {
    const id = 'branch-' + change;
    chat(t, id, { botId: 'writer', draft: '本周进展' });
    const gate = Promise.withResolvers();
    let attempts = 0;
    api.temporaryPrompt = async payload => {
      attempts++;
      record(payload, 11);
      await gate.promise;
      record(payload, 12, 'assistant', change === 'aborted' ? 'aborted' : 'stop');
      if (change === 'error') throw new Error('模型离线');
    };
    const send = sendTemporary(id);
    updateTemporary(id, { draft: '下一条' });
    updateTemporary(id, { queued: true });
    if (change === 'draft') updateTemporary(id, { draft: '重写' });
    if (change === 'selection') updateTemporary(id, { selection: { ...model, modelRef: 'other' } });
    gate.resolve();
    await send;
    assert.equal(attempts, 1);
    assert.equal(peekTemporary(id).queued, false);
    assert.equal(peekTemporary(id).draft, change === 'draft' ? '重写' : '下一条');
    assert.equal(peekTemporary(id).messages[0].content[0].text, '本周进展');
  }
});

test('before admission, retries are idempotent until the draft is edited', async t => {
  const id = 'retry';
  chat(t, id, { botId: 'weekly', draft: '请润色' });
  const inputs = [];
  api.temporaryPrompt = async input => { inputs.push(input); throw new Error('未送达'); };
  await sendTemporary(id);
  assert.equal(peekTemporary(id).messages.length, 0);
  assert.equal(peekTemporary(id).draft, '请润色');
  await sendTemporary(id);
  updateTemporary(id, { draft: '无需润色' });
  await sendTemporary(id);
  assert.equal(inputs[0].requestId, inputs[1].requestId);
  assert.notEqual(inputs[2].requestId, inputs[1].requestId);
});

test('a pending failure preserves both the failed message and a new draft', async t => {
  const id = 'retry-and-edit';
  chat(t, id, { draft: '第一条', textFiles: [{ name: 'first.txt', text: 'one' }] });
  const gate = Promise.withResolvers();
  api.temporaryPrompt = async () => gate.promise;
  const send = sendTemporary(id);
  updateTemporary(id, { draft: '第二条', textFiles: [{ name: 'second.txt', text: 'two' }] });
  gate.reject(new Error('请求失败'));
  await send;
  const { draft, failedDraft, textFiles } = peekTemporary(id);
  assert.equal(draft, '第二条');
  assert.equal(textFiles[0].text, 'two');
  assert.equal(failedDraft.draft, '第一条');
  assert.equal(failedDraft.textFiles[0].text, 'one');
  await sendTemporary(id);
  assert.equal(peekTemporary(id).failedDraft, failedDraft, 'Do not overwrite a failed draft with a second failure');
  assert.equal(peekTemporary(id).draft, '第二条');
});

test('an out-of-order acknowledgement for another request cannot consume this draft', async t => {
  const id = 'old-ack';
  chat(t, id, { draft: '本周小结' });
  api.temporaryPrompt = async () => {
    record({ id, text: '上周小结', requestId: 'last-week' }, 111);
    throw new Error('未发送');
  };
  await sendTemporary(id);
  assert.equal(peekTemporary(id).draft, '本周小结');
  assert.deepEqual(peekTemporary(id).messages.map(message => message.chatRequestId), ['last-week']);
});

test('a selected model survives leaving the transcript, and a later selection survives an in-flight reply', async t => {
  const id = 'weekly-model';
  let leave = chat(t, id, { botId: 'weekly', messages: [{ role: 'user', timestamp: 111, content: [] }] });
  const originalModel = api.temporaryModel;
  t.after(() => { api.temporaryModel = originalModel; });
  api.temporaryRead = async () => ({
    id, botId: 'weekly', messages: [{ role: 'user', timestamp: 111, content: [] }], modelRef: model.modelRef,
  });
  api.temporaryModel = async input => ({ ...model, ...input });
  async function reopen() {
    leave();
    await Promise.resolve();
    assert.equal(peekTemporary(id), undefined);
    prepareTemporaryHistory(id);
    leave = chat(t, id);
    await loadTemporaryRecord(id);
    return peekTemporary(id).selection.modelRef;
  }
  selectChatModel(id, { ...model, modelRef: 'new/one' });
  assert.equal(await reopen(), 'new/one');
  const gate = Promise.withResolvers();
  api.temporaryPrompt = async input => {
    assert.equal(input.modelRef, 'new/one');
    record(input, 112);
    await gate.promise;
    record(input, 113, 'assistant', 'stop');
  };
  updateTemporary(id, { draft: '第一周' });
  const send = sendTemporary(id);
  selectChatModel(id, { ...model, modelRef: 'new/two' });
  gate.resolve();
  await send;
  assert.equal(await reopen(), 'new/two');
  evictTemporaryChat(id);
  assert.equal(await reopen(), model.modelRef, 'Deleted chats never leave overrides behind');
});

test('archive and missing Bot state restore read-only history, keeping ownership on subsequent restore', async t => {
  const id = 'read-only';
  prepareTemporaryHistory(id);
  chat(t, id);
  const inputs = [];
  api.temporaryRead = async () => ({
    id, botId: 'weekly', botMissing: true, archived: true, messages: [], modelRef: model.modelRef,
  });
  api.temporaryPrompt = async payload => { inputs.push(payload); };
  await loadTemporaryRecord(id);
  updateTemporary(id, { draft: '归档后不能发送' });
  await sendTemporary(id);
  updateTemporary(id, { archived: false });
  await sendTemporary(id);
  assert.deepEqual(inputs, []);
  updateTemporary(id, { botMissing: false });
  await sendTemporary(id);
  assert.equal(inputs[0].botId, 'weekly');
});
