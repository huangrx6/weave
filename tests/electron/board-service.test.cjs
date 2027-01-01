'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { EventEmitter } = require('node:events');
const { createBoardService, registerBoardIpc, migrateBoardV1 } = require('../../electron/main/domains/board/index.cjs');
const { refFor } = require('../../electron/main/domains/board/requests.cjs');
const { createBoardSources } = require('../../electron/main/domains/board/sources.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
const owner = { actor: 'owner', windowId: 'one' };
const code = code => error => error.code === code && !!error.action;

async function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateBoardV1(db);
  const calls = [], stopped = [], purged = [], inspected = [];
  const records = new Map(), denied = new Set(), archived = new Set();
  const config = { model: 'model', configurationId: 'config', contextWindow: 8192, maxOutputTokens: 1024 };
  const executor = {
    resolveModel: ({ model }) => model === 'model' && config,
    start(input, send) {
      assert.ok(db.prepare('SELECT 1 FROM weave_board_requests WHERE request_id=?').get(input.requestId));
      calls.push({ input, send });
    },
    inspect(id) { inspected.push(id); return { state: 'unknown', seq: id.seq + 1, text: id.text }; },
    stop(id) { stopped.push(id.requestId); },
    purge(id) { purged.push(id.requestId); return true; },
  };
  let receipt;
  const options = {
    db, executor,
    resolveRoom: ({ roomId, actor }) => ['room', 'other'].includes(roomId) && actor === owner.actor
      ? { roomId, workspace: '/same', archived: archived.has(roomId) } : undefined,
    authorizeSource: ({ sourceId }) => !denied.has(sourceId),
    readSource: ({ sourceId, versionId }) => records.get(sourceId + versionId),
    authorizeHandoff: ({ target }) => target.recipientId === 'manager',
    lookupHandoff: () => receipt,
  };
  const service = createBoardService(options);
  const client = service.client(owner);
  const { roomId, boardId } = await client.open({ roomId: 'room' });
  const scope = { roomId, boardId };
  function publish(sourceId, text, versionId = 'v1') {
    const value = { roomId, sourceId, versionId, title: '标题' + sourceId, kind: 'answer', blocks: [
      { id: 'q', role: 'question', text: '未选的原问' }, { id: 'a', role: 'answer', text },
    ] };
    records.set(sourceId + versionId, value);
    return service.publish(value);
  }
  async function explain(targetId, [anchor, ...extras] = []) {
    const { revision } = await client.open({ roomId });
    return { ...scope, revision, targetId, purpose: 'explanation', mode: 'plain', model: 'model',
      anchor: anchor ?? publish('source-' + targetId, '原回答'), extras };
  }
  async function reserve(plan, requestId) {
    const preview = await client.preview(plan);
    assert.ok(preview.previewId, JSON.stringify(preview));
    return { ...plan, requestId, previewId: preview.previewId };
  }
  return { db, calls, stopped, purged, inspected, denied, archived, records, options, config, executor,
    service, client, scope, publish, explain, reserve, setReceipt: value => { receipt = value; } };
}

function range(ref, start = 0, end = 2) {
  return { ...ref, ranges: [{ blockId: 'a', start, end }] };
}

test('lazy room identity, isolation, permission refresh, read-only archives and lost revision recovery', async t => {
  const { db, scope, service, client, publish, denied, archived } = await fixture(t);
  const ref = publish('first', '公开文字');
  const opened = await client.open({ roomId: scope.roomId });
  assert.equal(opened.boardId, scope.boardId);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_boards').get().n, 0);
  const other = await client.open({ roomId: 'other' });
  assert.notEqual(other.boardId, scope.boardId);
  assert.equal((await client.sources(other)).total, 0);
  await assert.rejects(client.readSource({ ...other, ref }), code('scope'));
  await assert.rejects(client.sources({ ...scope, roomId: 'other' }), code('scope'));
  await assert.rejects(client.open({ roomId: 'legacy-thread' }), code('scope'));
  await assert.rejects(service.client({ ...owner, actor: 'member' }).open(scope), code('scope'));
  assert.equal(await client.changes(opened), null);
  denied.add(ref.sourceId);
  service.accessChanged(scope.roomId);
  assert.ok((await client.changes(opened)).sourceRevision > opened.sourceRevision);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_boards').get().n, 0);
  assert.equal((await client.sources(scope)).total, 0);
  const input = { ...scope, operationId: 'edit', revision: 0, cards: [{ kind: 'note', id: 'n', text: '笔记' }] };
  const saved = await client.edit(input);
  assert.deepEqual(await client.edit(input), saved);
  await assert.rejects(client.edit({ ...input, cards: [] }), code('conflict'));
  assert.equal((await client.changes(opened)).changes.length, 1);
  for (let i = 0; i < 129; i++) service.accessChanged(scope.roomId);
  assert.equal((await client.changes(saved)).reset, true);
  archived.add(scope.roomId);
  assert.equal((await client.open(scope)).readOnly, true);
  await assert.rejects(client.edit(input), code('forbidden'));
});

test('preview re-resolves ordered selections without hidden context, truncation or stale configuration', async t => {
  const { calls, scope, records, config, denied, client, publish, explain, reserve } = await fixture(t);
  const first = range(publish('alpha', '甲段余文'));
  const second = range(publish('beta', '乙段余文'));
  const plan = await explain('d', [second, first, second]);
  const preview = await client.preview(plan);
  assert.equal(calls.length, 0);
  assert.deepEqual(preview.items.map(item => item.text), ['乙段', '甲段']);
  assert.doesNotMatch(preview.prompt, /余文|原问/);
  assert.ok(preview.estimatedTokens > 0);
  const send = { ...plan, requestId: 'r', previewId: preview.previewId };
  config.configurationId = 'other';
  await assert.rejects(client.submit(send), code('version'));
  config.contextWindow = 1025;
  const tooLong = await client.preview(plan);
  assert.equal(tooLong.issues[0].code, 'limit');
  assert.equal(tooLong.prompt, preview.prompt);
  config.contextWindow = 8192;
  records.get('alphav1').truncated = true;
  assert.equal((await client.preview(plan)).items[1].issue, '来源失效');
  records.get('alphav1').truncated = false;
  denied.add('alpha');
  await assert.rejects(client.submit(send), code('forbidden'));
  denied.clear();
  const ticket = await reserve(plan, 'ok');
  const [one, two] = await Promise.all([client.submit(ticket), client.submit(ticket)]);
  assert.deepEqual(one.request, two.request);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.prompt, preview.prompt);
  assert.deepEqual(calls[0].input.attachments, []);
  await assert.rejects(client.submit({ ...ticket, mode: 'diagram' }), code('conflict'));
  await assert.rejects(client.stop({ ...scope, targetId: 'other', requestId: 'ok' }), code('scope'));
  calls[0].send({ seq: 1, state: 'complete', text: '完整结果' });
  assert.equal((await client.submit(ticket)).request.text, '完整结果');
  assert.equal(calls.length, 1);
  const actual = await client.neighbors({ ...scope, ref: one.request.source, direction: 'in' });
  assert.deepEqual(actual.items.map(item => item.source.sourceId), ['beta', 'alpha']);
});

test('overlap is explicit, retries keep immutable answers, stale previews cannot fork a second call', async t => {
  const { calls, client, publish, explain, reserve } = await fixture(t);
  const ref = publish('a', '材料');
  const plan = await explain('d', [ref, range(ref)]);
  const input = await reserve(plan, 'r1');
  const stale = await reserve(plan, 'stale');
  await assert.rejects(client.submit(input), code('range'));
  await client.submit({ ...input, confirmOverlap: true });
  calls[0].send({ state: 'failed', seq: 1, text: '中断' });
  await assert.rejects(client.submit(stale), code('conflict'));
  const previous = await client.inspect(input);
  assert.equal(previous.request.text, '中断');
  const retry = await reserve({ ...plan, revision: previous.revision }, 'r2');
  await client.submit({ ...retry, confirmOverlap: true });
  calls[1].send({ state: 'complete', seq: 1, text: '新版' });
  calls[0].send({ state: 'complete', seq: 2, text: '迟到' });
  const result = await client.inspect(retry);
  assert.equal(result.request.attempt, 2);
  assert.equal(result.request.text, '新版');
  assert.deepEqual(result.cards[0].versions.map(item => item.excerpt), ['中断', '新版']);
});

test('stream gaps inspect the original execution, stopping is per request and late events cannot restore a placement', async t => {
  const { calls, scope, client, explain, reserve, executor, stopped } = await fixture(t);
  const a = await reserve(await explain('a'), 'a');
  const b = await reserve(await explain('b'), 'b');
  const seen = [];
  client.subscribe(scope, event => { if (event.requestId === 'a') seen.push(event); });
  await client.submit(a);
  await client.submit(b);
  let checks = 0;
  executor.inspect = id => {
    checks++;
    return { seq: 3, state: 'running', text: '123', versionId: id.versionId };
  };
  calls[0].send({ seq: 1, state: 'running', delta: '1' });
  calls[0].send({ seq: 1, state: 'running', delta: '重复' });
  calls[0].send({ seq: 2, versionId: 'wrong', state: 'running', delta: '错版' });
  calls[0].send({ seq: 3, state: 'running', delta: '跳过' });
  await tick();
  assert.equal(checks, 1);
  const stopping = await client.stop(a);
  assert.equal(stopping.request.state, 'stopping');
  assert.equal(stopping.request.text, '123');
  await client.stop(a);
  assert.deepEqual(stopped, ['a']);
  await client.edit({ ...scope, operationId: 'hide', revision: stopping.revision, cards: [{ id: 'a', hidden: true }] });
  calls[0].send({ seq: 4, state: 'stopped' });
  calls[0].send({ seq: 5, state: 'complete', text: '迟到' });
  calls[1].send({ seq: 1, state: 'complete', text: '正常完成' });
  const result = await client.inspect(a);
  assert.equal(result.request.text, '123');
  assert.equal(result.request.state, 'stopped');
  assert.equal(result.cards[0].hidden, true);
  assert.equal(result.cards[1].source.excerpt, '正常完成');
  assert.deepEqual(seen.map(e => e.seq), [1, 2, 3, 4]);
  assert.ok(seen.every(e => e.versionId === result.request.versionId && e.targetId === 'a' && e.boardId === scope.boardId));
});

test('pause requires a confirmed abort; continuation rechecks the original inputs and retains the prefix once', async t => {
  const { client, calls, scope, publish, explain, reserve, stopped, denied, options, executor, service, purged } = await fixture(t);
  const input = await reserve(await explain('d', [range(publish('a', '原话不要发送'))]), 'r1');
  await client.submit(input);
  calls[0].send({ seq: 1, state: 'running', text: '第一步📝' });
  const pending = await client.stop({ ...input, pause: true });
  assert.equal(pending.request.state, 'stopping');
  await client.stop({ ...input, pause: true });
  assert.deepEqual(stopped, ['r1']);
  const resume = { ...scope, targetId: 'd', revision: pending.revision, resumeFrom: 'r1' };
  await assert.rejects(client.preview(resume), code('conflict'));
  calls[0].send({ seq: 2, state: 'stopped', text: '第一' });
  calls[0].send({ seq: 3, state: 'complete', text: '迟到' });
  const paused = await client.inspect(input);
  assert.equal(paused.cards[0].source.status, 'paused');
  assert.equal(paused.request.text, '第一步📝');
  await assert.rejects(client.preview({ ...resume, targetId: 'other' }), code('scope'));
  await assert.rejects(client.preview({ ...resume, text: '替换' }), code('conflict'));
  const preview = await client.preview(resume);
  assert.equal(preview.text, paused.request.plan.text);
  assert.equal(preview.resumeText, paused.request.text);
  assert.equal(JSON.parse(preview.prompt).previousAnswer, preview.resumeText);
  assert.deepEqual(preview.items.map(item => item.text), ['原话']);
  assert.doesNotMatch(preview.prompt, /不要发送/);
  assert.equal(calls.length, 1);
  const next = { ...resume, previewId: preview.previewId, requestId: 'r2' };
  const stale = await reserve(resume, 'duplicate');
  denied.add('a');
  await assert.rejects(client.submit(next), code('forbidden'));
  denied.clear();
  const [a, b] = await Promise.all([client.submit(next), client.submit(next)]);
  assert.equal(a.request.text, preview.resumeText);
  assert.deepEqual(a.request, b.request);
  assert.equal(calls[1].input.prompt, preview.prompt);
  calls[1].send({ seq: 1, state: 'queued', text: '' });
  calls[1].send({ seq: 2, state: 'running', text: '第二' });
  assert.equal((await client.readSource({ ...scope, ref: a.request.source })).blocks.at(-1).text, '第一步📝第二');
  executor.inspect = input => {
    assert.equal(input.text, '第二');
    return { seq: input.seq + 1, state: 'complete', text: '第二步' };
  };
  const restarted = createBoardService(options);
  await restarted.recover();
  const restored = restarted.client(owner);
  assert.equal((await restored.inspect(next)).request.text, '第一步📝第二步');
  assert.equal((await restored.inspect(input)).request.text, '第一步📝');
  await assert.rejects(client.submit(stale), code('conflict'));
  await assert.rejects(client.preview(resume), code('conflict'));
  assert.equal(calls.length, 2);
  await service.revoke(paused.request.source);
  assert.deepEqual(purged.sort(), ['r1', 'r2']);
  await assert.rejects(client.inspect(next), code('invalidated'));
});

test('queued pause may finish first and a stopped request cannot be resumed', async t => {
  const { client, scope, calls, explain, reserve } = await fixture(t);
  for (const state of ['complete', 'failed', 'stopped']) {
    const request = await reserve(await explain(state), state);
    await client.submit(request);
    await client.stop({ ...request, pause: state !== 'stopped' });
    calls.at(-1).send({ seq: 1, state, text: '终态' });
    const final = await client.inspect(request);
    assert.equal(final.request.state, state);
    await assert.rejects(client.preview({ ...scope, targetId: state, revision: final.revision, resumeFrom: state }), code('conflict'));
  }
});

test('a paused historical question can finish in place but cannot start again as a board request', async t => {
  const { db, scope, client, calls, reserve } = await fixture(t);
  // Reopen an in-memory projection in the former format. No new-question
  // call exists on the board client to produce this state anymore.
  const plan = { purpose: 'question', targetId: 'old', model: 'model', revision: 0,
    text: '旧问题', materials: [], attachments: [] };
  const source = refFor({ room_id: scope.roomId, target_id: 'old', purpose: 'question', version_id: 'v1' });
  db.prepare('INSERT INTO weave_boards(room_id,board_id,revision) VALUES (?,?,1)').run(scope.roomId, scope.boardId);
  db.prepare(`INSERT INTO weave_board_requests
    (room_id,request_id,target_id,version_id,purpose,attempt,digest,preview_id,payload_json,state)
    VALUES (?,'paused','old','v1','question',1,'old','preview',?,'paused')`).run(scope.roomId, JSON.stringify(plan));
  db.prepare("INSERT INTO weave_board_items VALUES (?,'cards','old',1,?)").run(scope.boardId, JSON.stringify({
    id: 'old', kind: 'answer', title: '', x: 7, y: 9, text: plan.text, model: plan.model, materials: [],
    attachments: [], source, versions: [source], requestId: 'paused',
  }));
  createBoardSources({ db }).publishLocal({ ...source, kind: 'answer', status: 'paused', title: plan.text,
    blocks: [{ id: 'question', role: 'question', text: plan.text }, { id: 'answer', role: 'answer', text: '上半句' }] });
  await assert.rejects(client.preview({ ...scope, ...plan }), code('forbidden'));
  await assert.rejects(client.submit({ ...scope, ...plan }), code('forbidden'));
  const ticket = await reserve({ ...scope, revision: 1, targetId: 'old', resumeFrom: 'paused' }, 'continued');
  await client.submit(ticket);
  calls[0].send({ seq: 1, state: 'complete', text: '下半句' });
  const result = await client.inspect(ticket);
  assert.equal(result.request.text, '上半句下半句');
  assert.deepEqual(result.cards.map(c => [c.id, c.x, c.y, c.versions.length]), [['old', 7, 9, 2]]);
});

test('plain and diagram actions add independent explanation children and preserve the original turn', async t => {
  const { client, calls, scope, publish, reserve } = await fixture(t);
  const anchor = publish('turn', '解释对象');
  const original = await client.edit({ ...scope, revision: 0, operationId: 'place',
    cards: [{ id: 'root', kind: 'source', source: anchor, x: 64, y: 120 }] });
  for (const mode of ['plain', 'diagram']) {
    const ticket = await reserve({ ...scope, revision: original.revision, purpose: 'explanation', model: 'model',
      mode, targetId: mode, anchor }, 'req-' + mode);
    await client.submit(ticket);
    calls.at(-1).send({ seq: 1, state: 'complete', text: mode });
  }
  const result = await client.open(scope);
  assert.deepEqual(result.cards[0], original.cards[0]);
  assert.deepEqual(result.cards.slice(1).map(c => [c.title, c.source.kind, c.source.excerpt]),
    [['通俗解释', 'explanation', 'plain'], ['图解', 'explanation', 'diagram']]);
  assert.equal(new Set(result.cards.map(c => [c.x, c.y].join(','))).size, 3);
  assert.deepEqual(result.history, ['plain', 'diagram'].map(to => ({ from: 'root', to, evidence: 'parent' })));
  assert.match(calls[1].input.prompt, /Mermaid/);
});

test('explanations can resume before the first token or across a restart with a partial structured result', async t => {
  const { client, scope, calls, options, executor, publish, reserve } = await fixture(t);
  const anchor = range(publish('a', '原句隐藏'));
  const plan = { ...scope, revision: 0, purpose: 'explanation', model: 'model', mode: 'simulation', anchor,
    targetId: 'explain', extras: [range(publish('b', '补充隐藏'))] };
  const r1 = await reserve(plan, 'r1');
  await client.submit(r1);
  await client.stop({ ...r1, pause: true });
  calls[0].send({ seq: 1, state: 'stopped' });
  const resume = { ...scope, targetId: plan.targetId, revision: (await client.open(scope)).revision, resumeFrom: 'r1' };
  assert.equal((await client.preview(resume)).resumeText, '');
  const r2 = await reserve(resume, 'r2');
  await client.submit(r2);
  calls[1].send({ seq: 1, state: 'running', text: '{"initial":"st' });
  await client.stop({ ...r2, pause: true });
  executor.inspect = input => ({ seq: input.seq + 1, state: 'stopped', text: input.text });
  const restarted = createBoardService(options);
  await restarted.recover();
  const restored = restarted.client(owner);
  const prior = await restored.inspect(r2);
  assert.equal(prior.request.state, 'paused');
  const more = { ...resume, resumeFrom: 'r2', revision: prior.revision };
  const preview = await restored.preview(more);
  assert.equal(preview.resumeText, '{"initial":"st');
  assert.equal(preview.text, prior.request.plan.text);
  assert.deepEqual(preview.items.map(item => item.text), ['原句', '补充']);
  const r3 = { ...more, requestId: 'r3', previewId: preview.previewId };
  await restored.submit(r3);
  calls[2].send({ seq: 1, state: 'complete', text: 'art"}' });
  const final = await restored.inspect(r3);
  assert.deepEqual(JSON.parse(final.request.text), { initial: 'start' });
  assert.deepEqual(final.explanations.map(e => e.state), ['paused', 'paused', 'complete']);
  assert.deepEqual(final.explanations.map(e => [e.attempt, e.latest]), [[1, false], [2, false], [3, true]]);
  assert.equal(final.explanations.at(-1).mode, 'simulation');
  assert.deepEqual(final.explanations.at(-1).anchor, anchor);
  await restarted.revoke(final.request.source);
  const remaining = await restored.open(scope);
  assert.deepEqual(remaining.explanations.map(e => [e.attempt, e.latest]), [[1, false], [2, false]]);
  await assert.rejects(restored.preview({ ...more, revision: remaining.revision }), code('conflict'));
  await assert.rejects(restored.preview({ ...plan, revision: remaining.revision }), code('conflict'));
  await restored.preview({ ...plan, revision: remaining.revision, targetId: 'fresh' });
  assert.equal(calls.length, 3);
});

test('explanation cards survive an ambiguous shutdown and recovery never resubmits', async t => {
  const { scope, calls, inspected, client, options, executor, publish, reserve } = await fixture(t);
  const anchor = range(publish('origin', '原句省略其余'));
  const plan = { ...scope, purpose: 'explanation', mode: 'example', targetId: 'anchor', revision: 0, model: 'model', anchor };
  const send = await reserve(plan, 'explain');
  const accepted = await client.submit(send);
  assert.equal(accepted.cards.length, 1);
  assert.equal(accepted.cards[0].source.kind, 'explanation');
  assert.equal(accepted.cards[0].requestId, 'explain');
  assert.doesNotMatch(calls[0].input.prompt, /省略|未选/);
  calls[0].send({ seq: 1, state: 'running', delta: '部分' });
  const restarted = createBoardService(options);
  await restarted.recover();
  const restored = restarted.client(owner);
  const after = await restored.open(scope);
  assert.equal(after.cards.length, 1);
  assert.equal(after.cards[0].id, accepted.cards[0].id);
  assert.equal(after.cards[0].source.status, 'unknown');
  assert.equal(after.explanations[0].state, 'unknown');
  assert.deepEqual(after.explanations[0].anchor, anchor);
  assert.equal(inspected.length, 1);
  assert.equal(inspected[0].text, '部分');
  await assert.rejects(restored.preview(plan), code('unknown'));
  executor.inspect = id => ({ seq: id.seq + 1, state: 'complete', text: '完整例子' });
  const final = await restored.inspect(send);
  assert.equal(final.request.text, '完整例子');
  assert.equal((await restored.readSource({ ...scope, ref: final.request.source })).blocks.at(-1).text, '完整例子');
  assert.equal(calls.length, 1);
});

test('handoffs validate the recipient and resolve only owner-confirmed messages and batches', async t => {
  const { client, scope, calls, publish, setReceipt } = await fixture(t);
  const materials = [range(publish('a', '原句'))];
  for (const kind of ['message', 'batch']) {
    setReceipt(null);
    const target = { roomId: scope.roomId, kind, recipientId: 'manager' };
    const input = { ...scope, target, materials, operationId: kind, text: '请核对' };
    await assert.rejects(client.prepareHandoff({ ...input, target: { ...target, recipientId: 'other' } }), code('forbidden'));
    const prepared = await client.prepareHandoff(input);
    assert.equal(prepared.state, 'draft');
    assert.deepEqual(await client.prepareHandoff(input), prepared);
    const { handoffId, digest } = prepared;
    const query = { ...scope, handoffId, receipt: { messageId: 'fake' } };
    assert.equal((await client.resolveHandoff(query)).state, 'draft');
    setReceipt({ ...target, digest: 'old', handoffId });
    await assert.rejects(client.resolveHandoff(query), code('conflict'));
    const key = kind === 'message' ? 'messageId' : 'batchId';
    setReceipt({ ...target, digest, handoffId, state: kind === 'message' ? 'sent' : 'dispatched', [key]: 'confirmed' });
    assert.deepEqual((await client.resolveHandoff(query)).receipt, { [key]: 'confirmed' });
    setReceipt(null);
    assert.equal((await client.resolveHandoff(query)).state, 'sent');
  }
  assert.equal(calls.length, 0);
});

test('revocation denies transitive copies, cancels active inputs, clears drafts and previews, retries failed cleanup', async t => {
  const { db, scope, client, service, options, denied, calls, publish, explain, reserve, executor } = await fixture(t);
  const original = publish('alpha', '敏感资料');
  const selected = range(original);
  const send = await reserve(await explain('d', [selected]), 'r');
  const { request } = await client.submit(send);
  calls[0].send({ state: 'complete', seq: 1, text: '敏感结果' });
  const nested = await reserve(await explain('next', [request.source]), 'r2');
  await client.submit(nested);
  const pending = await reserve(await explain('pending', [selected]), 'pending');
  await client.edit({ ...scope, revision: pending.revision, operationId: 'pending-draft',
    cards: [{ id: 'pending-draft', kind: 'draft', materials: [selected] }] });
  const messages = [];
  const other = service.client({ ...owner, windowId: 'second' });
  other.subscribe(scope, event => messages.push(event));
  denied.add('alpha');
  calls[1].send({ seq: 1, state: 'running', delta: '敏感片段' });
  assert.doesNotMatch(JSON.stringify(messages), /敏感/);
  assert.doesNotMatch(JSON.stringify(await other.open(scope)), /敏感/);
  await assert.rejects(other.readSource({ ...scope, ref: request.source }), code('forbidden'));
  denied.clear();
  const affected = service.impact(original);
  assert.equal(affected.quotes, 2); // original excerpt + the derived answer-only anchor
  assert.equal(affected.requests.length, 2);
  executor.purge = async () => { throw Error('offline'); };
  assert.equal((await service.revoke(original)).pending, 2);
  assert.equal(messages.at(-1).kind, 'invalidate');
  calls[1].send({ seq: 2, state: 'complete', text: '敏感迟到' });
  const reopened = await other.open(scope);
  assert.equal(reopened.cards[2].needsReview, true);
  assert.equal(reopened.cards[2].materials.length, 0);
  await assert.rejects(client.submit(pending), code('version'));
  await assert.rejects(client.inspect(nested), code('invalidated'));
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'weave_board*'").all()) {
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM ' + name).all()), /敏感/, name);
  }
  executor.purge = async () => true;
  assert.equal((await createBoardService(options).recover()).pending, 0);
  assert.equal(calls.length, 2);
  await service.clearRoom(scope.roomId);
  assert.equal((await client.open(scope)).cards.length, 0);
});

test('IPC uses the calling window, sanitizes errors and never exposes trusted owner methods', async t => {
  const { service, scope, options } = await fixture(t);
  const handlers = new Map();
  const ipcMain = { handle: (key, fn) => handlers.set(key, fn), removeHandler: key => handlers.delete(key) };
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send() {} });
  let allowed = true;
  const close = registerBoardIpc({ service, ipcMain, resolveContext: () => allowed ? owner : null });
  const open = handlers.get('pi:board-open');
  assert.equal(handlers.size, 14);
  assert.ok(handlers.has('pi:board-previewFollowUp'));
  for (const name of ['preview','submit']) {
    const result = await handlers.get('pi:board-' + name)({ sender }, { ...scope, purpose: 'question' });
    assert.equal(result.error.code, 'forbidden');
  }
  assert.ok(handlers.has('pi:board-sourceForEvent'));
  assert.equal((await open({ sender }, scope)).ok, true);
  sender.emit('did-start-navigation', { isMainFrame: false });
  assert.equal(sender.listenerCount('destroyed'), 1);
  sender.emit('did-start-navigation', { isMainFrame: true });
  assert.equal(sender.listenerCount('destroyed'), 0);
  allowed = false;
  const denied = await open({ sender }, { ...scope, actor: 'owner' });
  assert.equal(denied.error.code, 'forbidden');
  sender.emit('destroyed');
  close();
  assert.equal(handlers.size, 0);
  const broken = createBoardService({ ...options, resolveRoom: () => { throw Error('/private/credential'); } });
  const dispose = registerBoardIpc({ service: broken, ipcMain, resolveContext: () => owner });
  const result = await handlers.get('pi:board-open')({ sender }, scope);
  assert.equal(result.error.code, 'unknown');
  assert.doesNotMatch(JSON.stringify(result), /private|credential|stack/);
  dispose();
});

test('navigation maps an exact Team event to an authorized answer without exposing its locator or loading a body', async t => {
  const { service, client, denied, db } = await fixture(t);
  const event = { roomId: 'room', threadId: 'member', eventId: 'event' };
  const record = { roomId: event.roomId, locator: event, title: '同名成员', sourceId: 'opaque', kind: 'answer',
    versionId: 'v1', blocks: [{ id: 'a', role: 'answer', text: '旧版' }] };
  service.publish(record);
  const current = service.publish({ ...record, versionId: 'v2', blocks: [{ id: 'a', role: 'answer', text: '新版' }] });
  assert.deepEqual(await client.sourceForEvent(event), current);
  assert.equal(db.prepare('SELECT count(*) AS n FROM weave_boards').get().n, 0);
  for (const wrong of [{ roomId: 'other' }, { threadId: 'other' }, { eventId: 'another' }]) {
    await assert.rejects(client.sourceForEvent({ ...event, ...wrong }), code('invalidated'));
  }
  denied.add('opaque');
  await assert.rejects(client.sourceForEvent(event), code('invalidated'));
  denied.clear();
  service.publish({ ...record, sourceId: 'ambiguous' });
  await assert.rejects(client.sourceForEvent(event), code('invalidated'));
});

test('merging branches sends exactly 2, 6 and 3 inputs while a four-input preview stays local', async t => {
  const { calls, client, scope, publish, explain, reserve } = await fixture(t);
  const a = range(publish('a', '甲段隐藏甲'));
  const b = range(publish('b', '乙段隐藏乙'));
  const ask = async (plan, id, output) => {
    const send = await reserve(plan, id);
    const { request } = await client.submit(send);
    calls.at(-1).send({ seq: 1, state: 'complete', text: output });
    return request.source;
  };
  const first = await ask(await explain('one', [a, b]), 'first', '合并结论');
  const context = range(publish('context', '上下文'));
  const worktree = range(publish('worktree', '工作树'));
  const { revision } = await client.open(scope);
  const saved = await client.edit({ ...scope, revision, operationId: 'note',
    cards: [{ id: 'note', kind: 'note', text: '离线恢复' }] });
  const note = saved.cards.find(card => card.id === 'note').source;
  const four = await explain('two', [first, context, worktree, note]);
  const review = await client.preview(four);
  assert.equal(review.items.length, 4);
  assert.doesNotMatch(review.prompt, /甲段|乙段/);
  assert.equal(calls.length, 1);
  const second = await ask({ ...four, extras: [...four.extras, a, b] }, 'second', '方案');
  await ask(await explain('three', [publish('cost', '成本'), publish('pressure', '压力'), second]), 'third', '最终结论');
  assert.deepEqual(calls.map(call => JSON.parse(call.input.prompt).materials.length), [2, 6, 3]);
  assert.doesNotMatch(JSON.stringify(calls), /隐藏甲|隐藏乙/);
  assert.deepEqual(JSON.parse(calls[1].input.prompt).materials.map(m => m.text), ['合并结论', '上下', '工作', '离线恢复', '甲段', '乙段']);
});

test('local deletion requires fresh impact confirmation, clears dependent handoffs and never accepts Team deletion over IPC', async t => {
  const { service, client, scope, publish } = await fixture(t);
  const ext = publish('ext', '原文');
  const notes = await client.edit({ ...scope, revision: 0, operationId: 'write',
    cards: [{ kind: 'note', id: 'n', text: '一份笔记', materials: [ext] }] });
  const ref = notes.cards[0].source;
  const read = () => client.readSource({ ...scope, ref, includeImpact: true });
  const original = await read();
  const { handoffId } = await client.prepareHandoff({ ...scope, operationId: 'handoff', materials: [ref],
    target: { roomId: scope.roomId, kind: 'message', recipientId: 'manager' } });
  const { revision } = await client.open(scope);
  const remove = (source, impactId) => client.edit({ ...scope, revision, operationId: 'delete',
    deleteSource: { ref: source, impactId, removeDerivedPlacements: true } });
  await assert.rejects(remove(ext, original.impact.impactId), code('forbidden'));
  await assert.rejects(remove(ref, original.impact.impactId), code('conflict'));
  const { impact } = await read();
  assert.deepEqual(impact.handoffs, [handoffId]);
  const updated = await remove(ref, impact.impactId);
  assert.equal(updated.cards[0].hidden, true);
  assert.deepEqual(await remove(ref, impact.impactId), updated);
  await assert.rejects(read(), code('invalidated'));
  await assert.rejects(client.resolveHandoff({ ...scope, handoffId }), code('invalidated'));
  assert.equal(service.impact(ext).cards.length, 0);
});

test('a note cannot bypass recipient restrictions on its upstream inputs', async t => {
  const { options, client, scope, publish } = await fixture(t);
  const ext = publish('private', '限内部阅读');
  const notes = await client.edit({ ...scope, revision: 0, operationId: 'write',
    cards: [{ kind: 'note', id: 'n', text: '一份笔记', materials: [ext] }] });
  const restricted = createBoardService({ ...options, authorizeHandoff: ({ ref }) => ref.sourceId !== ext.sourceId });
  await assert.rejects(restricted.client(owner).prepareHandoff({ ...scope, operationId: 'handoff',
    materials: [notes.cards[0].source], target: { roomId: scope.roomId, kind: 'message', recipientId: 'manager' } }), code('forbidden'));
});

test('unfinished deletion prevents request ID reuse and stale execution recovery', async t => {
  const { service, client, scope, executor, calls, explain, reserve } = await fixture(t);
  const first = await reserve(await explain('first'), 'same');
  await client.submit(first);
  executor.purge = () => false;
  assert.equal((await service.clearRoom(scope.roomId)).pending, 1);
  calls[0].send({ seq: 1, state: 'complete', text: '旧版' });
  const next = await reserve(await explain('new'), 'same');
  await assert.rejects(client.submit(next), code('unknown'));
  assert.equal(calls.length, 1);
});
