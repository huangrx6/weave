import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import domain from '../../electron/main/domains/board/index.cjs';
import { BoardSession, canResume } from '../../web/src/features/board/space/board-session.ts';
import { readerSource } from '../../web/src/features/board/space/source-reader.ts';
import { materialKey, toRef } from '../../web/src/features/board/space/materials.ts';
import { excerpt } from '../../web/src/features/board/reader/material.ts';

function answerRecord(text) {
  return {
    roomId: 'room-a', sourceId: 'receipt', versionId: 'v1', kind: 'answer', status: 'complete',
    title: '消息回执', author: '成员', excerpt: text,
    blocks: [{ id: 'question', role: 'question', text: '能否重试？' }, { id: 'answer', role: 'answer', text }],
  };
}

// Exercise the real session and storage on an in-memory database. Unit tests
// deliver request state events explicitly, without generating model replies.
async function setup(t) {
  const record = answerRecord('同一句，😀同一句。');
  const { roomId } = record;
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  domain.migrateBoardV1(db);
  const calls = [];
  const service = domain.createBoardService({
    db, resolveRoom: ({ roomId }) => ({ roomId }), authorizeSource: () => true, readSource: () => record,
    executor: {
      resolveModel: ({ model }) => ({ model, configurationId: 'local', contextWindow: 32000, maxOutputTokens: 1024 }),
      start(input, send) { calls.push({ input, send }); },
      stop(input) { return { seq: input.seq + 1, state: 'stopped', text: input.text }; },
    },
  });
  service.rebuild(roomId, [record]);
  const client = service.client({ actor: 'owner', windowId: 'test' });
  const open = async () => new BoardSession(client, await client.open({ roomId }));
  const session = await open();
  const reader = readerSource(await client.readSource({ ...session.scope, ref: record }));
  const selection = excerpt(reader.document, [{ blockId: reader.document.blocks[0].blockId, start: 6, end: 9 }]);
  const plan = { purpose: 'explanation', anchor: toRef(reader.resolve(selection)), extras: [], mode: 'plain', model: 'model' };
  return { session, client, plan, calls, open };
}

test('explanations use the exact occurrence and retries preserve a single card and its position', async t => {
  const { session, plan, calls, open } = await setup(t);
  const preview = await session.previewExplanation(plan);
  assert.equal(preview.items[0].text, '同一句');
  assert.equal(calls.length, 0);
  const id = await session.submitExplanation(preview.previewId, plan);
  assert.deepEqual(JSON.parse(calls[0].input.prompt).materials.map(item => item.text), ['同一句']);
  const card = session.snapshot().doc.cards.find(c => c.requestId === id);
  assert.equal(card.source.kind, 'explanation');
  assert.equal(materialKey(card.materials[0]), materialKey(plan.anchor));
  await assert.rejects(session.submitExplanation(preview.previewId, plan));
  await session.request(card, 'stop');
  const restored = await open();
  const previous = restored.snapshot().doc.cards.find(c => c.id === card.id);
  assert.equal(previous.requestId, id);
  assert.equal(previous.source.status, 'stopped');
  assert.equal(calls.length, 1);
  await assert.rejects(restored.previewExplanation({ ...plan, mode: 'diagram' }, card.id));
  const retry = await restored.previewExplanation(plan, card.id);
  const next = await restored.submitExplanation(retry.previewId, plan);
  const { doc, explanations } = restored.snapshot();
  assert.deepEqual(explanations.map(row => [row.attempt, row.latest]), [[1, false], [2, true]]);
  assert.equal(explanations[0].targetId, explanations[1].targetId);
  assert.notEqual(explanations[0].versionId, explanations[1].versionId);
  const children = doc.cards.filter(c => c.source?.kind === 'explanation');
  assert.deepEqual(children.map(c => [c.id, c.x, c.y, c.requestId]), [[card.id, card.x, card.y, next]]);
  await assert.rejects(restored.request(previous, 'stop'));
  assert.equal(calls.length, 2);
});

test('resuming a diagram requires a fresh confirmation and keeps the original input and child id', async t => {
  const { session, plan, calls, open } = await setup(t);
  plan.mode = 'diagram';
  const preview = await session.previewExplanation(plan);
  const id = await session.submitExplanation(preview.previewId, plan);
  const child = session.snapshot().doc.cards.find(c => c.requestId === id);
  calls[0].send({ seq: 1, state: 'running', delta: 'graph TD' });
  await session.request(child, 'pause');
  const restored = await open();
  assert.equal(canResume(restored.snapshot().doc.cards.find(c => c.requestId === id)), true);
  const confirm = await restored.previewResume(id);
  assert.equal(confirm.resumeText, 'graph TD');
  assert.equal(calls.length, 1);
  const request = await restored.resume(id, confirm);
  assert.notEqual(request, id);
  const current = restored.snapshot().doc.cards.find(c => c.id === child.id);
  assert.equal(current.requestId, request);
  assert.equal(materialKey(current.materials[0]), materialKey(plan.anchor));
  assert.equal(restored.snapshot().explanations.at(-1).mode, 'diagram');
  await assert.rejects(restored.previewResume(id));
  assert.equal(calls.length, 2);
});

test('changes to content, room, model and access all invalidate the explanation ticket', async t => {
  const { session, plan, calls } = await setup(t);
  const preview = await session.previewExplanation(plan);
  for (const patch of [{ model: 'other' }, { mode: 'diagram' }, { anchor: { ...plan.anchor, versionId: 'v2' } },
    { extras: [plan.anchor] }, { anchor: { ...plan.anchor, roomId: 'other' } }]) {
    await assert.rejects(session.submitExplanation(preview.previewId, { ...plan, ...patch }));
  }
  await session.refresh({ ...session.scope, kind: 'invalidate' });
  await assert.rejects(session.submitExplanation(preview.previewId, plan));
  assert.equal(calls.length, 0);
});

test('Markdown selections preserve repeated text positions and exclude hidden link destinations and formatting', () => {
  const text = '## 同一句\n\n**同一句**和[下一句](https://example.invalid)。\n\n## 结论';
  const reader = readerSource(answerRecord(text));
  assert.equal(reader.document.blocks.length, 3);
  const paragraph = reader.document.blocks[1];
  assert.equal(paragraph.text, '同一句和下一句。');
  const part = excerpt(reader.document, [{ blockId: paragraph.blockId, start: 0, end: 7 }]);
  const selection = reader.resolve(part);
  assert.equal(selection.ranges[0].start, text.lastIndexOf('同一句'));
  assert.equal(selection.excerpt, '同一句\n和\n下一句');
  assert.throws(() => reader.resolve({ ...part, quote: '同一句' }));
});

test('a diagram shows only its output and keeps the whole fenced graph for the shared Markdown renderer', () => {
  const graph = ['\x60\x60\x60mermaid', 'graph TD', 'A --> B', '\x60\x60\x60'].join('\n');
  const body = { ...answerRecord(graph + '\n\n图例'), kind: 'explanation' };
  const reader = readerSource(body);
  assert.equal(reader.document.question, undefined);
  assert.equal(reader.document.blocks[0].markdown, graph);
  assert.equal(reader.document.blocks[1].text, '图例');
  assert.deepEqual(readerSource({ ...body, status: 'unavailable' }).document.blocks, []);
});

test('inline diagrams stream by source version, survive reopening and never add a card or input material', async t => {
  const { diagramAnchor, diagramMarkup, diagramVersions } = await import('../../web/src/features/board/reader/diagram.ts');
  const { session, client, plan, calls, open } = await setup(t);
  plan.mode = 'iui';
  const original = (await client.sources(session.scope)).total;
  const submit = async (current, target) => {
    const preview = await current.previewExplanation(plan, target);
    return current.submitExplanation(preview.previewId, plan);
  };
  const first = await submit(session);
  assert.match(calls[0].input.prompt, /Open Intelligent UI/);
  const row = session.snapshot().explanations[0];
  const read = () => client.readSource({ ...session.scope, ref: row.source });
  calls[0].send({ seq: 1, state: 'running', delta: '<box>一' });
  assert.equal((await read()).blocks.at(-1).text, '<box>一');
  calls[0].send({ seq: 2, state: 'complete', text: '<box>一次</box>' });
  const restored = await open();
  const versions = current => diagramVersions(current.snapshot().explanations, plan.anchor);
  assert.equal(versions(restored).complete.requestId, first);
  assert.equal(diagramVersions(restored.snapshot().explanations, { ...plan.anchor, versionId: 'v2' }).latest, undefined);
  assert.equal(diagramVersions(restored.snapshot().explanations, { ...plan.anchor, ranges: undefined }).latest, undefined);
  assert.equal(diagramAnchor({ ...plan.anchor, ranges: undefined }).part, 'answer');
  const second = await submit(restored, row.targetId);
  assert.equal(versions(restored).latest.requestId, second);
  await restored.controlDiagram(second, 'pause');
  const preview = await restored.previewResume(second);
  await restored.resume(second, preview);
  calls[2].send({ seq: 1, state: 'failed', text: '' });
  const after = await open();
  assert.equal(versions(after).latest.state, 'failed');
  assert.equal(versions(after).complete.requestId, first);
  assert.equal((await read()).blocks.at(-1).text, '<box>一次</box>');
  assert.equal(after.snapshot().doc.cards.length, 0);
  assert.equal((await client.sources(session.scope)).total, original);
  assert.equal(diagramMarkup('\x60\x60\x60iui\n<box>图</box>\n\x60\x60\x60'), '<box>图</box>');
});
