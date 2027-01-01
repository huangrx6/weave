import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreChatDraft, snapshotChatDraft } from '../../web/src/features/temporary-chat/chat-draft-storage.ts';

const group = { revision: 3, members: [{ id: 'a' }, { id: 'b' }] };
const owner = { id: 'chat', group };
const bots = new Set(['editor']);
const empty = { draft: '', images: [], textFiles: [], messages: [] };
const draft = { ...empty, draft: '请核对上周的数字' };
const snapshot = state => structuredClone(snapshotChatDraft('chat', state));
const recover = (record, chat) => restoreChatDraft(record, chat, bots);

test('group draft restores the quote, addresses and attachments, never a running or scheduled send', () => {
  const state = {
    ...draft, group, busy: true, autoSubmit: true, queued: true, selection: { modelRef: 'old' },
    mountedPlugins: [{ id: 'private' }], messages: [{ role: 'assistant' }],
    recipientIds: ['b'], addressedByQuote: true, chatQuote: { requestId: 'r', speakerId: 'b', text: '共 16 条' },
    images: [{ id: 'picture', name: '图.png', mimeType: 'image/png', data: 'a2s=' }],
    textFiles: [{ name: '统计.txt', text: '新增 8 条' }],
  };
  const row = snapshot(state);
  const result = recover(row, owner);
  for (const key of ['chatQuote', 'recipientIds', 'addressedByQuote', 'images', 'textFiles', 'draft']) {
    assert.deepEqual(result[key], state[key]);
  }
  for (const key of ['messages', 'busy', 'mountedPlugins', 'selection']) {
    assert.ok(!(key in result) && !(key in row.input));
  }
  assert.equal(result.group, group);
  assert.equal(result.restoredQueue, true);
  assert.equal(result.queued, false);
  assert.equal(result.autoSubmit, false);
  assert.equal(recover(snapshot({ ...empty, ...result }), owner).restoredQueue, true);
});

test('existing untagged excerpt recovers only the text for the same group and requires a fresh choice', () => {
  const legacy = snapshot(draft);
  const result = recover(legacy, owner);
  assert.equal(result.draft, draft.draft);
  assert.deepEqual(result.recipientIds, []);
  assert.equal(result.queued, false);
  assert.equal(recover({ ...legacy, saved: true }, owner), undefined);
  assert.equal(recover(legacy, { ...owner, id: 'different' }), undefined);
  assert.equal(recover(snapshot({ ...draft, textFiles: [{ name: 'x', text: 'private' }] }), owner), undefined);
});

test('a changed group never silently broadens an old draft to everyone', () => {
  const changed = { id: 'chat', group: { revision: 4, members: [{ id: 'b' }, { id: 'c' }] } };
  for (const recipientIds of [undefined, ['a'], ['a', 'b'], []]) {
    const row = snapshot({ ...draft, group, recipientIds });
    assert.deepEqual(recover(row, changed).recipientIds, []);
  }
  assert.deepEqual(recover(snapshot({ ...draft, group, recipientIds: ['b'] }), changed).recipientIds, ['b']);
  assert.equal(recover(snapshot({ ...draft, group }), owner).recipientIds, undefined);
  assert.equal(recover(snapshot({ ...draft, group }), { id: 'chat' }), undefined);
});

test('unsent ordinary and assistant drafts survive without history, while deleted chats and missing Bots stay gone', () => {
  assert.equal(recover(snapshot(draft)).draft, draft.draft);
  assert.equal(recover(snapshot({ ...draft, botId: 'editor' })).botId, 'editor');
  assert.equal(recover(snapshot({ ...draft, botId: 'gone' })), undefined);
  const row = snapshot({ ...draft, botId: 'editor', messages: [{ role: 'user', timestamp: 25 }] });
  for (const chat of [undefined, { id: 'chat' }, { id: 'other', botId: 'editor' },
    { id: 'chat', botId: 'editor', botMissing: true }]) assert.equal(recover(row, chat), undefined);
  assert.equal(recover(row, { id: 'chat', botId: 'editor', archived: true }).archived, true);
  assert.equal(snapshot({ ...draft, botMissing: true }), undefined);
  assert.equal(snapshot({ ...empty, recipientIds: [] }), undefined);
});

test('unsaved restrictions belong to the local draft only until the host has an authoritative history row', () => {
  const settings = { modelMode: 'fixed', alwaysAsk: true, memoryDisabled: true, mcpDisabled: true };
  const selection = { modelRef: 'owner/model', thinkingLevel: 'high' };
  const row = snapshot({ ...draft, botId: 'editor', settings, selection, noTools: true });
  const current = recover(row);
  assert.deepEqual(current.settings, settings);
  assert.equal(current.noTools, true);
  assert.equal(current.selection.modelRef, selection.modelRef);
  assert.equal(current.modelSettled, false);
  assert.equal(recover(row, { id: 'chat', botId: 'editor' }).settings, undefined);
  assert.equal(recover({ ...row, input: { ...row.input, noTools: 'yes' } }), undefined);
});

test('a failed submission and newer draft are kept separately, without retrying either', () => {
  const failedDraft = { ...draft, retryRequestId: 'last-request', recipientIds: ['a'], ignored: true };
  const row = snapshot({ ...empty, group, draft: '另一项', failedDraft });
  const result = recover(row, owner);
  assert.equal(result.failedDraft.draft, draft.draft);
  assert.equal(result.failedDraft.retryRequestId, 'last-request');
  assert.equal(result.failedDraft.ignored, undefined);
  assert.equal(result.draft, '另一项');
  assert.equal(result.autoSubmit, false);
});

test('unexpected record types, invalid attachments and group-only fields on a private chat are rejected', () => {
  const row = snapshot(draft);
  for (const patch of [{ version: 2 }, { saved: null }, { id: '' }, { input: null }, { failed: row.input }]) {
    assert.equal(recover({ ...row, ...patch }), undefined);
  }
  for (const patch of [{ images: [{}] }, { textFiles: [null] }, { retryRequestId: 123 }, { recipientIds: ['a'] },
    { chatQuote: { text: '转发', requestId: 'r' } }, { addressedByQuote: true }, { literalMention: [] }]) {
    assert.equal(recover({ ...row, input: { ...row.input, ...patch } }), undefined);
  }
});
