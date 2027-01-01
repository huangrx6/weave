import assert from 'node:assert/strict';
import test from 'node:test';
import { chatHistoryOptions, chatNavigation, createBotNavigation, isChatPinned, lastBotChat, moveChatInHistory, orderChatHistory } from '../../web/src/features/temporary-chat/chat-history-list.ts';

const ids = rows => rows.map(row => row.id);

function coldStart() {
  let state = { draft: '', images: [], textFiles: [], run: 0, modelSettled: false };
  const watchers = new Set();
  const navigation = createBotNavigation(() => state, (id, listener) => {
    assert.equal(id, 'origin');
    watchers.add(listener);
    return () => watchers.delete(listener);
  });
  return { navigation, watchers, edit(patch) {
    state = { ...state, ...patch };
    for (const notify of watchers) notify();
  } };
}

test('cold start waits for the selected Bot draft instead of opening another chat while loading', () => {
  const { navigation, watchers, edit } = coldStart();
  assert.equal(navigation.defer('editor', 'origin'), true);
  assert.equal(navigation.defer('writer', 'origin'), true);
  assert.equal(watchers.size, 1);
  edit({ modelSettled: true, selection: {}, messages: [{ role: 'assistant' }] });
  const available = new Set(['editor', 'writer']);
  const botId = navigation.finish(available);
  assert.equal(botId, 'writer');
  const target = lastBotChat(botId, [{ id: 'recent', botId }], ['draft'], id => id === 'draft' && { botId });
  assert.deepEqual(target, { id: 'draft', local: true });
  assert.equal(watchers.size, 0);
  assert.equal(navigation.finish(available), undefined);
  assert.equal(navigation.defer('editor', 'origin'), false);
});

test('new navigation, edits, removed Bots and read failures all cancel a queued startup selection', () => {
  for (const action of ['navigate', 'edit', 'files', 'send', 'model', 'unavailable', 'failed']) {
    const { navigation, watchers, edit } = coldStart();
    navigation.defer('writer', 'origin');
    if (action === 'navigate') navigation.cancel();
    if (action === 'edit') { edit({ draft: '正在编辑' }); edit({ draft: '' }); }
    if (action === 'files') edit({ pendingImageRead: Symbol() });
    if (action === 'send') edit({ run: 1 });
    if (action === 'model') { edit({ modelSettled: true, selection: {} }); edit({ selection: {} }); }
    const available = action === 'failed' ? undefined : new Set(action === 'unavailable' ? [] : ['writer']);
    assert.equal(navigation.finish(available), undefined, action);
    assert.equal(watchers.size, 0, action);
    assert.equal(navigation.defer('editor', 'origin'), false);
  }
});

test('returning to a contact prioritizes last visit, then a restored draft, over background replies', () => {
  const rows = [
    { id: 'background', botId: 'writer' }, { id: 'visited', botId: 'writer' },
    { id: 'pinned', botId: 'writer', pinnedAt: 1 },
  ];
  const lookup = id => id === 'draft' ? { botId: 'writer' } : undefined;
  assert.deepEqual(lastBotChat('writer', rows, ['visited', 'draft'], lookup), { id: 'visited', local: false });
  assert.deepEqual(lastBotChat('writer', rows, ['released', 'draft'], lookup), { id: 'draft', local: true });
  assert.deepEqual(lastBotChat('writer', rows, [undefined, null], lookup), { id: 'background', local: false });
});

test('a stale private pointer cannot revive archived, deleted, room or other-owner chats', () => {
  const rows = [
    { id: 'archived', botId: 'writer', archived: true },
    { id: 'deleted', botId: 'writer', botMissing: true },
    { id: 'room', group: { members: [{ id: 'writer' }] } },
    { id: 'other', botId: 'editor' },
  ];
  assert.equal(lastBotChat('writer', rows, ids(rows), () => ({ botId: 'writer' })), undefined);
  assert.equal(lastBotChat('writer', rows, ['draft'], () => ({ botId: 'editor' })), undefined);
});

test('navigation separates rooms, private contacts and ordinary chats without mixing their identities', () => {
  const group = { members: [{ id: 'writer' }, { id: 'editor' }] };
  const bots = [
    { id: 'editor', name: '编辑' },
    { id: 'unused' },
    { id: 'writer', name: '编辑', pinned: true },
    { id: 'project' },
    { id: 'draft' },
    { id: 'current' },
  ];
  const rows = [
    { id: 'r1', group },
    { id: 'w1', botId: 'writer', pinnedAt: 10 },
    { id: 'w2', botId: 'writer' },
    { id: 'ordinary' },
    { id: 'r2', group },
    { id: 'w3', botId: 'writer', archived: true },
    { id: 'project-chat', botId: 'project' },
  ];
  const drafts = [{ id: 'w4', botId: 'writer' }, { id: 'd1', botId: 'draft' }, { id: 'unsent' }];
  const { contacts, rooms, plain } = chatNavigation(rows, bots, drafts, 'current');
  assert.deepEqual(ids(rooms), ['r1', 'r2']);
  assert.deepEqual(ids(plain), ['ordinary']);
  assert.deepEqual(ids(contacts), ['writer', 'editor', 'unused', 'project', 'draft', 'current']);
  assert.deepEqual(ids(contacts[0].chats), ['w1', 'w2']);
  assert.deepEqual(ids(contacts[0].drafts), ['w4']);
  assert.deepEqual(ids(contacts[4].drafts), ['d1']);
  assert.equal(contacts[1].chats.length, 0);
});

test('unavailable and deleted contacts keep their own history without exposing unrelated bots', () => {
  const bots = [
    { id: 'blocked', unavailable: '不可用', pinned: true },
    { id: 'unused', unavailable: '不可用' },
  ];
  const rows = [
    { id: 'a', botId: 'deleted', botName: '作者', botMissing: true },
    { id: 'b', botId: 'blocked' },
    { id: 'c', botId: 'archived', archived: true },
  ];
  const { contacts } = chatNavigation(rows, bots, []);
  assert.deepEqual(ids(contacts), ['deleted', 'blocked']);
  assert.equal(contacts[0].bot, undefined);
  assert.equal(contacts[0].chats[0].botName, '作者');
  assert.equal(contacts[1].bot, bots[0]);
});

test('moving rooms never reorders pinned, ordinary or private chats hidden from that section', () => {
  const history = [
    { id: 'room-1', group: {} },
    { id: 'dm', botId: 'writer' },
    { id: 'pinned', group: {}, pinnedAt: 1 },
    { id: 'ordinary' },
    { id: 'room-2', group: {} },
  ];
  const list = orderChatHistory(history, []);
  const visible = list.movable.filter(item => item.group);
  assert.deepEqual(moveChatInHistory(list, 0, 1, visible), ['room-2', 'dm', 'pinned', 'ordinary', 'room-1']);
  assert.equal(moveChatInHistory(list, 0, 2, visible), undefined);
});

test('only repeated titles need a creation time in the related chat menu', () => {
  const [latest, named, older] = chatHistoryOptions([
    { id: 'b', title: '主笔、编辑', createdAt: 90000 },
    { id: 'c', title: '复盘', createdAt: 80000 },
    { id: 'a', title: '主笔、编辑', archived: true, createdAt: 1000 },
  ]);
  assert.equal(latest.label, '主笔、编辑');
  assert.equal(older.label, '已归档 · 主笔、编辑');
  assert.equal(named.description, undefined);
  assert.match(latest.description, /^创建于 /);
  assert.notEqual(latest.description, older.description);
  assert.deepEqual(ids([latest, named, older]), ['b', 'c', 'a']);
});

test('pins rank by newest pin with stable ties, independently of manual or recent order', () => {
  const history = [
    { id: 'new' }, { id: 'a', pinnedAt: 20 }, { id: 'b', pinnedAt: 20 },
    { id: 'c', pinnedAt: 30 }, { id: 'd' }, { id: 'e' },
  ];
  const list = orderChatHistory(history, ['e', 'b', 'a', 'd', 'c']);
  assert.deepEqual(ids(list.pinned), ['c', 'b', 'a']);
  assert.deepEqual(ids(list.movable), ['new', 'e', 'd']);
  assert.deepEqual(ids(list.rows), ['new', 'e', 'b', 'a', 'd', 'c']);
  assert.deepEqual(ids(orderChatHistory(history, []).pinned), ['c', 'a', 'b']);
  assert.deepEqual(ids(history), ['new', 'a', 'b', 'c', 'd', 'e']);
});

test('moving unpinned rows leaves pinned chats in their old slots on unpin', () => {
  const history = [{ id: 'a', pinnedAt: 200 }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
  const manual = ['c', 'a', 'b', 'd'];
  const list = orderChatHistory(history, manual);
  const reordered = moveChatInHistory(list, 0, 2);
  assert.deepEqual(reordered, ['b', 'a', 'd', 'c']);
  assert.equal(moveChatInHistory(list, 0, -1), undefined);
  const unpinned = history.map(({ id }) => ({ id }));
  assert.deepEqual(ids(orderChatHistory(unpinned, manual).movable), manual);
  assert.deepEqual(ids(orderChatHistory(unpinned, reordered).movable), reordered);
});

test('archive hides pins without losing them or interfering with archive ordering', () => {
  const chat = { id: 'old', archived: true, pinnedAt: 100 };
  const list = orderChatHistory([chat, { id: 'new', archived: true }], ['new', 'old']);
  assert.equal(isChatPinned(chat), false);
  assert.deepEqual(list.pinned, []);
  assert.deepEqual(ids(list.movable), ['new', 'old']);
  assert.deepEqual(moveChatInHistory(list, 1, 0), ['old', 'new']);
  assert.equal(isChatPinned({ ...chat, archived: false }), true);
});

test('Bot history menus resume unsent drafts only for the selected owner and never duplicate a saved conversation', async () => {
  const { botDraftActions, unsentChatDrafts } = await import('../../web/src/features/temporary-chat/chat-history-list.ts');
  const drafts = ['active', 'other', 'saved', 'draft'].map(id => ({
    id, botId: id === 'other' ? 'reader' : 'writer', label: '下一周',
  }));
  const remaining = unsentChatDrafts(drafts, [{ id: 'saved' }], 'active');
  const selected = [];
  const options = botDraftActions(remaining, 'writer', id => selected.push(id));
  assert.deepEqual(ids(options), ['draft']);
  assert.equal(options[0].description, '未发送的草稿');
  options[0].run();
  assert.deepEqual(selected, ['draft']);
});
