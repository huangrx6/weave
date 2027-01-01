import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyModelSelection } from '../../web/src/types/model-types.ts';
import { flushChatDrafts, restoreChatDraft, snapshotChatDraft } from '../../web/src/features/temporary-chat/chat-draft-storage.ts';
import {
  canSendChat, evictTemporaryChat, loadTemporaryRecord, peekTemporary, recoverChatDrafts, sendTemporary,
  setGroupQuote, stopTemporarySend, switchChatDraft, temporaryState, updateTemporary,
} from '../../web/src/features/temporary-chat/temporary-chat-store.ts';

// Control the commit boundary, including stop/abort before a prompt can reach IPC.
const disk = new Map();
let holdCommit;
globalThis.IDBKeyRange = { bound: () => undefined };
globalThis.indexedDB = {
  open() {
    const request = { result: {
      transaction(_, mode) {
        const changes = [];
        const tx = { objectStore: () => ({
          getAllKeys: () => ({ result: [...disk.keys()] }),
          getAll: () => ({ result: structuredClone([...disk.values()]) }),
          put: (row, key) => changes.push(() => disk.set(key, structuredClone(row))),
          delete: key => changes.push(() => disk.delete(key)),
        }) };
        const commit = () => { changes.forEach(change => change()); tx.oncomplete(); };
        if (mode === 'readwrite' && holdCommit) holdCommit.resolve({ commit, abort: () => tx.onabort() });
        else queueMicrotask(commit);
        return tx;
      },
    } };
    queueMicrotask(() => request.onsuccess());
    return request;
  },
};
const model = { ...createEmptyModelSelection(), modelRef: 'demo/chat', supportsImages: true };
const group = { revision: 2, members: [{ id: 'a', name: '编辑' }, { id: 'b', name: '策划' }] };
const empty = { draft: '', images: [], textFiles: [] };
const first = {
  draft: '初稿', images: [{ id: 'img', name: '原图.png', mimeType: 'image/png', data: 'b2s=' }],
  textFiles: [{ name: '材料.txt', text: '初稿附件' }],
};
const quote = { requestId: 'q', speakerId: 'b', text: '策划原文' };
const storage = new Map();
let emit;
const api = { onTemporary: fn => { emit = fn; }, temporaryModel: async () => model };
globalThis.window = { piApi: api, localStorage: {
  setItem: (key, value) => storage.set(key, value), getItem: key => storage.get(key), removeItem: key => storage.delete(key),
} };

function chat(t, id, patch) {
  temporaryState(id, model);
  updateTemporary(id, patch);
  t.after(async () => { holdCommit = undefined; evictTemporaryChat(id); await flushChatDrafts(); });
  return () => peekTemporary(id);
}

test('a send waits for the exact recovery copy and a stop or an aborted write preserves the input', async t => {
  let prompts = 0, stops = 0;
  api.temporaryPrompt = async () => { prompts++; };
  api.temporaryStop = async () => { stops++; };
  for (const cancel of [true, false]) {
    const id = cancel ? 'stop' : 'abort';
    const state = chat(t, id, { ...first, botId: 'weekly' });
    holdCommit = Promise.withResolvers();
    const turn = sendTemporary(id);
    const tx = await holdCommit.promise;
    holdCommit = undefined;
    assert.equal(prompts, 0);
    if (cancel) { await stopTemporarySend(id); tx.commit(); } else tx.abort();
    await turn;
    assert.equal(state().draft, first.draft);
    assert.deepEqual(state().images, first.images);
    assert.equal(state().pendingDraft, undefined);
    assert.equal(state().messages.length, 0);
    assert.match(state().error, cancel ? /取消/ : /未能保存/);
  }
  assert.equal(prompts, 0);
  assert.equal(stops, 0);
});

test('ordinary, Bot and group recovery copies survive dispatch until admission of this exact request', async t => {
  for (const [id, owner] of [['normal', {}], ['bot', { botId: 'weekly' }], ['group', { group }]]) {
    const state = chat(t, id, { ...first, ...owner });
    const started = Promise.withResolvers();
    const gate = Promise.withResolvers();
    api.temporaryPrompt = request => { started.resolve(request); return gate.promise; };
    const turn = sendTemporary(id);
    const { requestId } = await started.promise;
    const row = disk.get('chat-draft:' + id);
    assert.equal(row.botId, owner.botId);
    assert.equal('discussion' in row, false);
    assert.equal(row.pending.retryRequestId, requestId);
    for (const key of Object.keys(first)) assert.deepEqual(row.pending[key], first[key]);
    if (owner.group) emit({ id, type: 'choosing', index: 1, requestId });
    emit({ id, type: 'message', message: { role: 'user', timestamp: 34, chatRequestId: 'older' } });
    assert.equal(state().pendingDraft.retryRequestId, requestId);
    updateTemporary(id, { draft: '下一条' });
    await flushChatDrafts();
    assert.equal(disk.get('chat-draft:' + id).pending.retryRequestId, requestId);
    if (owner.group) emit({ id, type: 'speaker', speaker: group.members[1], index: 1, discussion: true, requestId });
    else emit({ id, type: 'message', message: { role: 'user', timestamp: 35, chatRequestId: requestId } });
    assert.equal(state().pendingDraft, undefined);
    gate.reject(new Error('答复中断'));
    await turn;
    assert.equal(state().failedDraft, undefined);
    assert.equal(state().draft, '下一条');
  }
});

test('restart checks the Durable request id before restoring, preserving a second queued draft without sending', async t => {
  const owners = [];
  let prompts = 0;
  api.temporaryPrompt = async () => { prompts++; };
  const ids = ['fresh', 'accepted', 'unconfirmed', 'two', 'late'];
  for (const id of ids) {
    const owner = id === 'fresh' ? { botId: 'weekly' } : { id, group };
    if (owner.group) owners.push(owner);
    const pendingDraft = { ...first, retryRequestId: 'pending-' + id };
    if (owner.group) Object.assign(pendingDraft, { recipientIds: ['a'], chatQuote: quote });
    const row = snapshotChatDraft(id, { ...empty, ...owner, messages: [], pendingDraft,
      ...(id === 'late' && { pendingDraft: undefined, draft: '另一条',
        failedDraft: { ...pendingDraft, retryRequestId: 'pending-accepted' } }),
      ...(id === 'two' && { draft: '第二条', recipientIds: ['b'], queued: true }) });
    disk.set('chat-draft:' + id, row);
  }
  t.after(async () => { ids.forEach(evictTemporaryChat); await flushChatDrafts(); });
  api.temporaryRead = async id => ({ id, group, messages: [
    { role: 'user', timestamp: 1, chatRequestId: 'pending-accepted', content: [{ type: 'text', text: first.draft }] },
  ] });
  await recoverChatDrafts(owners, new Set(['weekly']), new AbortController().signal);
  const fresh = peekTemporary('fresh');
  assert.equal(fresh.botId, 'weekly');
  assert.equal(fresh.draft, first.draft);
  assert.equal(fresh.retryRequestId, 'pending-fresh');
  for (const { id } of owners) {
    assert.equal(peekTemporary(id).historyStatus, 'loading');
    assert.equal(canSendChat(peekTemporary(id)), false);
    await loadTemporaryRecord(id);
    assert.equal(peekTemporary(id).pendingDraft, undefined);
  }
  assert.equal(peekTemporary('accepted').draft, '');
  assert.equal(peekTemporary('accepted').failedDraft, undefined);
  assert.equal(peekTemporary('late').failedDraft, undefined);
  assert.equal(peekTemporary('late').draft, '另一条');
  assert.equal(peekTemporary('unconfirmed').retryRequestId, 'pending-unconfirmed');
  assert.deepEqual(peekTemporary('unconfirmed').chatQuote, quote);
  const two = peekTemporary('two');
  assert.equal(two.failedDraft.retryRequestId, 'pending-two');
  assert.equal(two.draft, '第二条');
  assert.equal(two.queued, false);
  assert.equal(two.restoredQueue, true);
  assert.equal(prompts, 0);
});

test('a late durable receipt clears only its unedited retry even after a user switched drafts', async t => {
  for (const choice of ['same', 'edit', 'restore', 'keep']) {
    const id = 'late-' + choice;
    const state = chat(t, id, first);
    let requestId;
    api.temporaryPrompt = async request => {
      requestId = request.requestId;
      if (choice === 'restore' || choice === 'keep') updateTemporary(id, { draft: '新稿' });
      throw new Error('未收到回执');
    };
    await sendTemporary(id);
    if (choice === 'edit') updateTemporary(id, { draft: '编辑过' });
    if (state().failedDraft) switchChatDraft(id, choice);
    emit({ id, type: 'message', message: { role: 'user', timestamp: 1, chatRequestId: requestId } });
    if (choice === 'restore') switchChatDraft(id, 'next');
    assert.equal(state().draft, choice === 'same' ? '' : choice === 'edit' ? '编辑过' : '新稿');
    assert.equal(state().retryRequestId, undefined);
    assert.equal(state().otherDrafts, undefined);
  }
});

test('either draft can be selected and sent in the same group, including quote-only edits and literal mentions', async t => {
  for (const choice of ['restore', 'keep']) {
    const id = 'swap-' + choice;
    const state = chat(t, id, { group, ...first, recipientIds: ['a'] });
    const sent = [];
    api.temporaryPrompt = async request => {
      sent.push(request);
      if (sent.length === 1) {
        setGroupQuote(id, quote);
        if (choice === 'keep') updateTemporary(id, { draft: '@all 新材料', literalMention: '@all' });
        throw new Error('取消');
      }
      emit({ id, type: 'message', message: { role: 'user', timestamp: 1, chatRequestId: request.requestId } });
    };
    await sendTemporary(id);
    assert.equal(canSendChat(state()), false);
    switchChatDraft(id, choice);
    if (choice === 'keep') switchChatDraft(id, 'next');
    assert.equal(state().draft, first.draft);
    assert.equal(state().chatQuote, undefined);
    assert.deepEqual(state().recipientIds, ['a']);
    assert.equal(state().retryRequestId, sent[0].requestId);
    assert.equal(canSendChat(state()), true);
    await flushChatDrafts();
    const saved = restoreChatDraft(disk.get('chat-draft:' + id), { id, group }, new Set());
    assert.deepEqual(saved.otherDrafts[0].chatQuote, quote);
    switchChatDraft(id, 'next');
    assert.deepEqual(state().chatQuote, quote);
    assert.equal(state().addressedByQuote, true);
    assert.deepEqual(state().recipientIds, ['b']);
    assert.equal(state().literalMention, choice === 'keep' ? '@all' : undefined);
    assert.equal(state().retryRequestId, undefined);
    switchChatDraft(id, 'next');
    await sendTemporary(id);
    assert.equal(sent[1].requestId, sent[0].requestId);
    assert.deepEqual(sent[1].textFiles, first.textFiles);
    switchChatDraft(id, 'next');
    if (!state().draft) updateTemporary(id, { draft: '回复策划' });
    await sendTemporary(id);
    assert.deepEqual(sent[2].chatQuote, quote);
    assert.deepEqual(sent[2].recipientIds, ['b']);
    assert.equal(sent[2].groupRevision, group.revision);
    assert.equal(state().otherDrafts, undefined);
  }
});
