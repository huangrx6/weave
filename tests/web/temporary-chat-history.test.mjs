import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmptyModelSelection } from '../../web/src/types/model-types.ts';
import {
  addTemporaryImages, evictTemporaryChat, loadTemporaryRecord, peekTemporary, prepareTemporaryHistory,
  readChatModel, retainTemporaryCanvas, sendTemporary, temporaryState, updateTemporary,
} from '../../web/src/features/temporary-chat/temporary-chat-store.ts';

const selection = {...createEmptyModelSelection(), modelRef: 'demo/model'};
const stored = {
  modelRef: 'demo/old', thinkingLevel: 'high',
  messages: [{role: 'user', timestamp: 12, content: [{type: 'text', text: '第一条消息'}]}],
};

test('unavailable Bot and saved models offer a local switch until the catalog is empty', async () => {
  const requests = [];
  let available = true;
  globalThis.window = { piApi: {
    temporaryModel: async request => { requests.push(request); throw Error('模型不可用'); },
    models: async () => ({ models: available ? [{ id: selection.modelRef }] : [] }),
  }};
  const bot = await readChatModel('new-chat', 'assistant');
  assert.equal(bot.needsModelSetup, false);
  assert.equal(bot.selection.unavailable, true);
  assert.deepEqual(requests[0], { chatId: 'new-chat', botId: 'assistant' });
  available = false;
  const old = await readChatModel('history', 'assistant', stored);
  assert.equal(old.needsModelSetup, true);
  assert.equal(old.selection.modelRef, stored.modelRef);
  assert.deepEqual(requests[1], { chatId: 'history', botId: 'assistant',
    modelRef: stored.modelRef, thinkingLevel: stored.thinkingLevel });
  window.piApi.temporaryModel = async () => selection;
  const restored = await readChatModel('new-chat', 'assistant', bot.selection);
  assert.equal(restored.needsModelSetup, false);
  assert.equal(restored.selection, selection);
});

test('following a room member ignores the last delivered model and effort while forwarding the current audience', async () => {
  const requests = [];
  globalThis.window = { piApi: { temporaryModel: async request => { requests.push(request); return selection; } } };
  const settings = { modelMode: 'follow', roomReadOnly: true };
  const current = await readChatModel('room', undefined, { ...stored, settings }, ['editor']);
  assert.deepEqual(requests[0], { chatId: 'room', botId: undefined, settings, recipientIds: ['editor'] });
  assert.equal(current.selection, selection);
});

test('restoring temporary history can retry and display messages when the saved model is unavailable', async () => {
  const id = 'retry-history';
  let failRead = true;
  globalThis.window = { piApi: {
    onTemporary: () => () => {},
    temporaryRead: async () => {
      if (failRead) throw Error('读取失败');
      return stored;
    },
    temporaryModel: async () => { throw Error('模型已移除'); },
    temporaryClose: async () => {},
  }};
  const leave = retainTemporaryCanvas(id);
  prepareTemporaryHistory(id);
  temporaryState(id, selection);
  updateTemporary(id, {draft: '恢复期间的发送请求'});
  await sendTemporary(id);
  assert.equal(peekTemporary(id).messages.length, 0);
  await loadTemporaryRecord(id);
  assert.equal(peekTemporary(id).historyStatus, 'failed');
  failRead = false;
  updateTemporary(id, {historyStatus:'loading'});
  await loadTemporaryRecord(id);
  const chat = peekTemporary(id);
  assert.equal(chat.historyStatus, 'ready');
  assert.deepEqual(chat.messages, stored.messages);
  assert.equal(chat.selection.modelRef, stored.modelRef);
  assert.equal(chat.selection.unavailable, true);
  updateTemporary(id, {draft: ''});
  leave();
});

test('leaving the conversation keeps a running reply alive until it finishes', async () => {
  const id = 'shared-view';
  const closed = [];
  const reply = Promise.withResolvers();
  globalThis.window = { piApi: {
    onTemporary: () => () => {},
    temporaryPrompt: () => reply.promise,
    temporaryClose: async id => { closed.push(id); },
  }};
  const leave = retainTemporaryCanvas(id);
  temporaryState(id, selection);
  updateTemporary(id, {draft: '请继续'});
  const sending = sendTemporary(id);
  assert.equal(peekTemporary(id).busy, true);
  leave();
  await Promise.resolve();
  assert.deepEqual(closed, []);
  reply.resolve({ok: true});
  await sending;
  assert.deepEqual(closed, [id]);
  assert.equal(peekTemporary(id), undefined);
});

test('a late read from a closed view cannot overwrite a reopened chat', async () => {
  const id = 'late-read';
  const pending = Promise.withResolvers();
  globalThis.window = { piApi: {
    onTemporary: () => () => {},
    temporaryRead: () => pending.promise,
    temporaryModel: async () => selection,
    temporaryClose: async () => {},
  }};
  const leave = retainTemporaryCanvas(id);
  prepareTemporaryHistory(id);
  temporaryState(id, selection);
  const reading = loadTemporaryRecord(id);
  leave();
  await Promise.resolve();
  const leaveAgain = retainTemporaryCanvas(id);
  temporaryState(id, selection);
  pending.resolve(stored);
  await reading;
  assert.deepEqual(peekTemporary(id).messages, []);
  leaveAgain();
});

test('pending images block partial sends and cannot cross a deleted draft', async t => {
  const id = 'import-images';
  const model = { ...selection, supportsImages: true };
  let attempts = 0, complete;
  globalThis.window = { piApi: {
    onTemporary: () => () => {},
    temporaryPrompt: async () => { attempts++; },
    temporaryClose: async () => {},
  }};
  const previous = globalThis.FileReader;
  globalThis.FileReader = class {
    readAsDataURL() {
      complete = () => {
        this.result = 'data:image/png;base64,YQ==';
        this.onload();
      };
    }
  };
  t.after(() => {
    if (previous) globalThis.FileReader = previous;
    else delete globalThis.FileReader;
  });
  const leave = retainTemporaryCanvas(id);
  temporaryState(id, model);
  updateTemporary(id, { draft: '不要只发送文字' });
  const importing = addTemporaryImages(id, [new File(['a'], 'image.png', { type: 'image/png' })]);
  await sendTemporary(id);
  assert.equal(attempts, 0);
  assert.equal(peekTemporary(id).draft, '不要只发送文字');
  evictTemporaryChat(id);
  const reopened = temporaryState(id, model);
  complete();
  await importing;
  assert.equal(peekTemporary(id), reopened);
  assert.deepEqual(reopened.images, []);
  leave();
});
