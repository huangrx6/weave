import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inverseEdit, mergeBoard, patchCard, removePlacement, visibleCards,
} from '../../web/src/features/board/space/board-operations.ts';
import { BoardSession, canResume, inProgress } from '../../web/src/features/board/space/board-session.ts';
import { followUpInput, verifyPreview } from '../../web/src/features/board/space/follow-up.ts';

const scope = { roomId: 'A', boardId: 'board-A' };
const item = {
  roomId: 'A', sourceId: 'test', versionId: 'v1', title: '测试回执', status: 'complete', kind: 'answer', excerpt: '公开摘录',
};
const draft = {
  id: 'd', kind: 'draft', title: '新问题', text: '是否需要重试？', model: 'local', materials: [item], attachments: [], x: 0, y: 0,
};
const paused = { ...draft, kind: 'answer', requestId: 'paused',
  source: { ...item, sourceId: 'result', status: 'paused' } };
const snapshot = (...cards) => ({
  ...scope, cards, revision: 1, sourceRevision: 1, groups: [], links: [],
  view: { x: 0, y: 0, zoom: 1, selected: ['d'], direction: 'down' },
});

test('连续暂停保留前一版，只能在当前可用的最新暂停版本上继续', () => {
  const first = { ...item, status: 'paused' };
  const next = { ...first, versionId: 'v2' };
  const card = { ...draft, kind: 'answer', requestId: 'second', source: next, versions: [first, next] };
  assert.equal(canResume(card), true);
  assert.equal(inProgress(card), false);
  for (const patch of [{ source: first }, { hidden: true }, { invalidated: true }, { needsReview: true },
    { requestId: undefined }, { source: { ...next, latestVersionId: 'v3' } },
    { source: { ...next, status: 'stopping' } }, { source: { ...next, status: 'stopped' } }]) {
    assert.equal(canResume({ ...card, ...patch }), false);
  }
});

// A deliberately small, revisioned store. Unexpected reads/writes fail the
// tests instead of using an application profile, executor, or live IPC.
function store(initial) {
  let current = structuredClone(initial);
  const submissions = [], lookups = [], edits = [];
  const read = () => structuredClone(current);
  const client = {
    open: async () => read(),
    changes: async () => read(),
    async edit(input) {
      edits.push(input);
      if (input.revision !== current.revision) throw Object.assign(Error('修订冲突'), { code: 'conflict' });
      const cards = new Map(current.cards.map(card => [card.id, card]));
      for (const card of input.cards ?? []) cards.set(card.id, card);
      current = { ...current, cards: [...cards.values()], view: input.view ?? current.view, revision: current.revision + 1 };
      return read();
    },
    async preview({ targetId, resumeFrom }) {
      const { model, text, materials, attachments, requestId } = current.cards.find(c => c.id === targetId);
      assert.equal(requestId, resumeFrom);
      const items = [...materials, ...attachments].map(ref => ({ ref, title: '材料', text: '公开原文' }));
      return { previewId: 'p', model, text, items, estimatedTokens: 9, resumeText: '已生成内容' };
    },
    async submit(input) {
      submissions.push(input);
      current = patchCard(current, input.targetId, { requestId: input.requestId, source: { ...item, sourceId: 'result', versionId: 'v2' } });
      current.revision++;
      return read();
    },
    async inspect(input) {
      lookups.push(input);
      return read();
    },
  };
  return { client, read, submissions, lookups, edits, replace(next) { current = structuredClone(next); } };
}

test('拒绝跨空间的材料、附件和快照。只读空间保留本窗视野而不提交写入', async () => {
  for (const field of ['materials', 'attachments']) {
    const other = { ...draft, [field]: [{ ...item, roomId: 'other' }] };
    assert.throws(() => followUpInput(scope, snapshot(other), other, 'recipient', other.text), /工作空间/);
  }
  const original = snapshot(draft);
  for (const key of ['roomId', 'boardId']) {
    const session = new BoardSession({ changes: async () => ({ ...snapshot(), [key]: 'other' }) }, original);
    await session.refresh();
    assert.match(session.snapshot().error, /工作空间/);
    assert.deepEqual(session.snapshot().doc, original);
  }
  const db = store({ ...original, readOnly: true });
  const session = new BoardSession(db.client, db.read());
  session.change({ ...snapshot(), view: { ...original.view, zoom: .6 } });
  await session.flush();
  await assert.rejects(session.previewResume('paused'), /权限/);
  assert.equal(session.snapshot().doc.view.zoom, .6);
  assert.deepEqual(session.snapshot().doc.cards, [draft]);
  assert.equal(db.edits.length, 0);
});

test('预览后修改问题、接收人、选段或附件会失效。来源修订变化也要求重新预览后续写', async () => {
  const request = card => followUpInput(scope, snapshot(card), card, card.recipientId || 'manager', card.text);
  const initial = request(draft);
  const prior = { ...initial, digest: 'validated', items: initial.materials.map(ref => ({ ref })) };
  verifyPreview(initial, prior);
  for (const patch of [{ text: '另一问题' }, { recipientId: 'another' }, { attachments: [{ ...item, sourceId: 'file', kind: 'file' }] },
    { materials: [{ ...item, ranges: [{ blockId: 'p', start: 0, end: 1 }] }] }]) {
    const db = store(snapshot(draft));
    const session = new BoardSession(db.client, db.read());
    session.change(patchCard(session.snapshot().doc, 'd', patch));
    assert.throws(() => verifyPreview(request(session.snapshot().doc.cards[0]), prior), /预览/);
    await session.flush();
    assert.equal(db.submissions.length, 0);
    assert.deepEqual(db.read().cards[0], { ...draft, ...patch });
  }
  const db = store(snapshot(paused));
  const session = new BoardSession(db.client, db.read());
  const preview = await session.previewResume(paused.requestId);
  db.replace({ ...db.read(), sourceRevision: 2 });
  await session.refresh();
  await assert.rejects(session.resume(paused.requestId, preview), /预览/);
  assert.equal(db.submissions.length, 0);
});

test('双击续写、响应丢失时仅按原请求查验，不重新提交，也不能重复使用预览', async () => {
  const db = store(snapshot(paused));
  const session = new BoardSession({
    ...db.client,
    async submit(input) { await db.client.submit(input); throw Error('响应丢失'); },
  }, db.read());
  const preview = await session.previewResume(paused.requestId);
  const results = await Promise.allSettled([session.resume(paused.requestId, preview), session.resume(paused.requestId, preview)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const { requestId } = db.submissions[0];
  assert.ok(requestId);
  assert.deepEqual(db.lookups, [{ ...scope, requestId, targetId: 'd' }]);
  assert.equal(session.snapshot().doc.cards[0].requestId, requestId);
  await assert.rejects(session.resume(paused.requestId, preview));
  assert.equal(db.submissions.length, 1);
});

test('查验没有原请求的回执时，保留暂停内容且不自动补发', async () => {
  const db = store(snapshot(paused));
  const session = new BoardSession({
    ...db.client,
    async submit(input) { db.submissions.push(input); throw Error('未确认'); },
  }, db.read());
  const preview = await session.previewResume(paused.requestId);
  await assert.rejects(session.resume(paused.requestId, preview), /未确认/);
  await session.refresh();
  assert.equal(db.lookups.length, 1);
  assert.equal(db.submissions.length, 1);
  assert.deepEqual(session.snapshot().doc.cards, [paused]);
});

test('撤销连接和移动保留后续编辑，不改变已发送的清单、请求标识和回答', async () => {
  const original = snapshot(draft);
  const changed = patchCard(original, 'd', { x: 45, materials: [] });
  const undo = inverseEdit(original, changed);
  const typed = undo(patchCard(changed, 'd', { text: '继续书写' }));
  assert.deepEqual(typed.cards[0], { ...draft, text: '继续书写' });
  const db = store(original);
  const session = new BoardSession(db.client, db.read());
  session.change(changed, true);
  await session.flush();
  const committed = patchCard(db.read(), 'd', { kind: 'source', source: { ...item, userEventId: 'u1' }, text: '' });
  db.replace({ ...committed, revision: committed.revision + 1 });
  await session.refresh();
  const sent = session.snapshot().doc.cards[0];
  session.undo();
  await session.flush();
  assert.deepEqual(db.read().cards[0], { ...sent, x: draft.x });
  assert.equal(sent.kind, 'source');
  assert.equal(sent.source.userEventId, 'u1');
  assert.deepEqual(sent.materials, []);
  assert.equal(db.submissions.length, 0);
});

test('两窗同时改同一笔记保留本地冲突副本。单纯移动可与文字更新合并', async () => {
  const note = { ...draft, kind: 'note', source: { ...item, kind: 'note' }, text: '原文' };
  const db = store(snapshot(note));
  const left = new BoardSession(db.client, db.read()), right = new BoardSession(db.client, db.read());
  left.change(patchCard(left.snapshot().doc, 'd', { text: '左窗' }));
  right.change(patchCard(right.snapshot().doc, 'd', { text: '右窗' }));
  await left.flush();
  await right.flush();
  const [saved, copy] = db.read().cards;
  assert.equal(saved.text, '左窗');
  assert.equal(copy.text, '右窗');
  assert.equal(copy.conflictOf, saved.id);
  assert.equal(copy.source, undefined);
  assert.notEqual(copy.id, saved.id);
  assert.deepEqual(right.snapshot().doc.view.selected, [copy.id]);
  const base = snapshot(note);
  const merged = mergeBoard(base, patchCard(base, 'd', { x: 15 }), snapshot(saved));
  assert.deepEqual(merged.cards, [{ ...saved, x: 15 }]);
  assert.equal(db.submissions.length, 0);
});

test('来源撤权时保留本地问题，冲突副本与撤销都不能复活已撤权的原文或摘要', async () => {
  const source = { ...draft, id: 'source', kind: 'source', source: item, text: '', materials: [], x: 560 };
  const missing = { ...item, status: 'unavailable', title: '来源不可用', excerpt: '' };
  for (const removed of [false, true]) {
    const db = store(snapshot(source, draft));
    const session = new BoardSession(db.client, db.read());
    const doc = () => session.snapshot().doc;
    const patch = removed ? { materials: [] } : { text: '本地未保存的问题' };
    session.change(patchCard(doc(), draft.id, patch), removed);
    if (removed) await session.flush();
    db.replace({
      ...snapshot({ ...source, source: missing }, { ...draft, materials: removed ? [] : [missing] }),
      revision: 3, sourceRevision: 2,
    });
    await session.refresh();
    if (removed) session.undo();
    await session.flush();
    if (!removed) assert.ok(doc().cards.some(c => c.text === patch.text));
    for (const m of doc().cards.flatMap(c => c.materials)) {
      assert.equal(m.status, 'unavailable');
      assert.equal(m.excerpt, '');
    }
    assert.equal(db.submissions.length, 0);
  }
});

test('主进程移除授权材料、使卡片失效或删除工作空间后不再恢复本地内容', async () => {
  const db = store(snapshot(draft));
  const session = new BoardSession(db.client, db.read());
  session.change(patchCard(session.snapshot().doc, 'd', { text: '手写问题' }), true);
  db.replace({ ...snapshot({ ...draft, materials: [], needsReview: true }), revision: 2, sourceRevision: 2 });
  await session.refresh({ ...scope, kind: 'invalidate' });
  await session.flush();
  assert.equal(session.snapshot().canUndo, false);
  assert.equal(session.snapshot().doc.cards[0].text, '手写问题');
  assert.deepEqual(session.snapshot().doc.cards[0].materials, []);
  const blocked = { ...draft, text: '', title: '来源不可用', model: '', materials: [], invalidated: true };
  session.change(patchCard(session.snapshot().doc, 'd', { text: '迟到的编辑', x: 18 }));
  db.replace({ ...snapshot(blocked), revision: 4, sourceRevision: 3 });
  await session.refresh({ ...scope, kind: 'invalidate' });
  await session.flush();
  assert.equal(session.snapshot().doc.cards[0].text, '');
  assert.equal(session.snapshot().doc.cards[0].x, 18);
  const doc = session.snapshot().doc;
  assert.throws(() => followUpInput(scope, doc, doc.cards[0], 'manager', '新问题'), /问题已变化/);
  await session.refresh({ ...scope, kind: 'deleted' });
  assert.deepEqual(session.snapshot().doc.cards, []);
  assert.equal(session.snapshot().readOnly, true);
  assert.equal(db.submissions.length, 0);
});

test('刷新在途收到的多条通知合并为一次补拉，排队保存后仍会拿到新的来源修订', async () => {
  const db = store(snapshot(draft));
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const reads = [];
  const session = new BoardSession({
    ...db.client,
    async changes(input) {
      reads.push(input.revision);
      if (reads.length === 1) {
        started.resolve();
        await release.promise;
        return null;
      }
      return { ...db.read(), sourceRevision: 7 };
    },
  }, db.read());
  const first = session.refresh();
  await started.promise;
  session.change(patchCard(session.snapshot().doc, 'd', { text: '续写' }));
  const saved = session.flush();
  const notifications = Array.from({ length: 10 }, () => session.refresh({ ...scope, kind: 'sources' }));
  release.resolve();
  await Promise.all([first, saved, ...notifications]);
  assert.deepEqual(reads, [1, 2]);
  assert.equal(session.snapshot().sourceRevision, 7);
  assert.equal(session.snapshot().doc.cards[0].text, '续写');
});

test('流式通知按空间、目标、请求、版本和序号核对。修订未更新时只查原请求，查验回调不递归', async () => {
  const running = { ...draft, kind: 'answer', requestId: 'r', source: { ...item, sourceId: 'result', status: 'running' } };
  const db = store(snapshot(running));
  const event = { ...scope, requestId: 'r', targetId: 'd', versionId: 'v1', state: 'running', seq: 1 };
  let update = { ...db.read(), revision: 2 };
  let wakeup;
  const session = new BoardSession({
    ...db.client,
    changes: async () => update,
    async inspect(input) {
      db.lookups.push(input);
      if (db.lookups.length === 1) wakeup = session.refresh({ ...event, seq: 4 });
      return { ...snapshot({ ...running, source: { ...running.source, excerpt: '公开增量' } }), revision: 2 };
    },
  }, db.read());
  await session.refresh(event);
  assert.equal(session.revision(), 2);
  update = null;
  for (const mismatch of [{ roomId: 'B' }, { boardId: 'other' }, { requestId: 'other' },
    { targetId: 'another' }, { versionId: 'v2' }]) {
    await session.refresh({ ...event, seq: 5, ...mismatch });
  }
  assert.equal(db.lookups.length, 0);
  await session.refresh({ ...event, seq: 3 });
  await wakeup;
  await session.refresh({ ...event, seq: 2 });
  await session.refresh({ ...event, seq: 4 });
  assert.deepEqual(db.lookups, [{ ...scope, targetId: 'd', requestId: 'r' }]);
  assert.equal(session.snapshot().doc.cards[0].source.excerpt, '公开增量');
  assert.equal(db.submissions.length, 0);
});

test('丢弃草稿不会清除其引用的问答或其他草稿的材料', () => {
  const original = { ...draft, id: 'turn', kind: 'source', materials: [], source: item };
  const another = { ...draft, id: 'next' };
  const hidden = removePlacement(snapshot(original, draft, another), [draft.id]);
  assert.deepEqual(visibleCards(hidden).map(c => c.id), ['turn', 'next']);
  assert.deepEqual(visibleCards(hidden).at(-1).materials, [item]);
});

test('无摆放的来源撤权也立即清空临时视图，普通来源刷新不打断当前取材', async () => {
  const client = { changes: async () => null, open: async () => snapshot() };
  const session = new BoardSession(client, snapshot());
  const initial = session.snapshot().accessRevision;
  await session.refresh({ ...scope, kind: 'sources' });
  assert.equal(session.snapshot().accessRevision, initial);
  const refresh = session.refresh({ ...scope, kind: 'invalidate' });
  assert.ok(session.snapshot().accessRevision > initial);
  await refresh;
  assert.deepEqual(session.snapshot().doc.cards, []);
});

test('撤权早于预览返回时丢弃正文和提交凭据，即使画板修订没有变化', async () => {
  const db = store(snapshot(paused));
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const session = new BoardSession({
    ...db.client,
    async preview(input) {
      started.resolve();
      return release.promise;
    },
  }, db.read());
  const pending = session.previewResume(paused.requestId);
  await started.promise;
  const refresh = session.refresh({ ...scope, kind: 'invalidate' });
  const stale = await db.client.preview({ targetId: paused.id, resumeFrom: paused.requestId });
  release.resolve(stale);
  await assert.rejects(pending, /权限已变化/);
  await refresh;
  await assert.rejects(session.resume(paused.requestId, stale), /重新预览/);
  assert.equal(db.submissions.length, 0);
});
