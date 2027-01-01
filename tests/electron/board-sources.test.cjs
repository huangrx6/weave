'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { createBoardSources, blocksHash, normalizeRef, refKey } = require('../../electron/main/domains/board/sources.cjs');
const { migrateBoardV1 } = require('../../electron/main/core/db/board-v1.cjs');

const roomId = 'room-a', actor = 'owner';
function answer(i, overrides = {}) {
  return {
    roomId, sourceId: 's' + i, versionId: 'v1', kind: 'answer', title: '回执确认 ' + i, updatedAt: i,
    author: '成员' + (i % 7), memberId: 'm' + (i % 8), batchId: 'b' + (i % 12), batch: '第 ' + (i % 12) + ' 批',
    task: '测试', turn: i + 1,
    locator: { threadId: 'private-thread', eventId: 'private-event-' + i, taskId: 'private-task' },
    blocks: [
      { id: 'q', role: 'question', text: '为什么？' },
      { id: 'a', role: 'answer', text: '重复\r\n重复😀第二段', thinking: 'private-reasoning' },
      { id: 'b', role: 'answer', text: '继续', path: '/private/path' },
    ],
    ...overrides,
  };
}

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateBoardV1(db);
  const owners = new Map(), denied = new Set(), reads = [];
  const index = createBoardSources({
    db,
    authorizeSource: input => input.actor === actor && !denied.has(input.sourceId)
      && input.locator.eventId?.startsWith('private-event-') && !denied.has(input.purpose),
    authorizeLocal: input => input.actor === actor && !denied.has(input.sourceId),
    readSource(input) {
      reads.push(input);
      return owners.get(refKey(input));
    },
    canWrite: user => user.actor === actor,
  });
  function keep(record) {
    owners.set(refKey(record), record);
    return record;
  }
  function publish(record) {
    return index.publish(keep(record));
  }
  return { db, index, keep, publish, denied, reads };
}

test('long previews mark truncation without splitting emoji or shortening the source', t => {
  const { index, publish } = fixture(t);
  const text = '例'.repeat(118) + '😀继续阅读';
  const row = answer(1, { blocks: [{ id: 'a', role: 'answer', text }] });
  publish(row);
  const ref = { roomId, sourceId: row.sourceId, versionId: row.versionId };
  assert.equal(index.summary(ref, actor).excerpt, '例'.repeat(118) + '…');
  assert.equal(index.readSource({ roomId, ref }, actor).blocks[0].text, text);
});

test('board indexes 480 → 540 rounds with stable pages and no eager body reads or layout writes', t => {
  const { db, index, keep, reads, publish, denied } = fixture(t);
  const records = Array.from({ length: 480 }, (_, i) => keep(answer(i, { updatedAt: 100 })));
  index.rebuild(roomId, records);
  const first = index.sources({ roomId, limit: 20 }, actor);
  assert.equal(first.partial, false);
  assert.equal(first.members.length, 8);
  assert.equal(first.batches.length, 12);
  assert.equal(first.total, 480);
  assert.equal(first.items.length, 20);
  assert.deepEqual(first.items[0].actions, ['read', 'request']);
  assert.doesNotMatch(JSON.stringify(first), /private|blocks|locator/);
  for (let i = 480; i < 540; i++) publish(answer(i, { updatedAt: 50 }));
  publish(answer(1, { versionId: 'v2', updatedAt: 1000 }));
  const all = [...first.items];
  let cursor = first.next;
  while (cursor) {
    const next = index.sources({ roomId, cursor }, actor);
    assert.equal(next.total, 480);
    assert.equal(next.sourceRevision, first.sourceRevision);
    all.push(...next.items);
    cursor = next.next;
  }
  assert.equal(new Set(all.map(item => item.sourceId)).size, 480);
  assert.ok(all.every(item => item.versionId === 'v1'));
  assert.equal(index.sources({ roomId }, actor).total, 540);
  assert.equal(index.sources({ roomId: 'room-b' }, actor).total, 0);
  assert.equal(index.sources({ roomId }, 'member').total, 0);
  assert.equal(index.sources({ roomId, kind: 'answer', memberId: 'm1', batchId: 'b1', query: '第 2 轮' }, actor).total, 1);
  assert.throws(() => index.sources({ roomId: 'room-b', cursor: first.next }, actor), { code: 'range' });
  denied.add('request');
  assert.deepEqual(index.sources({ roomId }, actor).items[0].actions, ['read']);
  assert.equal(reads.length, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_board_sources WHERE blocks_json IS NOT NULL').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_boards').get().n, 0);
});

test('board immutable versions use owner-visible blocks only and fail closed on stale or foreign content', t => {
  const { index, publish, denied, reads } = fixture(t);
  const source = answer(1);
  const original = publish(source);
  const next = publish(answer(1, { versionId: 'v2', title: '新版' }));
  assert.equal(index.summary(original, actor).latestVersionId, next.versionId);
  assert.equal(index.summary(original, actor).title, source.title);
  assert.equal(index.sources({ roomId }, actor).total, 1);
  assert.equal(index.sources({ roomId }, actor).items[0].title, '新版');
  assert.throws(() => index.publish({ ...source, title: '覆盖' }), { code: 'version' });
  assert.throws(() => index.publish({ ...source, sourceId: 'board:note' }), { code: 'forbidden' });
  assert.throws(() => index.publish({ ...source, sourceId: 'handoff:receipt' }), { code: 'forbidden' });
  assert.throws(() => index.publish({ ...source, locator: { roomId: 'room-b' } }), { code: 'scope' });
  assert.throws(() => index.readSource({ roomId: 'room-b', ref: original }, actor), { code: 'scope' });
  assert.throws(() => index.resolve({ ...original, versionId: 'v3' }, actor), { code: 'version' });
  assert.throws(() => index.resolve(original, 'member'), { code: 'forbidden' });
  denied.add('request');
  assert.throws(() => index.resolve(original, actor), { code: 'forbidden' });
  assert.equal(reads.length, 0);
  const body = index.readSource({ roomId, ref: original }, actor);
  assert.doesNotMatch(JSON.stringify(body), /private|thinking|path/);
  assert.equal(body.blocks[1].text, '重复\n重复😀第二段');
  denied.clear();
  source.blocks[1].text = '替换为不同原文';
  assert.throws(() => index.resolve(original, actor), { code: 'version' });
  source.roomId = 'room-b';
  assert.throws(() => index.resolve(original, actor), { code: 'scope' });
  source.roomId = roomId;
  source.truncated = true;
  assert.throws(() => index.resolve(original, actor), { code: 'invalidated' });
  assert.throws(() => index.publish(answer(9, { blocks: [{ id: 'a', role: 'thinking', text: 'hidden' }] })),
    { code: 'invalidated' });
  assert.throws(() => index.publish({ ...source, roomId: undefined }), { code: 'scope' });
});

test('board exact UTF-16 ranges are anchored to LF blocks and retained independently of layout', t => {
  const { db, index, publish, denied } = fixture(t);
  const source = answer(1);
  const ref = publish(source);
  const range = (start, end, blockId = 'a') => ({ blockId, start, end });
  const snippet = { ...ref, excerpt: '伪造内容', ranges: [range(3, 5), range(5, 7), range(0, 2, 'b')] };
  const saved = index.retain(snippet, actor);
  assert.equal(saved.text, '重复😀\n继续');
  assert.deepEqual(saved.ref.ranges, [range(3, 7), range(0, 2, 'b')]);
  assert.equal(refKey(saved.ref), refKey(snippet));
  assert.equal(index.summary(snippet, actor).excerpt, saved.text);
  assert.equal(index.resolve(snippet, actor).text, saved.text);
  assert.equal(index.resolve({ ...ref, part: 'question' }, actor).text, '为什么？');
  assert.equal(index.resolve({ ...ref, part: 'answer' }, actor).text, '重复\n重复😀第二段\n继续');
  assert.equal(index.resolve({ ...ref, part: 'turn' }, actor).text, '为什么？\n重复\n重复😀第二段\n继续');
  assert.equal(index.readSource({ roomId, ref: snippet }, actor).blocks[1].text, '重复\n重复😀第二段');
  for (const ranges of [[], [range(-1, 1)], [range(1, 1)], [range(3, 6)], [range(6, 7)],
    [range(5, 6), range(6, 7)], [range(0, 2), range(1, 3)], [range(0, 1, 'b'), range(0, 1)],
    [range(0, 2, 'missing')], [range(0, 11)], [range(0, 1.5)]]) {
    assert.throws(() => index.resolve({ ...ref, ranges }, actor), { code: 'range' });
  }
  assert.throws(() => normalizeRef({ ...snippet, part: 'answer' }), { code: 'range' });
  denied.add(ref.sourceId);
  assert.throws(() => index.summary(snippet, actor), { code: 'forbidden' });
  assert.equal(index.sources({ roomId }, actor).total, 0);
  index.invalidate(ref);
  denied.clear();
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_board_source_quotes').get().n, 0);
  assert.throws(() => index.summary(snippet, actor), { code: 'invalidated' });
  assert.throws(() => publish(source), { code: 'invalidated' });
});

test('board rejects incomplete whole answers and preserves explicit stable snippets, local versions and untruncated input', t => {
  const { index, publish, keep } = fixture(t);
  const source = answer(1, { status: 'running' });
  source.blocks[1].stable = true;
  const ref = publish(source);
  assert.throws(() => index.resolve(ref, actor), { code: 'invalidated' });
  const slice = { ...ref, ranges: [{ blockId: 'a', start: 3, end: 7 }] };
  assert.equal(index.resolve(slice, actor).text, '重复😀');
  assert.throws(() => index.resolve({ ...ref, ranges: [{ blockId: 'b', start: 0, end: 1 }] }, actor), { code: 'invalidated' });
  const long = '原文'.repeat(30_000) + '文末';
  const large = keep(answer(2, { blocks: [{ id: 'a', role: 'answer', text: long }] }));
  const hashed = index.publish({ ...large, blocks: undefined, contentHash: blocksHash(large.blocks) });
  assert.equal(index.resolve(hashed, actor).text, long);
  const local = { roomId, sourceId: 'board:answer', versionId: 'v2', title: '回复', kind: 'answer',
    blocks: [{ id: 'a', role: 'answer', text: '新版' }] };
  const current = index.publishLocal(local);
  const old = index.publishLocal({ ...local, status: 'stopped', versionId: 'v1', latest: false });
  assert.equal(index.summary(old, actor).latestVersionId, current.versionId);
  assert.equal(index.readSource({ roomId, ref: old }, actor).blocks[0].text, '新版');
  assert.throws(() => index.resolve(old, actor), { code: 'invalidated' });
  assert.throws(() => index.resolve(current, 'member'), { code: 'forbidden' });
});

test('board one-hop traversal requires evidence and projects exact input arrows from frozen dependencies', t => {
  const { db, index, publish, denied, reads } = fixture(t);
  db.prepare('INSERT INTO weave_boards VALUES (?,?,1)').run(roomId, 'board-1');
  const history = Array.from({ length: 22 }, (_, i) => publish(answer(i)));
  const target = index.publishLocal({
    roomId, sourceId: 'board:note:n', versionId: 'v1', kind: 'note', title: '结论',
    blocks: [{ id: 'n', role: 'text', text: '结论' }],
  });
  const input = history[1];
  db.prepare('INSERT INTO weave_board_dependencies VALUES (?,?,?,?,?,?,?)')
    .run(roomId, target.sourceId, target.versionId, 0, input.sourceId, input.versionId, JSON.stringify(input));
  for (const [i, from] of history.slice(0, 20).entries()) {
    const edge = { from, to: target, evidence: 'reference', relation: '原始引用', id: 'proof-' + i };
    assert.equal(index.link(edge), true);
    assert.equal(index.link(edge), false);
  }
  assert.equal(index.link({ from: history[20], to: target, evidence: 'inferred', relation: '邻近', id: 'next' }), false);
  assert.equal(index.link({ from: history[20], to: target, evidence: 'parent', relation: '父节点' }), false);
  assert.equal(index.link({ from: history[21], to: history[1], evidence: 'task', relation: '任务', id: 'task' }), true);
  assert.throws(() => index.link({ from: history[20], to: { ...target, roomId: 'room-b' } }), { code: 'scope' });
  const query = { roomId, ref: target, direction: 'in', limit: 100 };
  const first = index.neighbors(query, actor);
  assert.equal(first.total, 20);
  assert.equal(first.items.length, 6);
  assert.equal(first.items[0].source.sourceId, input.sourceId);
  assert.equal(first.items[0].group, 'input');
  assert.equal(first.items[0].relation, '本次引用 · 原始引用');
  assert.doesNotMatch(JSON.stringify(first), /proof-|private|locator/);
  assert.equal(index.neighbors({ roomId, ref: input, direction: 'out' }, actor).items[0].group, 'usage');
  denied.add(history[5].sourceId);
  const references = index.readSource({ roomId, ref: target }, actor).references;
  assert.equal(references.length, 6);
  assert.ok(!references.some(item => item.sourceId === history[5].sourceId));
  const rest = index.neighbors({ ...query, cursor: first.next }, actor);
  assert.equal(rest.total, 19);
  assert.ok(!rest.items.some(item => item.source.sourceId === history[5].sourceId));
  assert.equal(reads.length, 0);
  index.invalidate(input);
  assert.equal(index.neighbors(query, actor).total, 18);
});

test('board rebuild is atomic, tracks partial coverage and removes only old external projections', t => {
  const { db, index, publish, keep } = fixture(t);
  const source = publish(answer(1));
  const local = index.publishLocal({ roomId, sourceId: 'board:note', versionId: '1', kind: 'note', title: '手写',
    blocks: [{ id: 'a', role: 'text', text: '笔记' }] });
  index.rebuild(roomId, [keep(answer(2))], { partial: true });
  assert.equal(index.sources({ roomId }, actor).partial, true);
  assert.equal(index.sources({ roomId }, actor).total, 3);
  const before = index.revision(roomId);
  assert.throws(() => index.rebuild(roomId, [answer(3), answer(4, { roomId: 'other' })]), { code: 'scope' });
  assert.equal(index.revision(roomId), before);
  assert.deepEqual(index.missing(roomId, [answer(2)]), [source.sourceId]);
  index.rebuild(roomId, [answer(2)]);
  assert.equal(index.sources({ roomId }, actor).partial, false);
  assert.equal(index.sources({ roomId }, actor).total, 2);
  assert.equal(index.resolve(local, actor).text, '笔记');
  assert.throws(() => index.resolve(source, actor), { code: 'invalidated' });
  index.invalidate({ roomId, sourceId: 's2' });
  assert.throws(() => publish(answer(2, { versionId: 'v3' })), { code: 'invalidated' });
  index.clearRoom(roomId);
  assert.equal(index.revision(roomId), 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_board_sources').get().n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_board_source_revoked').get().n, 0);
});

test('board files, images and tool output require fresh share grants and exact bytes with no path passthrough', t => {
  const { index, publish } = fixture(t);
  const text = 'Ａ\r\nＢ';
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const file = answer(1, { kind: 'file', mimeType: 'text/plain', sizeBytes: Buffer.byteLength(text),
    blocks: [{ id: 'a', role: 'text', text }], contentHash: hash(text), shareable: true, path: '/private/secret' });
  const ref = publish(file);
  assert.equal(index.resolve({ ...ref, path: '/untrusted' }, actor).text, 'Ａ\nＢ');
  assert.equal(index.resolve({ ...ref, ranges: [{ blockId: 'a', start: 2, end: 3 }] }, actor).text, 'Ｂ');
  file.blocks[0].text = 'Ｂ\r\nＢ';
  assert.throws(() => index.resolve(ref, actor), { code: 'version' });
  file.shareable = false;
  assert.throws(() => index.resolve(ref, actor, 'handoff'), { code: 'forbidden' });
  assert.throws(() => index.publish({ ...file, kind: 'tool' }), { code: 'forbidden' });
  assert.throws(() => index.publish({ ...file, shareable: true, mimeType: 'application/javascript' }), { code: 'forbidden' });
  assert.throws(() => index.publish({ ...file, shareable: true, sizeBytes: 20_000_000 }), { code: 'limit' });
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/juQAAAAASUVORK5CYII=';
  const bytes = Buffer.from(data, 'base64');
  const picture = answer(2, { kind: 'image', shareable: true, mimeType: 'image/png', sizeBytes: bytes.length,
    contentHash: hash(bytes), blocks: undefined, attachment: { data, path: '/private/camera' } });
  const photo = publish(picture);
  const resolved = index.resolve(photo, actor);
  assert.deepEqual(resolved.attachment, { type: 'image', mimeType: 'image/png', data });
  assert.doesNotMatch(JSON.stringify(index.readSource({ roomId, ref: photo }, actor)), /private|camera|iVBOR/);
  assert.throws(() => index.resolve({ ...photo, ranges: [{ blockId: 'a', start: 0, end: 1 }] }, actor), { code: 'range' });
  const mislabeled = publish({ ...picture, sourceId: 's3', mimeType: 'image/jpeg' });
  assert.throws(() => index.resolve(mislabeled, actor), { code: 'forbidden' });
  picture.attachment.data = 'X' + data.slice(1);
  assert.throws(() => index.resolve(photo, actor), { code: 'version' });
});
