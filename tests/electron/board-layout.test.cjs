'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { migrateLayout, migrateSources } = require('../../electron/main/core/db/board-v1.cjs');
const { createBoardLayout } = require('../../electron/main/domains/board/layout.cjs');
const { fail } = require('../../electron/main/domains/board/errors.cjs');
const { canonicalRef } = require('../../electron/main/domains/board/source-text.cjs');
const { createBoardSources } = require('../../electron/main/domains/board/sources.cjs');

const ref = { roomId: 'room', sourceId: 'source', versionId: 'v1' };
const quote = { ...ref, ranges: [{ blockId: 'a', start: 1, end: 3 }] };
const view = { x: 10, y: 30, zoom: 1.5, direction: 'right', selected: [] };

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE weave_boards(room_id TEXT PRIMARY KEY, board_id TEXT UNIQUE);
    INSERT INTO weave_boards VALUES ('room','board')`);
  migrateLayout(db);
  const scope = { ...db.prepare('SELECT room_id AS roomId,board_id AS boardId FROM weave_boards').get(),
    revision: 0, windowId: 'one', actor: 'owner' };
  const notes = [];
  function summarize({ actor }, input) {
    if (actor !== 'owner') fail('forbidden', input.sourceId);
    return { ...input, kind: 'answer', status: 'complete', title: '可信标题', excerpt: '可信摘录' };
  }
  const layout = createBoardLayout({ db, summarize,
    resolveRef(current, input) {
      summarize(current, input);
      return canonicalRef(input);
    },
    publishNote(current, card) {
      notes.push(card.text);
      return { roomId: current.roomId, sourceId: 'board:note:' + card.id, versionId: 'n' + notes.length };
    },
  });
  function edit(input, context = {}) {
    db.exec('BEGIN');
    try {
      layout.edit({ ...scope, ...context }, { revision: scope.revision, ...input }, scope.revision + 1);
      db.exec('COMMIT');
      scope.revision++;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return layout.snapshot({ ...scope, ...context });
  }
  return { db, scope, notes, layout, edit };
}

test('layout stores only refs, deduplicates adjacent ranges and locates the original placement', t => {
  const { db, scope, layout, edit } = fixture(t);
  const source = { ...ref, title: '伪造', excerpt: '伪造', ranges: [
    { blockId: 'a', start: 1, end: 2 }, { blockId: 'a', start: 2, end: 3 },
  ] };
  const first = edit({ cards: [
    { id: 'quote', kind: 'source', source, x: 50, y: 70, title: '伪造' },
    { id: 'all', kind: 'source', source: ref },
    { id: 'draft', kind: 'draft', materials: [source, ref, quote] },
  ] });
  assert.equal(first.cards[0].title, '可信标题');
  assert.deepEqual(layout.getCard(scope, 'draft').materials, [quote, ref]);
  const second = edit({ cards: [{ id: 'alias', kind: 'source', source: quote, x: 99 }],
    view: { ...view, selected: ['alias'] },
    links: [{ id: 'link', from: 'alias', to: 'draft', title: '一条命名关联' }] });
  assert.deepEqual(second.view.selected, ['quote']);
  assert.equal(second.cards.length, 3);
  assert.equal(second.cards[0].x, 50);
  assert.equal(second.links[0].from, 'quote');
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM weave_board_items').all()), /伪造|可信摘录/);
  edit({ remove: { cards: ['quote'] } });
  assert.deepEqual(layout.getCard(scope, 'draft').materials, [quote, ref]);
  const restored = edit({ cards: [{ id: 'again', kind: 'source', source: quote }] });
  assert.equal(restored.cards.length, 3);
  assert.equal(restored.cards[0].hidden, false);
  assert.throws(() => edit({ cards: [{ id: 'draft', materials: [{ ...quote, roomId: 'other' }] }] }), { code: 'scope' });
});

test('window-local view, independent object revisions and conflicting note copies survive reopening', t => {
  const { scope, notes, layout, edit } = fixture(t);
  const first = edit({ cards: [{ id: 'a', kind: 'note', text: '原句' }, { id: 'b', kind: 'draft' }], view });
  const second = edit({ cards: [{ id: 'a', text: '甲' }] });
  assert.notEqual(first.cards[0].source.versionId, second.cards[0].source.versionId);
  edit({ revision: first.cards[1].revision, cards: [{ id: 'b', text: '另一份草稿' }] });
  const other = edit({ revision: first.cards[0].revision, cards: [{ ...first.cards[0], text: '乙' }],
    view: { ...view, x: 99, selected: ['a'] } }, { windowId: 'two' });
  assert.deepEqual(other.cards.map(c => c.text), ['甲', '另一份草稿', '乙']);
  assert.equal(other.cards[2].conflictOf, 'a');
  assert.notEqual(other.cards[2].source.sourceId, other.cards[0].source.sourceId);
  assert.deepEqual(other.view.selected, [other.cards[2].id]);
  assert.deepEqual(layout.snapshot(scope).view, view);
  edit({ cards: [{ id: 'a', x: 500, pinned: true }] });
  assert.deepEqual(notes, ['原句', '甲', '乙']);
  assert.throws(() => edit({ cards: [{ id: 'a', x: 10 }] }), { code: 'conflict' });
});

test('large manual layout preserves collapsed groups, validates ownership atomically and rejects stale deletion undo', t => {
  const { scope, layout, edit } = fixture(t);
  const cards = Array.from({ length: 200 }, (_, i) => ({ id: String(i), kind: 'draft', x: i * 100, y: i }));
  const groups = [cards.slice(0, 5), cards.slice(5, 9)].map((items, i) => ({
    id: 'g' + i, title: '组' + i, cardIds: items.map(card => card.id), collapsed: true,
  }));
  const first = edit({ cards, groups });
  assert.equal(first.groups.length, 2);
  assert.throws(() => edit({ cards: [{ id: '1', x: 12 }], groups: [
    ...groups, { id: 'invalid', cardIds: ['1'] },
  ] }), { code: 'conflict' });
  assert.deepEqual(layout.snapshot(scope), first);
  edit({ remove: { groups: ['g0'] } });
  assert.throws(() => edit({ groups, revision: 1 }), { code: 'conflict' });
  const last = edit({ cards: [{ id: '190', x: 3 }] });
  assert.equal(last.groups.length, 1);
  assert.deepEqual(last.groups[0], first.groups[1]);
  assert.equal(last.cards.length, 200);
  assert.deepEqual(last.cards[1], first.cards[1]);
});

test('accepted versions freeze the question and ordered inputs, even on removal', t => {
  const { scope, layout, edit } = fixture(t);
  for (const n of [1, 2]) {
    layout.explain(scope, { targetId: 'q', requestId: 'r' + n,
      plan: { anchor: ref, mode: 'plain', text: '问题', model: 'm' + n, materials: [ref, quote], attachments: [] },
      source: { ...ref, sourceId: 'board:q', versionId: 'v' + n } }, ++scope.revision);
  }
  assert.throws(() => edit({ cards: [{ id: 'q', text: '其他问题' }] }), { code: 'conflict' });
  assert.throws(() => edit({ cards: [{ id: 'q', materials: [quote, ref] }] }), { code: 'conflict' });
  assert.throws(() => edit({ cards: [{ id: 'q', source: ref }] }), { code: 'version' });
  const answer = edit({ cards: [{ id: 'q', requestId: '伪造', versions: [], hidden: true }] }).cards[0];
  assert.equal(answer.requestId, 'r2');
  assert.deepEqual(answer.versions.map(v => v.versionId), ['v1', 'v2']);
  assert.equal(answer.model, 'm2');
  assert.equal(answer.hidden, true);
  assert.deepEqual(layout.getCard(scope, 'q').materials, [ref, quote]);
});

test('a later notebook edit and re-add never retarget a frozen input to the latest version', t => {
  const { db, scope } = fixture(t);
  migrateSources(db);
  const sources = createBoardSources({ db, authorizeLocal: ({ actor }) => actor === scope.actor });
  const layout = createBoardLayout({ db,
    resolveRef: (s, source) => sources.retain(source, s.actor).ref,
    summarize: (s, source) => sources.summary(source, s.actor),
    publishNote: (s, card) => sources.publishLocal({ roomId: s.roomId, sourceId: 'board:note:' + card.id,
      kind: 'note', title: card.title, versionId: 'n' + s.revision,
      blocks: [{ id: 'note', role: 'text', text: card.text }] }),
  });
  function save(...cards) {
    layout.edit(scope, { revision: scope.revision, cards }, scope.revision + 1);
    scope.revision++;
  }
  save({ id: 'n', kind: 'note', text: '原版', x: 75, y: 10 });
  const original = layout.snapshot(scope).cards[0].source;
  save({ id: 'n', text: '新版' });
  const current = layout.snapshot(scope).cards[0].source;
  const answer = sources.publishLocal({ roomId: scope.roomId, sourceId: 'board:answer', kind: 'answer',
    title: '回答', versionId: 'response', blocks: [{ id: 'a', role: 'answer', text: '已核对' }] });
  layout.explain(scope, { requestId: 'req', targetId: 'q', source: answer,
    plan: { anchor: original, mode: 'plain', text: '核对', model: 'm1', materials: [original], attachments: [] } }, ++scope.revision);
  save({ id: 'n', hidden: true });
  save({ id: 'old', kind: 'source', source: original }, { id: 'latest', kind: 'source', source: current });
  const [note, question, old] = layout.snapshot(scope).cards;
  assert.equal(note.id, 'n');
  assert.equal(note.hidden, false);
  assert.equal(note.x, 75);
  assert.equal(note.source.excerpt, '新版');
  assert.equal(old.source.excerpt, '原版');
  assert.equal(question.materials[0].versionId, original.versionId);
  assert.equal(question.materials[0].latestVersionId, current.versionId);
  assert.equal(sources.resolve(question.materials[0], scope.actor).text, '原版');
});

test('permission loss redacts the next snapshot and deletion never restores cached text', t => {
  const { db, scope, layout, edit } = fixture(t);
  edit({ cards: [
    { id: 'source', kind: 'source', source: quote, renamed: true, title: '敏感标题' },
    { id: 'draft', kind: 'draft', text: '手写', attachments: [ref] },
    { id: 'note', kind: 'note', text: '摘录副本', materials: [quote] },
  ] });
  assert.doesNotMatch(JSON.stringify(layout.snapshot({ ...scope, actor: 'visitor' })), /可信|敏感标题|摘录副本|手写/);
  assert.deepEqual(layout.dependencies(scope, { ...ref, versionId: 'v2' }), []);
  assert.deepEqual(layout.dependencies(scope, ref), ['source', 'draft', 'note']);
  layout.invalidate(scope, { roomId: ref.roomId, sourceId: ref.sourceId }, ++scope.revision);
  const [card, draft, note] = layout.snapshot(scope).cards;
  assert.equal(card.source.status, 'unavailable');
  assert.equal(note.source.status, 'unavailable');
  assert.equal(draft.text, '手写');
  assert.equal(draft.needsReview, true);
  assert.deepEqual(draft.attachments, []);
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM weave_board_items').all()), /摘录副本|敏感标题/);
  assert.throws(() => edit({ cards: [{ id: 'note', text: '摘录副本' }] }), { code: 'invalidated' });
  layout.purge(scope);
  assert.deepEqual(layout.snapshot(scope).cards, []);
});
