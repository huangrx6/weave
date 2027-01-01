'use strict';

require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const {
  listRequestEventFilterOptions, listTurnRequests, queryRequestEventsPage, readRequestEventDetail,
  serializeRequestEventsExport,
} = require('../../electron/main/domains/usage/request-events.cjs');

test('chat request names follow public mappings without changing the stored events', async t => {
  const db = getStudioDatabase();
  t.after(closeStudioDatabase);
  const options = { database: db };
  const query = filter => queryRequestEventsPage(filter, options);
  const candidates = conversationQuery => listRequestEventFilterOptions({ conversationQuery }, options).conversations;
  const detail = requestId => readRequestEventDetail({ requestId }, options).event;
  const raw = () => db.db.prepare('SELECT * FROM weave_request_events ORDER BY request_id').all();
  const workspace = '/project';
  const key = 'temp:weekly';
  const title = '周报 20%_完成';
  const project = db.insertConversation({ id: '7', publicId: 'weekly', title: '项目对话', workspace, kind: 'durable' });
  for (const [id, durableId] of [['weekly', 7], ['second', 8]]) {
    db.createTemporaryChat({ id, durableId, title: '原始标题', modelRef: 'test/model', thinkingLevel: 'off', hasImages: false });
  }
  const add = (requestId, attrs = {}) => db.recordRequestEvent({
    requestId, conversationPublicId: key, conversationId: key, conversationTitle: '历史快照',
    sourceKind: 'temporary', durableTaskId: '5', inputTokens: 8, ...attrs,
  });
  add('chat');
  add('title', { sourceKind: 'title' });
  add('old', { conversationId: '7' });
  add('compact', { conversationId: '7', sourceKind: 'compaction' });
  add('old-raw', { conversationPublicId: '' });
  add('project', { conversationPublicId: project.publicId, conversationId: '7', workspace, sourceKind: 'conversation' });
  add('unassigned', { conversationPublicId: '', conversationId: '8', conversationTitle: '' });
  add('same-name', { conversationPublicId: 'temp:second', conversationId: 'temp:second' });
  const snapshot = raw();
  db.updateTemporaryChat('weekly', { title, archived: true });
  db.updateTemporaryChat('second', { title });

  await t.test('the list, detail, turn, search, and both exports resolve current and old temp: IDs', () => {
    const page = query({ conversationId: key, query: '20%_' });
    const expected = ['chat', 'compact', 'old', 'old-raw', 'title'];
    assert.deepEqual(page.items.map(item => item.requestId).sort(), expected);
    assert.equal(page.summary.totalInputTokens, 40);
    assert.equal(query({ query: '20X_' }).totalCount, 0);
    const turn = listTurnRequests({ conversationId: key, taskIds: ['5'] }, options);
    assert.deepEqual(turn.items.map(item => item.requestId).sort(), expected);
    for (const event of [...page.items, ...turn.items, ...expected.map(detail)]) {
      assert.equal(event.conversationTitle, title);
      assert.equal(event.conversationPublicId, key);
      assert.equal(event.conversationExists, true);
      assert.equal(event.workspace, '');
    }
    assert.ok(serializeRequestEventsExport(page.items, 'csv').includes(title));
    assert.ok(JSON.parse(serializeRequestEventsExport(page.items, 'json')).every(item => item.conversationTitle === title));
  });

  await t.test('identical names, archive state and old numeric IDs cannot merge different owners', () => {
    const choices = candidates(title).sort((a, b) => b.requests - a.requests);
    assert.deepEqual(choices.map(item => [item.id, item.requests, item.exists, item.archived]), [
      [key, 5, true, true], ['temp:second', 1, true, false],
    ]);
    assert.deepEqual(query({ conversationId: '7' }).items.map(item => item.requestId), ['project']);
    assert.deepEqual(query({ workspace }).items.map(item => item.requestId), ['project']);
    assert.equal(detail('project').conversationTitle, '项目对话');
    const threadTargets = { publicOwners: new Map(), durableOwners: new Map([['7', 'owner']]) };
    assert.deepEqual(db.queryRequestEvents({ threadTargets }).items.map(item => item.requestId), ['project']);
    assert.equal(detail('unassigned').conversationTitle, '');
    assert.equal(detail('unassigned').conversationExists, false);
    assert.equal(candidates('').length, 3);
    assert.equal(query({}).totalCount, snapshot.length);
  });

  await t.test('deletion falls back to the stored title and does not use the same project ID or another chat', () => {
    db.deleteTemporaryChat('weekly');
    assert.equal(detail('chat').conversationExists, false);
    assert.equal(detail('old').conversationTitle, '历史快照');
    assert.equal(detail('old-raw').conversationExists, false);
    assert.equal(query({ conversationId: key }).totalCount, 5);
    assert.equal(query({ query: title }).totalCount, 1);
    const deleted = candidates('历史快照').find(item => item.id === key);
    assert.equal(deleted.exists, false);
    assert.equal(deleted.archived, false);
    assert.equal(deleted.requests, 5);
    assert.deepEqual(raw(), snapshot);
  });
});
