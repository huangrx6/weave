'use strict';
require('./helpers/isolated-studio-data.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { getStudioDatabase, closeStudioDatabase } = require('../../electron/main/core/studio-db.cjs');
const { createBoardService } = require('../../electron/main/domains/board/index.cjs');
const team = require('../../electron/main/domains/team/index.cjs');
const { isolatedBoardMessage, assertBoardTurn } = require('../../electron/main/domains/team/team-board-follow-up.cjs');
const { executionTurn, turnNote } = require('../../electron/main/domains/team/team-turn-context.cjs');

// Exercise the real room store, projection and Team prompt builder. No model
// call, IPC replacement or UI fixture is involved in these unit tests.
async function room(t) {
  const studio = getStudioDatabase();
  t.after(() => closeStudioDatabase());
  const cwd = process.env.PI_STUDIO_USER_DATA;
  studio.upsertWorkspace({ cwd });
  const defaults = { engineId: 'pi-studio', displayState: 'ready', internalSubstate: 'answered' };
  const manager = team.createThread(cwd, { ...defaults, room: true, kind: 'orchestrator', title: '项目经理' });
  const roomId = manager.id;
  const member = team.createThread(cwd, { ...defaults, parentThreadId: roomId, kind: 'worker', title: '界面设计师' });
  const owner = { actor: 'owner', windowId: 'workbench' };
  function ask(thread, input, content) {
    const q = team.appendThreadEvent(thread.id, { kind: 'user_message', content: input, resolved: true });
    return team.appendThreadEvent(thread.id, { kind: 'agent_turn', resolved: true, content,
      payload: { userEventId: q.id, thinking: '内部推理', steps: ['工具原文'] } });
  }
  const a = ask(manager, '早先问题', '第一个答复 [agent:quoted]');
  const b = ask(member, '另一条问题', '另一个答复');
  ask(member, '未选问题', '未选答复');
  const port = team.createBoardSourcePort(studio.db);
  const service = createBoardService({ db: studio.db, ...port });
  service.synchronize(roomId, port.project(roomId));
  const client = service.client(owner);
  const snapshot = await client.open({ roomId });
  const scope = { roomId, boardId: snapshot.boardId };
  const ref = event => client.sourceForEvent({ roomId, threadId: event.threadId, eventId: event.id });
  const refs = [await ref(b), await ref(a)];
  const draft = { id: 'draft1', kind: 'draft', text: ' 对照两条答复 ', recipientId: member.id,
    parentId: snapshot.cards.find(c => c.source.sourceId === refs[0].sourceId).id, materials: refs };
  const empty = { id: 'draft2', kind: 'draft', text: '新的问题', recipientId: roomId, materials: [] };
  await client.edit({ ...scope, revision: snapshot.revision, operationId: 'new', cards: [draft, empty] });
  const input = card => ({ ...scope, text: card.text, target: { roomId, recipientId: card.recipientId, kind: 'message' },
    materials: card.materials, followUp: { draftId: card.id, parentId: card.parentId } });
  const bind = handoff => service.bindMessage(owner, { ...scope, recipientId: handoff.target.recipientId,
    handoffId: handoff.handoffId, digest: handoff.digest });
  return { client, bind, member, scope, draft, input: input(draft), empty: input(empty) };
}

test('follow-up uses only the ordered public question and answer blocks, ending with the new member question', async t => {
  const { client, bind, member, input, scope } = await room(t);
  const preview = await client.previewFollowUp({ ...input, materials: [...input.materials, input.materials[0]] });
  assert.deepEqual(preview.items.map(item => item.blocks.map(block => block.text)),
    [['另一条问题', '另一个答复'], ['早先问题', '第一个答复 [agent:quoted]']]);
  const request = { ...input, previewDigest: preview.digest, operationId: 'selected' };
  await assert.rejects(client.prepareHandoff({ ...request, materials: [...input.materials].reverse() }), { code: 'version' });
  const ticket = await client.prepareHandoff(request);
  assert.equal(ticket.digest, preview.digest);
  const record = bind(ticket);
  // An unmet dependency keeps the real Team scheduler at admission.
  const dependency = team.createThread(member.workspace, { title: '尚未完成', displayState: 'pending' });
  assert.equal(team.areThreadDependenciesSatisfied(team.setThreadDependencies(member.id, [dependency.id])), false);
  const message = { content: input.text, requestId: 'r1', expectedRoomTaskId: null,
    boardHandoff: { boardId: scope.boardId, handoffId: ticket.handoffId, digest: ticket.digest } };
  const { event } = team.sendThreadMessage(member.id, message, record);
  assert.equal(event.threadId, member.id);
  assert.equal(event.payload.boardCardId, input.followUp.draftId);
  assert.equal(event.payload.boardParentId, input.followUp.parentId);
  assert.equal(event.payload.boardParentAnswerId, input.materials[0].sourceId.slice('team:'.length));
  assert.equal(event.payload.boardDigest, ticket.digest);
  assert.equal(team.sendThreadMessage(member.id, message, record).event.id, event.id);
  assert.equal(event.content, '对照两条答复');
  assert.equal(record().receipt.messageId, event.id);
  const turn = executionTurn(member, { userEventId: event.id });
  assertBoardTurn(turn);
  turn.boardItems = record().items;
  const extraNote = turnNote(member, turn, '旧的附言', []);
  const prompt = team.buildThreadExecutionPrompt(member, { engineId: 'pi-studio' }, { turn, extraNote });
  assert.match(prompt, /另一条问题.*另一个答复.*早先问题.*第一个答复/s);
  assert.ok(prompt.endsWith(event.content));
  assert.doesNotMatch(prompt, /未选|工具原文|内部推理|旧的附言|\[agent:/);
  assert.throws(() => assertBoardTurn({ ...turn, history: [event] }));
});

test('fresh question supports zero references, rejects hidden history and has a single committed recipient', async t => {
  const { client, bind, empty, member } = await room(t);
  const preview = await client.previewFollowUp(empty);
  assert.deepEqual(preview.items, []);
  const request = { ...empty, previewDigest: preview.digest, operationId: 'empty' };
  await assert.rejects(client.prepareHandoff({ ...request, previewDigest: 'different' }), { code: 'version' });
  const ticket = await client.prepareHandoff(request);
  const other = await client.prepareHandoff({ ...request, operationId: 'retry' });
  const msg = { content: empty.text, requestId: 'r2' };
  assert.throws(() => isolatedBoardMessage({ ...msg, contextAnswerIds: ['hidden'] }, ticket));
  assert.throws(() => isolatedBoardMessage({ ...msg, content: '改过的问题' }, ticket));
  assert.deepEqual(isolatedBoardMessage(msg, ticket).contextAnswerIds, []);
  assert.equal(isolatedBoardMessage(msg, ticket).expectedRoomTaskId, null);
  assert.throws(() => bind({ ...ticket, target: { ...ticket.target, recipientId: member.id } })(), { code: 'conflict' });
  assert.throws(() => bind(ticket)('q', '改过的问题'), { code: 'conflict' });
  bind(ticket)('q', empty.text);
  assert.throws(() => bind(other)('other', empty.text), { code: 'conflict' });
});

test('changing the draft selections invalidates both an old preview and an uncommitted ticket', async t => {
  const { client, bind, scope, draft, input } = await room(t);
  const preview = await client.previewFollowUp(input);
  const request = { ...input, previewDigest: preview.digest, operationId: 'saved' };
  const ticket = await client.prepareHandoff(request);
  const { revision } = await client.open(scope);
  await client.edit({ ...scope, revision, operationId: 'edit', cards: [{ ...draft, materials: [] }] });
  assert.throws(() => bind(ticket)(), { code: 'conflict' });
  await assert.rejects(client.prepareHandoff({ ...request, operationId: 'late' }), { code: 'version' });
});
