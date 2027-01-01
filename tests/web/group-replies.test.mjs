import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyModelSelection } from '../../web/src/types/model-types.ts';
import { snapshotChatDraft, restoreChatDraft } from '../../web/src/features/temporary-chat/chat-draft-storage.ts';
import { addressedReply, canQuote, quoteOf, quoteTarget } from '../../web/src/features/temporary-chat/group-quote.ts';
import { createTemporaryGuide } from '../../web/src/features/temporary-chat/conversation-guide.ts';
import {
  groupMentionAt, groupMentions, leadingMention, leadingRecipients, mentionIds, recipients, toggleRecipient, unfinishedGroupTurn,
} from '../../web/src/features/temporary-chat/group-recipients.ts';
import {
  appendTemporaryReference, canReferenceChat, canSendChat, chatDraftAccess, evictTemporaryChat, loadTemporaryRecord, peekTemporary, prepareTemporaryHistory,
  retainTemporaryCanvas, sendTemporary,
  setGroupQuote, temporaryState, updateTemporary,
} from '../../web/src/features/temporary-chat/temporary-chat-store.ts';

const first = { id: 'a', name: '周报编辑' };
const second = { id: 'b', name: '事实核对 · 二组' };
const removed = { id: 'c', name: '旧成员', unavailable: true };
const group = { revision: 2, members: [first, second, removed] };
let dispatch;
const api = {
  onTemporary: fn => { dispatch = fn; },
  temporaryClose: async () => {},
};
globalThis.window = { piApi: api };

function setup(t, id, patch) {
  const leave = retainTemporaryCanvas(id);
  temporaryState(id, { ...createEmptyModelSelection(), modelRef: 'model/test' });
  updateTemporary(id, { group, draft: '请核对', ...patch });
  t.after(() => { leave(); evictTemporaryChat(id); });
  return () => peekTemporary(id);
}

function emit(input, speaker, text, streaming = false) {
  dispatch({ type: 'message', id: input.id, message: {
    role: speaker ? 'assistant' : 'user', timestamp: 32, chatRequestId: input.requestId,
    ...(speaker ? { chatSpeaker: speaker, streaming } : { chatRecipients: recipients(group, input.recipientIds), chatQuote: input.chatQuote }),
    content: [{ type: 'text', text }],
  } });
}

function discussionEvents({ id, requestId, text }) {
  const send = event => dispatch({ id, requestId, ...event });
  return {
    choosing: index => send({ type: 'choosing', index }),
    notice: message => send({ type: 'discussionNotice', message }),
    speaker: (speaker, index) => send({ type: 'speaker', discussion: true, speaker, index, total: 3 }),
    receipt: speaker => send({ type: 'message', message: {
      role: 'user', timestamp: 32, chatRequestId: requestId, chatRecipients: [speaker], chatDiscussion: true,
      content: [{ type: 'text', text }],
    } }),
  };
}

test('a discussion follows admissions for this request even if the durable receipt arrives late', async t => {
  const id = 'discussion';
  const state = setup(t, id);
  const guide = createTemporaryGuide(id);
  const pending = Promise.withResolvers();
  let input;
  api.temporaryPrompt = request => { input = request; return pending.promise; };
  const turn = sendTemporary(id);
  const row = guide(state()).rows[0].id;
  const sentAt = Math.abs(state().messages[0].timestamp);
  assert.equal(state().runStartedAt, sentAt);
  assert.equal(input.discussion, true);
  assert.equal('recipientIds' in input, false);
  assert.equal(input.groupRevision, group.revision);
  assert.equal(state().messages[0].chatDiscussion, true);
  assert.deepEqual(state().messages[0].chatRecipients, []);
  const current = discussionEvents(input);
  const stale = discussionEvents({ ...input, requestId: 'old' });
  current.choosing(1);
  stale.speaker(first, 1);
  stale.notice('旧提醒');
  assert.equal(state().choosing, 1);
  assert.equal(state().speaking, undefined);
  assert.equal(state().discussionNotice, undefined);
  current.speaker(second, 1);
  current.speaker(second, 1);
  stale.choosing(2);
  assert.equal(state().choosing, undefined);
  assert.deepEqual(state().speaking, { speaker: second, index: 1 });
  emit(input, second, '数字无误');
  current.choosing(2);
  assert.equal(state().speaking, undefined);
  assert.equal(state().choosing, 2);
  current.speaker(first, 2);
  current.receipt(second);
  assert.equal(state().messages[0].timestamp, 32);
  assert.equal(state().runStartedAt, sentAt);
  assert.deepEqual(state().messages[0].chatRecipients, [second, first]);
  assert.deepEqual(unfinishedGroupTurn(state().messages).pending, [first]);
  emit(input, first, '定稿如下');
  current.choosing(3);
  pending.resolve();
  await turn;
  current.choosing(1);
  assert.equal(state().runStartedAt, undefined);
  assert.equal(state().choosing, undefined);
  assert.equal(state().discussionRequest, undefined);
  assert.equal(unfinishedGroupTurn(state().messages), undefined);
  const { rows } = guide(state());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, row);
  assert.equal(rows[0].status, '已回答');
  assert.deepEqual(rows[0].fields.slice(1).map(f => f.speaker.id), ['b', 'a']);
});

test('early completion and a selection notice release a queue, while naming or quoting overrides only one send', async t => {
  const id = 'discussion-queue';
  const state = setup(t, id);
  const sent = [];
  let notice;
  api.temporaryPrompt = async input => {
    sent.push(input);
    if (input.discussion) {
      const current = discussionEvents(input);
      current.receipt(first);
      current.speaker(first, 1);
      emit(input, first, '已确认');
      if (sent.length === 1) {
        updateTemporary(id, { draft: '请复核', recipientIds: ['b'], queued: true });
        current.choosing(2);
        current.notice('已有回复，本轮到此结束。');
        notice = state().discussionNotice;
      }
    } else {
      emit(input, null, input.text);
      for (const member of recipients(group, input.recipientIds)) emit(input, member, '收到');
    }
  };
  await sendTemporary(id);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(notice, '已有回复，本轮到此结束。');
  assert.equal(state().discussionNotice, notice);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].recipientIds, ['b']);
  assert.equal('discussion' in sent[1], false);
  assert.equal(state().error, '');
  setGroupQuote(id, quoteOf(state().messages[1]).quote);
  updateTemporary(id, { draft: '再说一句' });
  await sendTemporary(id);
  assert.deepEqual(sent[2].recipientIds, ['a']);
  assert.equal('discussion' in sent[2], false);
  updateTemporary(id, { draft: '继续' });
  await sendTemporary(id);
  assert.equal(sent[3].discussion, true);
  updateTemporary(id, { draft: '还要补充吗', recipientIds: toggleRecipient(['b'], 'b') });
  assert.equal(canSendChat(state()), false);
  await sendTemporary(id);
  assert.equal(sent.length, 4);
  updateTemporary(id, { recipientIds: ['a', 'b'] });
  await sendTemporary(id);
  assert.deepEqual(sent[4].recipientIds, ['a', 'b']);
  assert.equal('discussion' in sent[4], false);
});

test('stopping before the first admission restores the unaccepted prompt, stopping between speakers keeps the answer', async t => {
  const id = 'discussion-stop';
  const state = setup(t, id, { textFiles: [{ name: '明细.txt', text: '19 条' }] });
  const sent = [];
  api.temporaryPrompt = async input => {
    sent.push(input);
    const current = discussionEvents(input);
    current.choosing(1);
    if (sent.length === 1) throw new Error('消息发送已取消');
    current.speaker(second, 1);
    emit(input, second, '核对无误');
    updateTemporary(id, { draft: '请润色', queued: true });
    current.choosing(2);
    throw new Error('本轮已停止');
  };
  await sendTemporary(id);
  assert.equal(state().draft, '请核对');
  assert.equal(state().textFiles[0].text, '19 条');
  assert.equal(state().recipientIds, undefined);
  assert.equal(state().messages.length, 0);
  assert.equal(state().choosing, undefined);
  assert.equal(canSendChat(state()), true);
  await sendTemporary(id);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(sent.length, 2);
  assert.equal(state().draft, '请润色');
  assert.equal(state().queued, false);
  assert.equal(state().restoredQueue, true);
  assert.equal(state().messages.length, 2);
  assert.deepEqual(state().messages[0].chatRecipients, [second]);
  assert.equal(state().failedDraft, undefined);
  assert.equal(unfinishedGroupTurn(state().messages), undefined);
  assert.equal(createTemporaryGuide(id)(state()).rows[0].status, '已停止');
});

test('a stopped discussion stays stopped after a late receipt, dismissal, another turn and reload', async t => {
  const id = 'discussion-stop-history';
  const state = setup(t, id);
  const guide = createTemporaryGuide(id);
  api.temporaryPrompt = async input => {
    const current = discussionEvents(input);
    current.speaker(second, 1);
    emit(input, second, '核对无误');
    current.choosing(2);
    dispatch({ id, type: 'discussionStopped', requestId: 'other' });
    assert.equal(state().messages[0].chatDiscussionStopped, undefined);
    dispatch({ id, type: 'discussionStopped', requestId: input.requestId });
    current.receipt(second);
    throw new Error('本轮已停止');
  };
  await sendTemporary(id);
  assert.equal(state().messages[0].chatDiscussionStopped, true);
  updateTemporary(id, { error: '' });
  assert.equal(guide(state()).rows[0].status, '已停止');
  const later = { id, requestId: 'follow-up', text: '请继续' };
  discussionEvents(later).receipt(first);
  emit(later, first, '下一条回复');
  const messages = structuredClone(state().messages);
  assert.equal(messages.length, 4);
  assert.equal(unfinishedGroupTurn(messages), undefined);
  const expected = ['已停止', '已回答'];
  assert.deepEqual(guide(state()).rows.map(row => row.status), expected);
  assert.deepEqual(createTemporaryGuide(id)({ messages, error: '', run: 0, busy: false }).rows.map(row => row.status), expected);
});

test('a rejected discussion preserves a newer draft and cannot become a broadcast on recovery', async t => {
  const id = 'discussion-rejected';
  const state = setup(t, id);
  api.temporaryPrompt = async input => {
    discussionEvents(input).choosing(1);
    updateTemporary(id, { draft: '下一条消息', recipientIds: ['b'] });
    throw new Error('消息发送已取消');
  };
  await sendTemporary(id);
  assert.equal(state().draft, '下一条消息');
  assert.deepEqual(state().recipientIds, ['b']);
  assert.equal(state().failedDraft.draft, '请核对');
  assert.equal(state().failedDraft.recipientIds, undefined);
  dispatch({ type: 'group', id, group: { revision: 3, members: [first, second] } });
  assert.deepEqual(state().failedDraft.recipientIds, []);
  assert.equal(canSendChat({ ...state(), ...state().failedDraft, failedDraft: undefined }), false);
});

test('a roster change requires a new audience for a rejected discussion and cancels a pending queue', t => {
  const id = 'discussion-members';
  const state = setup(t, id);
  const failedDraft = { retryRequestId: 'failed', draft: '未送达', images: [], textFiles: [] };
  updateTemporary(id, { failedDraft, recipientIds: ['b'] });
  dispatch({ type: 'group', id, group: { revision: 3, members: [second, first] } });
  assert.deepEqual(state().recipientIds, ['b']);
  assert.deepEqual(state().failedDraft.recipientIds, []);
  updateTemporary(id, { failedDraft: undefined, recipientIds: undefined, queued: true });
  dispatch({ type: 'group', id, group: { revision: 4, members: [first, second] } });
  assert.deepEqual(state().recipientIds, []);
  assert.equal(state().queued, false);
  assert.equal(canSendChat(state()), false);
});

test('a private chat sends no room fields', async t => {
  const id = 'private-chat';
  const state = setup(t, id, { group: undefined, botId: 'weekly' });
  let sent;
  api.temporaryPrompt = async input => { sent = input; };
  await sendTemporary(id);
  assert.equal(sent.botId, 'weekly');
  for (const key of ['discussion', 'recipientIds', 'groupRevision']) assert.equal(key in sent, false);
  assert.equal(state().messages[0].chatDiscussion, undefined);
  assert.equal(state().messages[0].chatRecipients, undefined);
});

test('old mode preferences no longer change room sends, named drafts remain addressed on reopen', async t => {
  const id = 'discussion-remembered';
  const state = setup(t, id);
  const saved = snapshotChatDraft(id, state());
  assert.equal('discussion' in saved, false);
  updateTemporary(id, { recipientIds: ['b'] });
  const named = snapshotChatDraft(id, state());
  const restore = row => restoreChatDraft(row, { id, group }, new Set());
  for (const discussion of [true, false]) {
    const draft = restore({ ...saved, discussion });
    assert.equal(draft.draft, '请核对');
    assert.equal(draft.recipientIds, undefined);
    assert.deepEqual(restore({ ...named, discussion }).recipientIds, ['b']);
    updateTemporary(id, draft);
    let sent;
    api.temporaryPrompt = async input => { sent = input; };
    await sendTemporary(id);
    assert.equal(sent.discussion, true);
    assert.equal('recipientIds' in sent, false);
  }
});

test('everyone resolves to current available members once without taking over a real member name', () => {
  const options = groupMentions(group, '');
  assert.deepEqual(options.map(item => item.name), [first.name, second.name, '所有人']);
  assert.deepEqual(mentionIds(group, options.at(-1).id), ['a', 'b']);
  assert.deepEqual(mentionIds(group, options[1].id), ['b']);
  const text = '＠所有人，@周报编辑 晚上好';
  assert.deepEqual(leadingRecipients(group, text, text.length), { ids: ['a', 'b'], text: '晚上好', caret: 3 });
  const custom = { members: [first, { ...second, name: '所有人' }] };
  assert.deepEqual(groupMentions(custom, '所有人').map(item => item.id), ['b']);
  assert.deepEqual(leadingRecipients(custom, '@所有人 早', 6)?.ids, ['b']);
  custom.members[1].unavailable = '已删除';
  assert.deepEqual(groupMentions(custom, '所有人'), []);
  assert.equal(leadingRecipients(custom, '@所有人 早', 6), undefined);
  assert.deepEqual(groupMentions({ members: [removed] }, ''), []);
});

test('mention candidates, keyboard selection, paste and order respect the available roster', () => {
  assert.equal(groupMentionAt('a@b', 3), null);
  assert.equal(groupMentionAt('请 @周', 4).kind, 'agent');
  assert.deepEqual(groupMentions(group, '核').map(m => m.id), ['b']);
  assert.deepEqual(recipients(group), [first, second]);
  assert.deepEqual(recipients(group, toggleRecipient(['b'], 'a')), [second, first]);
  assert.deepEqual(toggleRecipient(['b'], 'b'), []);
  for (const invalid of [[], ['b', 'b'], ['c'], ['b', 'missing']]) assert.deepEqual(recipients(group, invalid), []);
  const value = '@事实核对 · 二组，@周报编辑 请检查';
  assert.deepEqual(leadingRecipients(group, value, value.length), { ids: ['b', 'a'], text: '请检查', caret: 3 });
  for (const text of ['@周报编辑部，发给我', '@旧成员 好', '抄送 @周报编辑 好', '@周报编辑']) {
    assert.equal(leadingRecipients(group, text, text.length), undefined);
  }
  const duplicated = { members: [first, { ...second, name: first.name }] };
  assert.equal(leadingRecipients(duplicated, '@周报编辑 好', 7), undefined);
  assert.equal(new Set(groupMentions(duplicated, '').map(m => m.name)).size, 3);
});

test('one user turn has ordered speakers even at identical timestamps, with independent search targets', async t => {
  const id = 'members';
  const state = setup(t, id, { recipientIds: ['b', 'a'] });
  const project = createTemporaryGuide('room');
  let speaking, partial, userId;
  api.temporaryPrompt = async input => {
    assert.equal(input.groupRevision, 2);
    assert.deepEqual(input.recipientIds, ['b', 'a']);
    assert.equal('botId' in input, false);
    userId = project(state()).rows[0].id;
    emit(input, null, input.text);
    dispatch({ id, type: 'speaker', speaker: second, index: 1, total: 2 });
    speaking = state().speaking;
    emit(input, second, '数字', true);
    partial = project(state()).rows[0];
    emit(input, second, '数字无误');
    emit(input, first, '定稿如下');
  };
  await sendTemporary(id);
  assert.deepEqual(speaking, { speaker: second, index: 1, total: 2 });
  assert.equal(state().speaking, undefined);
  assert.equal(state().recipientIds, undefined);
  assert.equal(state().messages.length, 3);
  const { rows, turns, anchor } = project(state());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, userId);
  assert.equal(rows[0].status, '已回答');
  assert.equal(partial.fields[1].eventId, rows[0].fields[1].eventId);
  assert.deepEqual(rows[0].fields.map(f => f.text), ['请核对', '数字无误', '定稿如下']);
  assert.deepEqual(turns.map(turn => turn.messages?.[0].chatSpeaker), [undefined, second, first]);
  const item = (name, nextElementSibling) => ({ matches: () => true, querySelector: () => name, nextElementSibling });
  const feed = { querySelector: () => ({ nextElementSibling: item('核对', item('编辑')) }) };
  assert.equal(anchor(feed, rows[0].fields[1].eventId), '核对');
  assert.equal(anchor(feed, rows[0].fields[2].eventId), '编辑');
  assert.equal(unfinishedGroupTurn(state().messages), undefined);
});

test('a partial round can be edited to retry just the missing answers, ignoring previous rounds', async t => {
  const id = 'partial';
  const state = setup(t, id, { recipientIds: ['a', 'b'] });
  api.temporaryPrompt = async input => {
    emit(input, null, input.text);
    emit(input, first, '第一位已回答');
  };
  await sendTemporary(id);
  const { messages } = state();
  assert.deepEqual(unfinishedGroupTurn(messages).pending, [second]);
  assert.equal(createTemporaryGuide(id)(state()).rows[0].status, '部分回复');
  const stopped = [...messages, { ...messages[1], chatSpeaker: second, stopReason: 'aborted' }];
  assert.deepEqual(unfinishedGroupTurn(stopped).pending, [second]);
  assert.deepEqual(unfinishedGroupTurn([...stopped, { ...messages[0], chatRequestId: 'new' }]).pending, [first, second]);
});

test('roster changes cancel a queue and never turn a missing addressee into a broadcast', t => {
  const id = 'outdated';
  const state = setup(t, id, { recipientIds: ['b'], queued: true });
  dispatch({ type: 'group', id, group: { revision: 3, members: [first] } });
  assert.equal(state().queued, false);
  assert.deepEqual(state().recipientIds, []);
  assert.equal(canSendChat(state()), false);
  updateTemporary(id, { recipientIds: undefined });
  assert.equal(canSendChat(state()), true);
});

test('unaddressed text needs a fresh choice when membership changes, but an empty composer stays ready', t => {
  const state = setup(t, 'default-audience');
  const empty = setup(t, 'empty-audience', { draft: '' });
  for (const id of ['default-audience', 'empty-audience']) {
    dispatch({ type: 'group', id, group: { revision: 3, members: [first, second, { id: 'new', name: '读者' }] } });
  }
  assert.deepEqual(state().recipientIds, []);
  assert.equal(canSendChat(state()), false);
  assert.equal(empty().recipientIds, undefined);
});

test('clearing the last named participant never elects everyone by default', async t => {
  const id = 'narrow-retry';
  const state = setup(t, id, { recipientIds: ['b'] });
  updateTemporary(id, { recipientIds: toggleRecipient(state().recipientIds, 'b') });
  assert.deepEqual(recipients(group, state().recipientIds), []);
  assert.equal(canSendChat(state()), false);
  const restored = restoreChatDraft(snapshotChatDraft(id, state()), { id, group }, new Set());
  assert.deepEqual(restored.recipientIds, []);
  updateTemporary(id, { recipientIds: undefined });
  assert.equal(canSendChat(state()), true);
});

test('a rejected send restores the exact request and its selection until edited', async t => {
  const id = 'retry';
  const state = setup(t, id, { recipientIds: ['b'] });
  const sends = [];
  api.temporaryPrompt = async input => {
    sends.push(input);
    if (sends.length === 1) throw new Error('未送达');
    emit(input, null, input.text);
    emit(input, second, '已回复');
  };
  await sendTemporary(id);
  assert.deepEqual(state().recipientIds, ['b']);
  assert.equal(state().draft, '请核对');
  assert.equal(state().messages.length, 0);
  await sendTemporary(id);
  assert.deepEqual(sends[0], sends[1]);
  assert.equal(state().messages.length, 2);
  assert.equal(state().error, '');
});

test('a queued question waits for the last speaker and keeps its own addressee', async t => {
  const id = 'queue';
  const state = setup(t, id, { recipientIds: ['a', 'b'] });
  const sent = [];
  api.temporaryPrompt = async input => {
    sent.push(input.recipientIds);
    emit(input, null, input.text);
    if (sent.length === 1) {
      emit(input, first, '第一位');
      updateTemporary(id, { draft: '继续', recipientIds: ['b'], queued: true });
      emit(input, second, '第二位');
    } else emit(input, second, '只请第二位');
  };
  await sendTemporary(id);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [['a', 'b'], ['b']]);
  assert.equal(state().busy, false);
  assert.equal(state().messages.length, 5);
});

test('full-width @, overlapping names and explicit disambiguation resolve in the order typed', () => {
  const roster = { members: [first, second, { id: 'another', name: '事实核对' }] };
  const text = '  ＠事实核对 · 二组，＠周报编辑：检查原文';
  assert.deepEqual(leadingRecipients(roster, text, text.length),
    { ids: ['b', 'a'], text: '检查原文', caret: 4 });
  assert.equal(groupMentionAt('＠事实', 3).query, '事实');
  const missing = '＠事实核对 · 三组，检查';
  assert.equal(leadingMention(missing), '＠事实核对 · 三组');
  assert.equal(leadingRecipients(roster, missing, missing.length), undefined);
  const repeated = { members: [first, { id: 'other', name: first.name }] };
  assert.equal(leadingRecipients(repeated, '@周报编辑 检查', 9), undefined);
  assert.deepEqual(leadingRecipients(repeated, '@周报编辑 · other 检查', 16)?.ids, ['other']);
});

test('incremental mentions and paste agree for numbered copies, spaces and duplicate names', () => {
  const roster = { members: [
    { id: 'a', name: '周报助手' }, { id: 'b', name: '周报助手 2' },
    { id: 'c', name: '周报助手 副本' }, { id: 'd', name: '周报助手 2 副本', unavailable: true },
    { id: 'e', name: '周报助手 编辑' }, { id: 'f', name: '周报助手 编辑' },
  ] };
  function type(input) {
    let text = '';
    const ids = [];
    for (const char of input) {
      text += char;
      const hit = leadingRecipients(roster, text, text.length);
      if (hit) { ids.push(...hit.ids); text = hit.text; }
    }
    return { ids, text };
  }
  for (const start of ['@周报助手 ', '＠周报助手 2', '@周报助手 副', '@周报助手 编辑 · ']) {
    assert.deepEqual(type(start), { ids: [], text: start });
    assert.equal(groupMentionAt(start, start.length, roster).query, start.slice(1));
  }
  for (const [input, ids] of [
    ['@周报助手 2 请写周报', ['b']], ['＠周报助手　2　请写周报', ['b']],
    ['＠周报助手 副本，@周报助手 2：请写周报', ['c', 'b']],
    ['@周报助手 请写周报', ['a']], ['@周报助手 编辑 · f 请写周报', ['f']],
  ]) {
    const expected = { ids, text: '请写周报' };
    assert.deepEqual(type(input), expected);
    assert.deepEqual(leadingRecipients(roster, input, input.length), { ...expected, caret: expected.text.length });
  }
  for (const input of ['@周报助手 编辑 请写周报', '@周报助手 2 副本 请写周报', '@周报助手 编辑 · gone 请写周报']) {
    assert.deepEqual(type(input), { ids: [], text: input });
    assert.equal(leadingRecipients(roster, input, input.length), undefined);
  }
});

test('unknown, missing, incomplete or ambiguous names never silently send to everyone', async t => {
  const id = 'unresolved';
  const state = setup(t, id, { group: { ...group, members: [...group.members, { id: 'other', name: first.name }] } });
  let calls = 0;
  api.temporaryPrompt = async () => { calls++; };
  for (const draft of ['@', ' ＠旧成员，给我建议', '@周报编辑 只问你', '@未知成员 怎么想', '@周报编']) {
    updateTemporary(id, { draft });
    assert.equal(canSendChat(state()), false);
    await sendTemporary(id);
    assert.equal(state().draft, draft);
  }
  assert.equal(calls, 0);
  updateTemporary(id, { draft: '@media 这是什么意思', literalMention: '@media' });
  assert.equal(canSendChat(state()), true);
  updateTemporary(id, { draft: '@另一个人 给我建议' });
  assert.equal(canSendChat(state()), false);
  updateTemporary(id, { draft: '地址 a@example.com' });
  assert.equal(canSendChat(state()), true);
});

test('a room losing its last available member blocks references even while the history index is stale', t => {
  const id = 'reference-roster';
  const state = setup(t, id);
  const context = { current: { id, group }, library: { loading: false, error: '' } };
  assert.equal(canReferenceChat(state(), context), true);
  const unavailable = { revision: 3, members: [removed, { ...first, unavailable: '已停用' }] };
  dispatch({ id, type: 'group', group: unavailable });
  assert.equal(chatDraftAccess(state(), context).nobody, true);
  assert.equal(canReferenceChat(state(), context), false);
  const draft = state();
  appendTemporaryReference(id, '不能写入的摘录');
  assert.equal(state(), draft);
  assert.equal(state().draft, '请核对');
  assert.equal(canReferenceChat({ ...state(), group: undefined }, { ...context, current: { id, group: unavailable } }), false);
  dispatch({ id, type: 'group', group: { revision: 4, members: [removed, second] } });
  assert.equal(canReferenceChat(state(), context), true);
  appendTemporaryReference(id, '新摘录');
  assert.equal(state().draft, '请核对\n\n新摘录');
  assert.equal(state().autoSubmit, false);
});

test('the current composer and reference actions agree on read-only destinations and queued drafts stay untouched', t => {
  const id = 'reference-access';
  const state = setup(t, id, { group: undefined });
  const context = { library: { loading: false, error: '' } };
  assert.equal(canReferenceChat(state(), context), true);
  for (const patch of [{ archived: true }, { botMissing: true }, { botId: 'removed' }, { group: { members: [] } }]) {
    const target = { ...state(), ...patch };
    assert.equal(chatDraftAccess(target, context).readOnly, true);
    assert.equal(canReferenceChat(target, context), false);
  }
  assert.equal(canReferenceChat(state(), { ...context, current: { archived: true } }), false);
  const privateChat = { ...state(), botId: 'writer' };
  assert.equal(canReferenceChat(privateChat, { ...context, bot: { unavailable: '已停用' } }), false);
  assert.equal(canReferenceChat(privateChat, { ...context, bot: { id: 'writer' } }), true);
  assert.equal(canReferenceChat({ ...state(), busy: true }, context), true);
  for (const patch of [{ queued: true }, { autoSubmit: true }, { historyStatus: 'loading' }, { historyStatus: 'failed' }]) {
    assert.equal(canReferenceChat({ ...state(), ...patch }, context), false);
  }
});

test('a new group excerpt stays unsent across a slow history read and newer membership or archive events win', async t => {
  const id = 'excerpt';
  const model = { ...createEmptyModelSelection(), modelRef: 'group/model' };
  const waiting = Promise.withResolvers();
  const requested = Promise.withResolvers();
  api.temporaryRead = async () => ({ id, modelRef: model.modelRef, messages: [], group, archived: false });
  api.temporaryModel = () => { requested.resolve(); return waiting.promise; };
  prepareTemporaryHistory(id);
  appendTemporaryReference(id, '仅保留这一段', group);
  const snapshot = snapshotChatDraft(id, peekTemporary(id));
  assert.equal(snapshot.revision, group.revision);
  const restored = restoreChatDraft(snapshot, { id, group }, new Set());
  assert.equal(restored.draft, '仅保留这一段');
  assert.equal(restored.recipientIds, undefined);
  t.after(() => evictTemporaryChat(id));
  assert.equal(peekTemporary(id).historyStatus, 'loading');
  const loading = loadTemporaryRecord(id);
  await requested.promise;
  const changed = { revision: 3, members: [second, first] };
  dispatch({ type: 'group', id, group: changed });
  dispatch({ type: 'archived', id, archived: true });
  waiting.resolve(model);
  await loading;
  assert.deepEqual(peekTemporary(id).group, changed);
  assert.equal(peekTemporary(id).draft, '仅保留这一段');
  assert.equal(peekTemporary(id).archived, true);
  assert.equal(peekTemporary(id).autoSubmit, false);
  assert.equal(canSendChat(peekTemporary(id)), false);
  assert.deepEqual(peekTemporary(id).messages, []);
});

test('quotes retain only contiguous public text, with safe Markdown and Unicode boundaries', () => {
  const message = { role: 'assistant', chatRequestId: 'source', chatSpeaker: first, content: [
    { type: 'thinking', thinking: '不能被引用' }, { type: 'text', text: '周报写了 **12 条** 反馈，2 条待定。' },
  ] };
  assert.equal(quoteOf(message, '不能被引用'), undefined);
  assert.equal(quoteOf(message, '12 条反馈，待定'), undefined);
  assert.deepEqual(quoteOf(message, '写了 12 条 反馈').quote,
    { speakerId: first.id, speakerName: first.name, requestId: 'source', text: '写了 **12 条** 反馈' });
  const original = quoteOf(message, '写了 12 条 反馈').quote;
  const messages = [{ role: 'user', chatRequestId: 'source', chatRecipients: [first], content: [{ type: 'text', text: '进展' }] }, message];
  const { rows } = createTemporaryGuide('chat')({ messages, busy: false, run: 1, error: '' });
  const target = quoteTarget('chat', original, messages, rows);
  assert.equal(target.range.text, '写了 12 条 反馈');
  assert.equal(target.eventId, rows[0].fields[1].eventId);
  assert.equal(original.text, '写了 **12 条** 反馈');
  assert.equal(quoteOf(message, '12 条').quote.text, '12 条');
  for (const patch of [{ timestamp: -1 }, { streaming: true }, { stopReason: 'length' }, { errorMessage: '失败' },
    { stopReason: 'aborted' }, { chatRequestId: undefined }, { chatSpeaker: undefined }]) {
    assert.equal(canQuote({ ...message, ...patch }), false);
  }
  const long = quoteOf({ role: 'user', chatRequestId: 'source', chatRecipients: [first],
    content: [{ type: 'text', text: '🍊'.repeat(2001) }] });
  assert.equal(long.truncated, true);
  assert.deepEqual(long.quote, { requestId: 'source', text: '🍊'.repeat(2000) });
});

test('quote navigation resolves the right historical member even with equal names and a later question', () => {
  const messages = ['source', 'later'].flatMap(chatRequestId => [
    { chatRequestId, role: 'user', chatRecipients: [second, first], content: [{ type: 'text', text: '给一个数字' }] },
    ...[second, first].map(member => ({ chatRequestId, role: 'assistant', chatSpeaker: { ...member, name: '编辑' },
      content: [{ type: 'text', text: '答案为12条' }] })),
  ]);
  const { rows } = createTemporaryGuide('chat')({ messages, busy: false, run: 1, error: '' });
  const { quote } = quoteOf(messages[2], '12条');
  const target = quoteTarget('chat', quote, messages, rows);
  assert.equal(target.eventId, rows[0].fields[2].eventId);
  assert.deepEqual(target.range, { start: 3, end: 6, text: '12条' });
  assert.equal(quoteTarget('chat', quoteOf(messages[3]).quote, messages, rows).eventId, rows[1].id);
  assert.equal(quoteTarget('chat', { ...quote, speakerId: 'unknown' }, messages, rows), undefined);
});

test('a group reply follows its author until explicitly addressed, never sends with an unavailable author', async t => {
  const id = 'quote';
  const state = setup(t, id, { draft: '' });
  const quote = { requestId: 'first', speakerId: first.id, speakerName: first.name, text: '12 条' };
  setGroupQuote(id, quote);
  assert.deepEqual(state().recipientIds, ['a']);
  assert.equal(canSendChat(state()), false);
  setGroupQuote(id);
  assert.equal(state().recipientIds, undefined);
  setGroupQuote(id, { ...quote, speakerId: removed.id });
  updateTemporary(id, { draft: '请再确认一下' });
  assert.equal(canSendChat(state()), false);
  updateTemporary(id, { recipientIds: [second.id] });
  setGroupQuote(id);
  assert.deepEqual(state().recipientIds, ['b']);
  setGroupQuote(id, quote);
  const sent = [];
  api.temporaryPrompt = async input => {
    sent.push(input);
    if (sent.length === 1) throw new Error('未接纳');
    emit(input, null, input.text);
    emit(input, second, '核对完毕');
  };
  await sendTemporary(id);
  assert.deepEqual(state().chatQuote, quote);
  assert.deepEqual(state().recipientIds, ['b']);
  await sendTemporary(id);
  assert.deepEqual(sent[1], sent[0]);
  assert.deepEqual(sent[1].chatQuote, { requestId: 'first', speakerId: 'a', text: '12 条' });
  assert.equal(state().chatQuote, undefined);
  assert.equal(state().messages.length, 2);
  assert.equal(state().draft, '');
});

test('quoting edits a queued draft and incomplete or still streaming rounds never release queued questions', async t => {
  for (const missing of ['absent', 'streaming', 'length', 'edited', 'interrupted']) {
    const id = 'queued-' + missing;
    const state = setup(t, id, { recipientIds: ['a', 'b'] });
    let calls = 0;
    api.temporaryPrompt = async input => {
      if (++calls > 1) return;
      emit(input, null, input.text);
      emit(input, first, '第一位');
      updateTemporary(id, { draft: '再次确认', queued: true });
      if (missing === 'interrupted') dispatch({ id, type: 'error', message: '执行已中断' });
      if (missing === 'edited') setGroupQuote(id, quoteOf(state().messages[1]).quote);
      if (missing !== 'absent') dispatch({ id, type: 'message', message: {
        role: 'assistant', chatRequestId: input.requestId, chatSpeaker: second, streaming: missing === 'streaming',
        stopReason: missing === 'length' ? 'length' : 'stop', content: [{ type: 'text', text: '第二位' }],
      } });
    };
    await sendTemporary(id);
    assert.equal(calls, 1);
    assert.equal(state().draft, '再次确认');
    assert.equal(state().queued, false);
    assert.equal(state().restoredQueue, missing !== 'edited');
    updateTemporary(id, { draft: '修改消息' });
    assert.equal(state().restoredQueue, false);
  }
});

test('a task reply and a second post from its requester keep distinct anchors and retry state', async t => {
  const { roomWork } = await import('../../web/src/features/temporary-chat/room-work.ts');
  const id = 'peer-replies';
  const state = setup(t, id);
  const pending = Promise.withResolvers();
  let input;
  api.temporaryPrompt = request => { input = request; return pending.promise; };
  const turn = sendTemporary(id);
  const events = discussionEvents(input);
  events.speaker(first, 1);
  emit(input, first, '请核对');
  assert.deepEqual(roomWork(state().messages, true), []);
  const peer = { ...second, work: { title: '验算', from: first.name } };
  events.speaker(peer, 2);
  assert.equal(roomWork(state().messages, true)[0].state, '进行中');
  assert.equal(roomWork(state().messages, false)[0].state, '未完成');
  emit(input, peer, '核实完毕');
  const again = { ...first, replyIndex: 2 };
  events.speaker(again, 3);
  emit(input, again, '根据', true);
  assert.deepEqual(unfinishedGroupTurn(state().messages).pending, [again]);
  emit(input, again, '根据结果修改完成');
  pending.resolve();
  await turn;
  const { messages } = state();
  assert.equal(messages.length, 4);
  assert.equal(messages[1].content[0].text, '请核对');
  assert.equal(unfinishedGroupTurn(messages), undefined);
  const { quote } = quoteOf(messages[3]);
  assert.equal(quote.replyIndex, 2);
  const { rows } = createTemporaryGuide(id)(state());
  assert.notEqual(rows[0].fields[1].eventId, rows[0].fields[3].eventId);
  assert.equal(quoteTarget(id, quote, messages, rows).eventId, rows[0].fields[3].eventId);
});

test('generic work labels use a bounded public reply only after it settles', async () => {
  const { roomWork, roomWorkLabel } = await import('../../web/src/features/temporary-chat/room-work.ts');
  const speaker = { ...second, work: { title: '协作任务' } };
  const question = { role: 'user', chatRequestId: 'q', chatRecipients: [first, speaker] };
  const reply = { role: 'assistant', chatRequestId: 'q', chatSpeaker: speaker, stopReason: 'stop',
    content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: '**核对**[原文](https://private.example)后发现限制条件有误。' }] };
  const label = (row, user = question) => roomWorkLabel(roomWork([user, row], true)[0]);
  assert.equal(label(reply), '「核对原文后发现限制条件有误。」');
  assert.equal(label({ ...reply, streaming: true }), '本轮第 2 条回复');
  assert.equal(label({ ...reply, stopReason: 'aborted' }), '本轮第 2 条回复');
  assert.equal(label({ ...reply, content: [{ type: 'text', text: 'api_key=private-example' }] }), '本轮第 2 条回复');
  assert.equal(label({ ...reply, content: [{ type: 'text', text: '🧵'.repeat(30) }] }), '「' + '🧵'.repeat(24) + '…」');
  assert.equal(label(reply, { ...question, chatRecipients: [{ ...speaker, work: { title: '核对边界' } }] }), '核对边界');
  assert.deepEqual(roomWork([question, reply, { role: 'user', chatRequestId: 'later' }], false), []);
});

test('a room reply points to the exact earlier contribution, never an adjacent speaker or a name', () => {
  const later = { ...first, replyIndex: 2, replyToIndex: 1 };
  const target = { ...second, replyIndex: 4, replyToIndex: 2 };
  const question = { role: 'user', chatRequestId: 'test', timestamp: 1,
    chatRecipients: [first, second, later, removed, target], content: [{ type: 'text', text: '核对' }] };
  const replies = question.chatRecipients.map((speaker, i) => ({ role: 'assistant', timestamp: i + 2,
    chatRequestId: 'test', chatSpeaker: speaker, content: [{ type: 'text', text: '公开回答' + i }] }));
  const messages = [question, ...replies];
  const { rows } = createTemporaryGuide('test')({ messages, busy: false });
  const link = addressedReply(question, replies[4]);
  assert.equal(link.replyIndex, 2);
  assert.equal(quoteTarget('test', link, messages, rows).eventId, rows[0].fields[3].eventId);
  assert.equal(addressedReply(question, replies[1]), undefined);
  assert.equal(addressedReply(question, { ...replies[4], chatRequestId: 'other' }), undefined);
  assert.equal(addressedReply(question, { ...replies[2], chatSpeaker: { ...later, replyToIndex: 3 } }), undefined);
});
